/**
 * API de lecture et de propositions pour le site de généalogie Mignot.
 *
 * CONFIGURATION
 * 1. Coller ce fichier dans Code.gs du projet Apps Script lié au Google Sheet.
 * 2. Apps Script > Paramètres du projet > Propriétés du script :
 *      FAMILY_ACCESS_CODE = code familial
 * 3. Déployer > Gérer les déploiements > Modifier > Nouvelle version.
 *    Application Web, exécuter en tant que Moi, accès : Tout le monde.
 * 4. Conserver l'URL /exec dans VITE_GENEALOGY_API_URL.
 *
 * Sécurité : doGet ne renvoie que prénom + liens nécessaires en mode public.
 * Les champs privés ne sont renvoyés qu'avec un jeton de session émis après vérification.
 * Les propositions POST exigent également ce jeton.
 */
const EMAIL = 'abelpong@gmail.com';
const MODIFIER_DIRECTEMENT = true;
const SESSION_TTL_SECONDS = 21600; // 6 heures
const COLUMNS = {
  id: 'ID', nomNaissance: 'Nom naissance', prenom: 'Prénom', autresPrenoms: 'Autres prénoms',
  dateNaissance: 'Date naissance', jourMoisNaissance: 'Jour/mois naissance',
  dateDeces: 'Date décès', jourMoisDeces: 'Jour/mois décès', mere: 'Mère', pere: 'Père',
  conjoint: 'Conjoint', sexe: 'Sexe', maison: 'Maison', email: 'Adresse mail', telephone: 'Téléphone',
  poste: 'Poste', entreprise: 'Entreprise', divorce: 'Divorcé', quizz: 'Quizz',
};
const KEYS = Object.keys(COLUMNS);
const OPTIONAL_KEYS = ['email', 'telephone', 'poste', 'entreprise'];
const LAST_MODIFIED_COLUMN = 'Dernière modification';
const ARCHIVED_COLUMN = 'Archivée';

function doGet(e) {
  try {
    if (!e || e.parameter.action !== 'tree') throw new Error('Action inconnue');
    const rows = readPeople();
    const persons = rows.map(function (p) {
      return { id: p.id, prenom: p.prenom, mere: p.mere, pere: p.pere, conjoint: p.conjoint };
    });
    return reply({ success: true, persons: persons, access: 'guest' });
  } catch (err) {
    return reply({ success: false, message: err.message });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const data = JSON.parse(e.postData.contents);
    if (data.action === 'tree') {
      const privateAccess = validSession(data.token);
      const persons = readPeople().map(function (p) {
        return privateAccess ? p : { id: p.id, prenom: p.prenom, mere: p.mere, pere: p.pere, conjoint: p.conjoint };
      });
      return reply({ success: true, persons: persons, access: privateAccess ? 'family' : 'guest' });
    }
    if (data.action === 'unlock') {
      const expected = PropertiesService.getScriptProperties().getProperty('FAMILY_ACCESS_CODE');
      const code = String(data.code || '').trim();
      if (!expected || code.length < 4 || !constantTimeEqual(code, expected)) {
        throw new Error('Code incorrect.');
      }
      const token = Utilities.getUuid() + Utilities.getUuid();
      CacheService.getScriptCache().put(tokenKey(token), 'family', SESSION_TTL_SECONDS);
      return reply({ success: true, token: token, expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000 });
    }

    if (data.action === 'photoAccess') {
      if (!validSession(data.token)) throw new Error('Session familiale invalide ou expirée.');
      const secret = PropertiesService.getScriptProperties().getProperty('PHOTO_JWT_SECRET');
      if (!secret || secret.length < 32) throw new Error('PHOTO_JWT_SECRET doit être configuré (32 caractères minimum).');
      const header = base64UrlJson({ alg: 'HS256', typ: 'JWT' });
      const expiresAt = Math.floor(Date.now() / 1000) + 900;
      const payload = base64UrlJson({ sub: 'family', exp: expiresAt, iat: Math.floor(Date.now() / 1000) });
      const unsigned = header + '.' + payload;
      const signature = Utilities.base64EncodeWebSafe(
        Utilities.computeHmacSha256Signature(unsigned, secret)
      ).replace(/=+$/, '');
      return reply({ success: true, photoToken: unsigned + '.' + signature, photoTokenExpiresAt: expiresAt * 1000 });
    }

    if (data.action === 'photoManifest') {
      if (!validSession(data.token)) throw new Error('Accès réservé à la famille.');
      return reply({ success: true, manifest: readPrivatePhotoManifest() });
    }
    if (data.action === 'photos') {
      if (!validSession(data.token)) throw new Error('Accès réservé à la famille.');
      const ids = Array.isArray(data.ids) ? data.ids.slice(0, 20) : [];
      return reply({ success: true, photos: readPrivatePhotos(ids) });
    }

    if (!validSession(data.token)) throw new Error('Session expirée. Saisis à nouveau le code familial.');
    lock.waitLock(10000);
    if (data.action === 'archivePerson') {
      const result = archivePerson(data.id, data.auteur);
      return reply({ success: true, archived: true, personId: result.personId });
    }
    if (data.type !== 'ajout' && data.type !== 'modification') throw new Error('Type inconnu');

    let result = { applied: false, note: 'À appliquer à la main.' };
    if (MODIFIER_DIRECTEMENT) {
      try { result = apply(data); }
      catch (err) { result = { applied: false, note: 'Sheet non modifié : ' + err.message }; }
    }

    let photoSaved = false;
    if (data.photoData) {
      if (!result.applied && data.type !== 'modification') throw new Error("La fiche doit être enregistrée dans le Google Sheet avant d'ajouter sa photo.");
      const photoId = result.personId || (data.personne && data.personne.id);
      if (!photoId || photoId === 'NOUVEAU') throw new Error("La photo n'a pas pu être associée à une personne.");
      savePrivatePhoto(data.photoData, data.photoThumbnailData, photoId);
      photoSaved = true;
    }
    let emailSent = true;
    try {
      MailApp.sendEmail(EMAIL, String(data.subject).slice(0, 200),
        result.note + (photoSaved ? '\nPhoto Drive enregistrée.' : '') + '\n\n' + String(data.body).slice(0, 5000));
    } catch (mailError) { emailSent = false; }
    return reply({ success: true, applied: result.applied || photoSaved, photoSaved: photoSaved, personId: result.personId || (data.personne && data.personne.id) || '', emailSent: emailSent });
  } catch (err) {
    return reply({ success: false, message: err.message });
  } finally {
    try { lock.releaseLock(); } catch (_) { /* aucun verrou pris */ }
  }
}

function archivePerson(personId, author) {
  const id = String(personId || '').trim();
  if (!/^ID-\\d+$/i.test(id)) throw new Error('Identifiant de personne invalide.');
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheets().find(function (s) {
    const first = s.getRange(1, 1, 1, Math.max(1, s.getLastColumn())).getDisplayValues()[0];
    return first.indexOf('ID') >= 0 && first.indexOf('Prénom') >= 0;
  });
  if (!sheet) throw new Error('Onglet généalogie introuvable.');
  let headers = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getDisplayValues()[0].map(function (h) { return h.trim(); });
  if (headers.indexOf(ARCHIVED_COLUMN) < 0) {
    sheet.getRange(1, headers.length + 1).setValue(ARCHIVED_COLUMN);
    headers.push(ARCHIVED_COLUMN);
  }
  const idColumn = headers.indexOf('ID') + 1;
  const archiveColumn = headers.indexOf(ARCHIVED_COLUMN) + 1;
  const values = sheet.getDataRange().getDisplayValues();
  const rowIndex = values.findIndex(function (row, index) { return index > 0 && row[idColumn - 1].trim() === id; });
  if (rowIndex < 0) throw new Error('Personne introuvable : ' + id);
  if (truthy(values[rowIndex][archiveColumn - 1])) return { personId: id };
  sheet.getRange(rowIndex + 1, archiveColumn).setValue('TRUE');
  const history = book.getSheetByName('Historique') || book.insertSheet('Historique');
  history.appendRow([new Date(), clean(author || 'Site familial'), id, 'Archivage', 'FALSE', 'TRUE']);
  const modifiedColumn = headers.indexOf(LAST_MODIFIED_COLUMN);
  if (modifiedColumn >= 0) {
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    sheet.getRange(rowIndex + 1, modifiedColumn + 1).setNumberFormat('@').setValue(stamp);
  }
  return { personId: id };
}

function readPeople() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheets().find(function (s) {
    const first = s.getRange(1, 1, 1, Math.max(1, s.getLastColumn())).getDisplayValues()[0];
    return first.indexOf('ID') >= 0 && first.indexOf('Prénom') >= 0;
  });
  if (!sheet) throw new Error('Onglet généalogie introuvable.');
  const firstRow = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getDisplayValues()[0].map(function (h) { return h.trim(); });
  if (firstRow.indexOf(ARCHIVED_COLUMN) < 0) sheet.getRange(1, firstRow.length + 1).setValue(ARCHIVED_COLUMN);
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length < 2) return [];
  const headers = values[0].map(function (h) { return h.trim(); });
  const archivedIndex = headers.indexOf(ARCHIVED_COLUMN);
  const col = function (key) {
    const index = headers.indexOf(COLUMNS[key]);
    if (index < 0 && OPTIONAL_KEYS.indexOf(key) >= 0) return -1;
    if (index < 0) throw new Error('Colonne manquante : ' + COLUMNS[key]);
    return index;
  };
  return values.slice(1).filter(function (row) { return row[col('id')].trim() && !truthy(archivedIndex < 0 ? '' : row[archivedIndex]); }).map(function (row) {
    const raw = {};
    KEYS.forEach(function (key) { const index = col(key); raw[key] = index < 0 ? '' : (row[index] || '').trim(); });
    return {
      id: raw.id, nomNaissance: raw.nomNaissance, prenom: raw.prenom, autresPrenoms: raw.autresPrenoms,
      dateNaissance: raw.dateNaissance, jourMoisNaissance: raw.jourMoisNaissance,
      dateDeces: raw.dateDeces, jourMoisDeces: raw.jourMoisDeces, mere: raw.mere, pere: raw.pere,
      conjoint: raw.conjoint, sexe: raw.sexe, maison: raw.maison,
      email: raw.email, telephone: raw.telephone, poste: raw.poste, entreprise: raw.entreprise,
      dateDerniereModification: (function () { const i = headers.indexOf(LAST_MODIFIED_COLUMN); return i < 0 ? '' : (row[i] || '').trim(); })(),
      divorced: truthy(raw.divorce), quizz: truthy(raw.quizz)
    };
  });
}
function truthy(value) { return ['TRUE', 'VRAI', 'OUI'].indexOf(String(value).toUpperCase()) >= 0; }
function tokenKey(token) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token);
  return 'family_session_' + Utilities.base64EncodeWebSafe(digest);
}
function validSession(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return false;
  return CacheService.getScriptCache().get(tokenKey(token)) === 'family';
}
function constantTimeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function reply(content) {
  return ContentService.createTextOutput(JSON.stringify(content)).setMimeType(ContentService.MimeType.JSON);
}

// Nettoyage des valeurs avant écriture : empêche l'injection de formules dans le Sheet.
function clean(value) {
  return String(value || '').replace(/[,;"\r\n\t]+/g, ' ').trim().replace(/^[=+\-@\s]+/, '').slice(0, 80);
}
function cleanDirectoryField(value) {
  const text = String(value || '').replace(/[,;"\r\n\t]+/g, ' ').trim().slice(0, 120);
  // Les champs sont écrits au format texte ; neutralise aussi les préfixes de formule.
  return /^[=\-@]/.test(text) ? "'" + text : text;
}
function apply(data) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheets().find(function (s) {
    const first = s.getRange(1, 1, 1, Math.max(1, s.getLastColumn())).getDisplayValues()[0];
    return first.indexOf('ID') >= 0 && first.indexOf('Prénom') >= 0;
  });
  if (!sheet) throw new Error('aucun onglet avec les colonnes ID et Prénom');
  let headers = sheet.getDataRange().getDisplayValues()[0].map(function (h) { return h.trim(); });
  OPTIONAL_KEYS.forEach(function (key) {
    if (headers.indexOf(COLUMNS[key]) < 0) {
      const nextColumn = headers.length + 1;
      sheet.getRange(1, nextColumn).setValue(COLUMNS[key]);
      headers.push(COLUMNS[key]);
    }
  });
  if (headers.indexOf(LAST_MODIFIED_COLUMN) < 0) {
    sheet.getRange(1, headers.length + 1).setValue(LAST_MODIFIED_COLUMN);
    headers.push(LAST_MODIFIED_COLUMN);
  }
  const values = sheet.getDataRange().getDisplayValues();
  headers = values[0].map(function (h) { return h.trim(); });
  const col = function (key) {
    const i = headers.indexOf(COLUMNS[key]);
    if (i < 0) throw new Error('colonne manquante : ' + COLUMNS[key]);
    return i;
  };
  KEYS.forEach(col);
  const lastModifiedCol = headers.indexOf(LAST_MODIFIED_COLUMN);
  const touch = function (row) {
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    sheet.getRange(row + 1, lastModifiedCol + 1).setNumberFormat('@').setValue(stamp);
    values[row][lastModifiedCol] = stamp;
  };
  const rowOf = function (id) {
    return id ? values.findIndex(function (r, i) { return i > 0 && r[col('id')] === id; }) : -1;
  };
  const get = function (row, key) { return values[row][col(key)].trim(); };
  const history = book.getSheetByName('Historique') || book.insertSheet('Historique');
  const write = function (row, key, value) {
    const before = get(row, key);
    if (before === value) return;
    history.appendRow([new Date(), clean(data.auteur), get(row, 'id'), COLUMNS[key], "'" + before, "'" + value]);
    const cell = sheet.getRange(row + 1, col(key) + 1);
    if (key.indexOf('jourMois') === 0 || OPTIONAL_KEYS.indexOf(key) >= 0) cell.setNumberFormat('@');
    cell.setValue(value);
    values[row][col(key)] = value;
    touch(row);
  };
  const record = {};
  KEYS.forEach(function (k) {
    record[k] = OPTIONAL_KEYS.indexOf(k) >= 0
      ? cleanDirectoryField(data.personne[k])
      : clean(data.personne[k]);
  });
  let row, changed;
  if (data.type === 'ajout') {
    const twin = values.some(function (r, i) {
      return i > 0 && ['prenom', 'nomNaissance', 'dateNaissance'].every(function (k) { return r[col(k)].trim() === record[k]; });
    });
    if (twin) return { applied: false, note: 'Sheet non modifié : cette personne semble déjà exister.' };
    if (!record.prenom) throw new Error('prénom manquant');
    const last = Math.max.apply(null, [0].concat(values.slice(1).map(function (r) {
      return Number(r[col('id')].replace(/\D/g, '')) || 0;
    })));
    record.id = 'ID-' + ('000' + (last + 1)).slice(-4);
    row = values.length;
    values.push(headers.map(function () { return ''; }));
    changed = KEYS.filter(function (k) { return record[k]; });
  } else {
    row = rowOf(record.id);
    if (row < 0) throw new Error(record.id + ' introuvable');
    changed = KEYS.filter(function (k) {
      if (k === 'id') return false;
      const previous = OPTIONAL_KEYS.indexOf(k) >= 0 ? cleanDirectoryField(data.avant[k]) : clean(data.avant[k]);
      return record[k] !== previous;
    });
  }
  if (!changed.length) return { applied: false, note: 'Recommandation sans modification des données.' };
  const oldSpouse = get(row, 'conjoint');
  changed.forEach(function (k) { write(row, k, record[k]); });
  if (changed.indexOf('conjoint') >= 0) {
    const unlink = function (otherId, from) {
      const other = rowOf(otherId);
      if (other >= 0 && get(other, 'conjoint') === from) {
        write(other, 'conjoint', '');
        write(other, 'divorce', '');
      }
    };
    unlink(oldSpouse, record.id);
    const spouse = rowOf(record.conjoint);
    if (spouse >= 0) {
      if (get(spouse, 'conjoint') !== record.id) unlink(get(spouse, 'conjoint'), record.conjoint);
      write(spouse, 'conjoint', record.id);
      write(spouse, 'divorce', get(row, 'divorce'));
    }
  }
  return { applied: true, personId: record.id, note: 'Google Sheet mis à jour (anciennes valeurs dans l’onglet Historique).' };
}


// Photos privées : aucun fichier ni lien Drive n'est exposé aux visiteurs sans session familiale.
const PRIVATE_PHOTO_FOLDER_ID = '1RZbysn7lNvh7GbcQYvfZJ0WeALR4-pRp';

function personIdFromPhotoName(name) {
  const match = String(name).match(/(?:^|[^A-Z0-9])(ID-\d+)(?=[^A-Z0-9]|$)/i);
  return match ? match[1].toUpperCase() : '';
}

function readPrivatePhotoManifest() {
  const folder = DriveApp.getFolderById(PRIVATE_PHOTO_FOLDER_ID);
  const files = folder.getFiles();
  const manifest = {};
  while (files.hasNext()) {
    const file = files.next();
    if (!/\.(jpe?g|png|webp)$/i.test(file.getName())) continue;
    const id = personIdFromPhotoName(file.getName());
    if (!id) continue;
    const updatedAt = file.getLastUpdated().getTime();
    const isThumb = /-thumb\.(jpe?g|png|webp)$/i.test(file.getName());
    if (isThumb || !manifest[id]) manifest[id] = updatedAt;
  }
  return manifest;
}

function readPrivatePhotos(ids) {
  const wanted = {};
  (ids || []).forEach(function (id) {
    const normalized = String(id || '').toUpperCase();
    if (/^ID-\d+$/.test(normalized)) wanted[normalized] = true;
  });
  const folder = DriveApp.getFolderById(PRIVATE_PHOTO_FOLDER_ID);
  const files = folder.getFiles();
  const selected = {};
  while (files.hasNext()) {
    const file = files.next();
    if (!/\.(jpe?g|png|webp)$/i.test(file.getName())) continue;
    const id = personIdFromPhotoName(file.getName());
    if (!wanted[id]) continue;
    const updatedAt = file.getLastUpdated().getTime();
    const isThumb = /-thumb\.(jpe?g|png|webp)$/i.test(file.getName());
    if (!selected[id] || isThumb || (!selected[id].isThumb && updatedAt > selected[id].updatedAt)) selected[id] = { file: file, updatedAt: updatedAt, isThumb: isThumb };
  }
  const photos = {};
  Object.keys(selected).forEach(function (id) {
    const blob = selected[id].file.getBlob();
    const mime = blob.getContentType();
    if (/^image\/(jpeg|png|webp)$/i.test(mime)) {
      photos[id] = 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
    }
  });
  return photos;
}

function savePrivatePhoto(dataUrl, thumbnailData, personId) {
  const normalizedId = String(personId || '').toUpperCase();
  if (!/^ID-\d+$/.test(normalizedId)) throw new Error('Identifiant de personne invalide pour la photo.');
  const folder = DriveApp.getFolderById(PRIVATE_PHOTO_FOLDER_ID);
  const oldFiles = folder.getFiles();
  while (oldFiles.hasNext()) {
    const old = oldFiles.next();
    if (personIdFromPhotoName(old.getName()) === normalizedId) old.setTrashed(true);
  }

  const saveImage = function (source, suffix) {
    const match = String(source || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) throw new Error('Format de photo non accepté.');
    if (match[2].length > 7 * 1024 * 1024) throw new Error('Photo trop volumineuse (maximum 5 Mo).');
    const mime = match[1].toLowerCase();
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const filename = normalizedId + suffix + '.' + ext;
    folder.createFile(Utilities.newBlob(Utilities.base64Decode(match[2]), mime, filename));
  };

  saveImage(dataUrl, '');
  if (thumbnailData) saveImage(thumbnailData, '-thumb');
}


function base64UrlJson(value) {
  return Utilities.base64EncodeWebSafe(JSON.stringify(value)).replace(/=+$/, '');
}

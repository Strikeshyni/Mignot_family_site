import { getFamilyToken, GENEALOGY_API_URL, uploadFamilyPhoto } from './genealogyApi';
import type { Person } from '../types/types';
import { getFormattedName } from './helper';

const EMAIL = 'abelpong@gmail.com';

// Mêmes colonnes, dans le même ordre, que le CSV
const COLUMNS = {
  id: 'ID', nomNaissance: 'Nom naissance', prenom: 'Prénom', autresPrenoms: 'Autres prénoms',
  dateNaissance: 'Date naissance', jourMoisNaissance: 'Jour/mois naissance',
  dateDeces: 'Date décès', jourMoisDeces: 'Jour/mois décès', mere: 'Mère', pere: 'Père',
  conjoint: 'Conjoint', sexe: 'Sexe', maison: 'Maison', email: 'Adresse mail', telephone: 'Téléphone',
  poste: 'Poste', entreprise: 'Entreprise', divorce: 'Divorcé', quizz: 'Quizz',
};

type Key = keyof typeof COLUMNS;
export type CsvRecord = Record<Key, string>;

export interface Suggestion {
  type: 'modification' | 'ajout';
  auteur: string;
  message: string;
  personne: CsvRecord;
  avant: CsvRecord | null;
  photoData?: string;
}

export const toCsvRecord = (p: Person): CsvRecord => ({
  id: p.id,
  nomNaissance: p.nomNaissance,
  prenom: p.prenom,
  autresPrenoms: p.autresPrenoms,
  dateNaissance: p.dateNaissance,
  jourMoisNaissance: p.jourMoisNaissance,
  dateDeces: p.dateDeces,
  jourMoisDeces: p.jourMoisDeces,
  mere: p.mere,
  pere: p.pere,
  conjoint: p.conjoint,
  sexe: p.sexe,
  maison: p.maison,
  email: p.email ?? '',
  telephone: p.telephone ?? '',
  poste: p.poste ?? '',
  entreprise: p.entreprise ?? '',
  divorce: p.divorced ? 'TRUE' : '',
  quizz: p.quizz ? 'TRUE' : '',
});

const toLine = (r: CsvRecord) => (Object.keys(COLUMNS) as Key[]).map(k => r[k]).join(',');

const nextId = (persons: Person[]) =>
  `ID-${String(Math.max(0, ...persons.map(p => Number(p.id.replace(/\D/g, '')) || 0)) + 1).padStart(4, '0')}`;

// Texte lisible : ce qui change, puis les lignes du CSV prêtes à coller
export function describeSuggestion(s: Suggestion, persons: Person[]): { subject: string; body: string } {
  const map = new Map(persons.map(p => [p.id, p]));
  const id = s.type === 'ajout' ? nextId(persons) : s.personne.id;
  const record = { ...s.personne, id };
  const name = `${record.prenom} ${record.nomNaissance}`.trim();
  const show = (key: Key, value: string) => {
    const linked = ['mere', 'pere', 'conjoint'].includes(key) ? map.get(value) : undefined;
    return linked ? `${getFormattedName(linked)} (${value})` : value || '(vide)';
  };

  const changes = (Object.keys(COLUMNS) as Key[])
    .filter(k => k !== 'id' && (s.avant ? s.avant[k] !== record[k] : record[k]))
    .map(k => `- ${COLUMNS[k]} : ${s.avant ? `${show(k, s.avant[k])} → ` : ''}${show(k, record[k])}`);

  // Le conjoint est noté des deux côtés : les fiches des partenaires changent aussi
  const others = new Map<string, CsvRecord>();
  const edit = (otherId: string, values: Partial<CsvRecord>) => {
    const p = map.get(otherId);
    if (p && otherId !== id) others.set(otherId, { ...(others.get(otherId) ?? toCsvRecord(p)), ...values });
  };
  const oldSpouse = s.avant?.conjoint ?? '';
  if (oldSpouse !== record.conjoint) {
    if (map.get(oldSpouse)?.conjoint === id) edit(oldSpouse, { conjoint: '', divorce: '' });
    const previous = map.get(record.conjoint)?.conjoint ?? '';
    if (previous !== id) edit(previous, { conjoint: '', divorce: '' });
    edit(record.conjoint, { conjoint: id, divorce: record.divorce });
  } else if (record.conjoint && s.avant && s.avant.divorce !== record.divorce) {
    // Le statut du divorce est partagé par les deux fiches du couple.
    edit(record.conjoint, { divorce: record.divorce });
  }

  const lines = changes.length
    ? [
        s.type === 'ajout' ? 'LIGNE CSV À AJOUTER :' : 'LIGNE CSV À REMPLACER :',
        toLine(record),
        ...(others.size ? ['', 'AUTRES LIGNES À REMPLACER (conjoints) :', ...Array.from(others.values(), toLine)] : []),
      ]
    : [];

  return {
    subject: `Arbre Mignot : ${s.type === 'ajout' ? 'ajout de' : 'correction pour'} ${name}`,
    body: [
      `Proposé par : ${s.auteur || 'anonyme'}`,
      `Personne : ${name} (${id})`,
      ...(s.message ? ['', `Message : ${s.message}`] : []),
      '',
      ...(changes.length ? [...changes, '', ...lines] : ['Aucune information modifiée.']),
    ].join('\n'),
  };
}

export const mailtoLink = ({ subject, body }: { subject: string; body: string }) =>
  `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

async function post(url: string, contentType: string, payload: unknown) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, Accept: 'application/json' },
      body: JSON.stringify({ ...((payload && typeof payload === 'object') ? payload as Record<string, unknown> : {}), token: getFamilyToken() }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (String(data.success) !== 'true') throw new Error(data.message ?? 'Envoi refusé');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** 'sheet' : le Google Sheet a été modifié. 'mail' : la proposition est partie par mail. */
export async function sendSuggestion(s: Suggestion, persons: Person[]): Promise<'sheet' | 'mail'> {
  const mail = describeSuggestion(s, persons);

  if (GENEALOGY_API_URL) {
    try {
      // text/plain évite la pré-requête CORS, qu'Apps Script ne gère pas
      const data = await post(GENEALOGY_API_URL, 'text/plain;charset=utf-8', { ...s, ...mail });
      if (s.photoData) {
        const personId = String(data.personId || s.personne.id || '');
        try {
          await uploadFamilyPhoto(personId, s.photoData);
        } catch (error) {
          throw new Error('La photo est sauvegardée dans Google Drive, mais sa copie sécurisée vers le stockage photo a échoué. Réessayez : ' + (error instanceof Error ? error.message : 'erreur inconnue'));
        }
      }
      return data.applied ? 'sheet' : 'mail';
    } catch (err) {
      console.error('Google Sheet injoignable, envoi par mail :', err);
      if (s.photoData) throw new Error('La photo n’a pas pu être transférée vers Drive. Réessayez ; elle ne sera pas jointe automatiquement au mail.');
    }
  }

  await post(`https://formsubmit.co/ajax/${EMAIL}`, 'application/json', {
    _subject: mail.subject,
    _template: 'box',
    proposition: mail.body,
  });
  return 'mail';
}

import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Person } from '../types/types';
import PersonPicker from './PersonPicker';
import { getPhotoUrl, FALLBACK_SILHOUETTE } from '../utils/helper';
import { describeSuggestion, mailtoLink, sendSuggestion, toCsvRecord } from '../utils/suggestions';
import { sendPersonDeletionRequest } from '../utils/genealogyApi';
import type { CsvRecord, Suggestion } from '../utils/suggestions';
import '../styles/SuggestionForm.css';

interface Props {
  persons: Person[];
  initialId?: string; // personne présélectionnée (ouverture depuis sa fiche)
  initialMode?: 'modification' | 'ajout';
  onClose: () => void;
  onDataUpdated: () => Promise<void>;
}

type DateParts = { jour: string; mois: string; annee: string };

const EMPTY_DATE: DateParts = { jour: '', mois: '', annee: '' };

type PhotoCrop = { x: number; y: number; zoom: number };

async function resizePhoto(file: File, crop: PhotoCrop): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choisissez une image JPG, PNG ou WebP.');
  }
  if (file.size > 12 * 1024 * 1024) throw new Error('La photo d’origine doit faire moins de 12 Mo.');
  const source = await new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Impossible de lire cette image.')); };
    image.src = url;
  });
  const side = Math.min(source.naturalWidth, source.naturalHeight) / crop.zoom;
  const maxLeft = source.naturalWidth - side;
  const maxTop = source.naturalHeight - side;
  const left = maxLeft * crop.x / 100;
  const top = maxTop * crop.y / 100;
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 1000;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Impossible de préparer la photo.');
  context.drawImage(source, left, top, side, side, 0, 0, canvas.width, canvas.height);
  const output = canvas.toDataURL('image/jpeg', 0.82);
  if (output.length > 6.5 * 1024 * 1024) throw new Error('La photo compressée reste trop volumineuse.');
  return output;
}

// La virgule, le point-virgule, les guillemets et les retours à la ligne casseraient le CSV
const clean = (s: string) => s.replace(/[,;"\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

const toParts = (annee: string, jourMois: string): DateParts => {
  const [jour = '', mois = ''] = jourMois.split('/');
  return { jour, mois, annee };
};

const toJourMois = ({ jour, mois }: DateParts) =>
  jour && mois ? `${jour.padStart(2, '0')}/${mois.padStart(2, '0')}` : '';

function dateError({ jour, mois, annee }: DateParts, label: string): string {
  if (!jour !== !mois) return `${label} : indiquez le jour et le mois ensemble.`;
  const year = Number(annee);
  if (annee && (annee.length !== 4 || year < 1500 || year > new Date().getFullYear())) {
    return `${label} : l'année n'est pas valide.`;
  }
  if (jour) {
    // Sans année connue, on prend une année bissextile pour accepter le 29/02
    const d = new Date(year || 2000, Number(mois) - 1, Number(jour));
    if (d.getMonth() !== Number(mois) - 1 || d.getDate() !== Number(jour)) return `${label} : cette date n'existe pas.`;
    if (annee && d > new Date()) return `${label} : la date est dans le futur.`;
  }
  return '';
}

function DateFields({ legend, value, onChange }: { legend: string; value: DateParts; onChange: (v: DateParts) => void }) {
  const field = (key: keyof DateParts, placeholder: string, length: number) => (
    <input
      inputMode="numeric"
      placeholder={placeholder}
      aria-label={`${legend} : ${placeholder}`}
      maxLength={length}
      value={value[key]}
      onChange={(e) => onChange({ ...value, [key]: e.target.value.replace(/\D/g, '') })}
    />
  );
  return (
    <fieldset>
      <legend>{legend}</legend>
      <div className="date-fields">
        {field('jour', 'Jour', 2)}
        {field('mois', 'Mois', 2)}
        {field('annee', 'Année', 4)}
      </div>
    </fieldset>
  );
}

export default function SuggestionForm({ persons, initialId, initialMode = 'modification', onClose, onDataUpdated }: Props) {
  const personMap = useMemo(() => new Map(persons.map(p => [p.id, p])), [persons]);
  const houses = useMemo(
    () => Array.from(new Set(persons.map(p => p.maison).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'fr')),
    [persons],
  );

  const valuesOf = (p?: Person) => ({
    nom: p?.nomNaissance ?? '',
    prenom: p?.prenom ?? '',
    autresPrenoms: p?.autresPrenoms ?? '',
    email: p?.email ?? '',
    telephone: p?.telephone ?? '',
    poste: p?.poste ?? '',
    entreprise: p?.entreprise ?? '',
    naissance: p ? toParts(p.dateNaissance, p.jourMoisNaissance) : EMPTY_DATE,
    deces: p ? toParts(p.dateDeces, p.jourMoisDeces) : EMPTY_DATE,
    sexe: p?.sexe.toUpperCase() ?? '',
    maison: p?.maison ?? '',
    pere: p?.pere ?? '',
    mere: p?.mere ?? '',
    conjoint: p?.conjoint ?? '',
    divorced: p?.divorced ?? false,
  });

  const initial = initialId ? personMap.get(initialId) : undefined;
  const [mode, setMode] = useState<'modification' | 'ajout'>(initialMode);
  const [personId, setPersonId] = useState(initial?.id ?? '');
  const [form, setForm] = useState(() => valuesOf(initial));
  const [message, setMessage] = useState('');
  const [auteur, setAuteur] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<'edit' | 'sending' | 'sheet' | 'mail' | 'failed'>('edit');
  const [fallback, setFallback] = useState({ subject: '', body: '' });
  const [copied, setCopied] = useState(false);
  const [deletionSending, setDeletionSending] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [addHouseMode, setAddHouseMode] = useState(false);
  const [photoPreview, setPhotoPreview] = useState('');
  const [photoCrop, setPhotoCrop] = useState<PhotoCrop>({ x: 50, y: 50, zoom: 1 });
  const [photoDimensions, setPhotoDimensions] = useState({ width: 0, height: 0 });
  const [showCropPopup, setShowCropPopup] = useState(false);
  const cropDragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!photoFile) { setPhotoPreview(''); return; }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile]);

  const person = personMap.get(personId);
  const showFields = mode === 'ajout' || !!person;
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm(f => ({ ...f, [key]: value }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choosePerson = (id: string) => {
    setPersonId(id);
    setForm(valuesOf(personMap.get(id)));
    setAddHouseMode(false);
    setPhotoFile(null);
    setPhotoCrop({ x: 50, y: 50, zoom: 1 });
    setError('');
  };

  const chooseMode = (next: typeof mode) => {
    if (next === mode) return;
    setMode(next);
    choosePerson('');
    setAddHouseMode(false);
  };

  // La fiche au format des colonnes du CSV
  const toRecord = (v: typeof form, base?: Person): CsvRecord => ({
    id: base?.id ?? 'NOUVEAU',
    nomNaissance: clean(v.nom),
    prenom: clean(v.prenom),
    autresPrenoms: clean(v.autresPrenoms),
    dateNaissance: v.naissance.annee,
    jourMoisNaissance: toJourMois(v.naissance),
    dateDeces: v.deces.annee,
    jourMoisDeces: toJourMois(v.deces),
    mere: v.mere,
    pere: v.pere,
    conjoint: v.conjoint,
    sexe: v.sexe,
    maison: clean(v.maison),
    email: clean(v.email),
    telephone: clean(v.telephone),
    poste: clean(v.poste),
    entreprise: clean(v.entreprise),
    // Un changement de conjoint annule la mention "divorcé"
    divorce: v.divorced ? 'TRUE' : '',
    quizz: !base || base.quizz ? 'TRUE' : '',
  });

  const requestDeletion = async () => {
    const selected = personMap.get(personId);
    if (!selected) return;
    if (!window.confirm("Êtes-vous sûr que cette personne n'existe pas et que vous souhaitez la supprimer définitivement ?")) return;
    setDeletionSending(true);
    try {
      const name = [selected.prenom, selected.nomNaissance].filter(Boolean).join(' ');
      await sendPersonDeletionRequest(selected.id, name, auteur.trim() || 'Depuis le formulaire de modification');
      window.alert('Votre demande de suppression a été envoyée par e-mail. La fiche reste inchangée pour le moment jusqu’à ce qu’un administrateur vérifie votre demande.');
      onClose();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Impossible d’envoyer la demande de suppression.');
    } finally {
      setDeletionSending(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const record = toRecord(form, person);
    const before = person ? toCsvRecord(person) : null;

    let problem = '';
    const photoOnlyUpdate = mode === 'modification' && !!photoFile && !!person && !message.trim() && JSON.stringify(before) === JSON.stringify(record);
    if (!record.prenom && !photoOnlyUpdate) problem = 'Le prénom est obligatoire.';
    else if (!record.sexe && !photoOnlyUpdate) problem = 'Indiquez le sexe.';
    else if (!photoOnlyUpdate) problem = dateError(form.naissance, 'Naissance') || dateError(form.deces, 'Décès');
    const { naissance: n, deces: d } = form;
    const stamp = (x: DateParts) => `${x.annee}${(x.mois || '00').padStart(2, '0')}${(x.jour || '00').padStart(2, '0')}`;
    if (!photoOnlyUpdate && !problem && n.annee && d.annee && (d.annee < n.annee || (d.annee === n.annee && n.mois && d.mois && stamp(d) < stamp(n)))) {
      problem = 'Le décès ne peut pas précéder la naissance.';
    }
    if (!photoOnlyUpdate && !problem && record.pere && record.pere === record.mere) problem = 'Le père et la mère doivent être différents.';
    if (!photoOnlyUpdate && !problem && record.conjoint && (record.conjoint === record.pere || record.conjoint === record.mere)) {
      problem = 'Le conjoint ne peut pas être un des parents.';
    }
    if (!problem && before && !message.trim() && !photoFile && JSON.stringify(before) === JSON.stringify(record)) {
      problem = "Rien n'a changé : modifiez une information ou laissez un message.";
    }
    setError(problem);
    if (problem) return;

    let photoData: string | undefined;
    if (photoFile) {
      try {
        photoData = await resizePhoto(photoFile, photoCrop);
      }
      catch (err) { setError(err instanceof Error ? err.message : 'Photo illisible.'); return; }
    }

    const suggestion: Suggestion = {
      type: mode,
      photoData,
      auteur: clean(auteur),
      message: message.trim(),
      personne: record,
      avant: before,
    };

    setStatus('sending');
    try {
      const result = await sendSuggestion(suggestion, persons);
      setStatus(result);
      if (result === 'sheet') {
        // Laisse le serveur terminer l'écriture puis actualise l'arbre sans recharger la page.
        try {
          await onDataUpdated();
        } catch (refreshError) {
          // La proposition est déjà enregistrée : un échec de rafraîchissement ne doit pas la déclarer échouée.
          console.error('Actualisation silencieuse de la généalogie impossible :', refreshError);
        }
      }
    } catch (err) {
      console.error('Envoi de la proposition impossible :', err);
      setFallback(describeSuggestion(suggestion, persons));
      setCopied(false);
      setStatus('failed');
    }
  };

  const copy = () => {
    navigator.clipboard?.writeText(`${fallback.subject}\n\n${fallback.body}`).then(() => setCopied(true), () => setCopied(false));
  };

  const others = persons.filter(p => p.id !== personId);

  return (
    <div className="suggestion-overlay">
      <div className="suggestion-modal" role="dialog" aria-modal="true" aria-labelledby="suggestion-title">
        <header>
          <h2 id="suggestion-title">Formulaire de modification ou d'ajout d'informations</h2>
          <button type="button" className="suggestion-close" onClick={onClose} aria-label="Fermer">✕</button>
        </header>

        {(status === 'sheet' || status === 'mail') && (
          <div className="suggestion-body">
            <p>
              {status === 'sheet'
                ? "✅ Merci ! L'information est enregistrée. L'arbre vient d'être actualisé automatiquement."
                : "✅ Merci ! Votre proposition a été envoyée par mail. Elle apparaîtra dans l'arbre après vérification."}
            </p>
            <button type="button" className="suggestion-submit" onClick={onClose}>Fermer</button>
          </div>
        )}

        {status === 'failed' && (
          <div className="suggestion-body">
            <p>⚠️ L'envoi automatique a échoué. Envoyez ce texte par mail avec le bouton ci-dessous.</p>
            <textarea readOnly rows={8} value={fallback.body} onFocus={(e) => e.currentTarget.select()} />
            <a className="suggestion-submit" href={mailtoLink(fallback)}>Ouvrir ma messagerie</a>
            <button type="button" className="suggestion-link" onClick={copy}>{copied ? 'Copié ✓' : 'Copier le texte'}</button>
            <button type="button" className="suggestion-link" onClick={() => setStatus('edit')}>Revenir au formulaire</button>
          </div>
        )}

        {(status === 'edit' || status === 'sending') && (
          <form className="suggestion-body" onSubmit={submit} noValidate>
            <div className="privacy-notice" role="note">
              <strong>Vos informations restent dans le cercle familial</strong>
              <p>Toutes les informations divulguées ici ont pour but de servir d’annuaire en ligne. Elles sont protégées et accessibles uniquement aux membres de la famille.</p>
              <p>Ne divulguez que ce que vous seriez prêt(e) à communiquer à un oncle, une tante ou un neveu.</p>
            </div>
            <div className="mode-switch">
              <button type="button" aria-pressed={mode === 'modification'} onClick={() => chooseMode('modification')}>Personne existante</button>
              <button type="button" aria-pressed={mode === 'ajout'} onClick={() => chooseMode('ajout')}>Nouvelle personne</button>
            </div>

            {mode === 'modification' && (
              <PersonPicker label="Qui est concerné ?" all={persons} persons={persons} value={personId} onChange={choosePerson} />
            )}

            {showFields && (
              <>
                <div className="field-row">
                  <label>Prénom *<input value={form.prenom} onChange={(e) => set('prenom', e.target.value)} /></label>
                  <label>Nom de naissance<input value={form.nom} onChange={(e) => set('nom', e.target.value)} /></label>
                </div>
                <label>Autres prénoms (facultatif)<input maxLength={150} value={form.autresPrenoms} onChange={(e) => set('autresPrenoms', e.target.value)} placeholder="Prénoms supplémentaires" /></label>
                <div className="field-row">
                  <label>Adresse mail (facultatif)<input type="email" maxLength={120} value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="nom@exemple.fr" /></label>
                  <label>Téléphone (facultatif)<input type="tel" maxLength={40} value={form.telephone} onChange={(e) => set('telephone', e.target.value)} placeholder="+33…" /></label>
                </div>
                <div className="field-row">
                  <label>Poste / fonction (facultatif)<input maxLength={120} value={form.poste} onChange={(e) => set('poste', e.target.value)} placeholder="Ex. : ingénieur, médecin…" /></label>
                  <label>Entreprise (facultatif)<input maxLength={120} value={form.entreprise} onChange={(e) => set('entreprise', e.target.value)} /></label>
                </div>

                <DateFields legend="Date de naissance" value={form.naissance} onChange={(v) => set('naissance', v)} />
                <DateFields legend="Date de décès (si décédé)" value={form.deces} onChange={(v) => set('deces', v)} />

                <div className="field-row">
                  <label>Sexe *
                    <select value={form.sexe} onChange={(e) => set('sexe', e.target.value)}>
                      <option value="">Choisir…</option>
                      <option value="F">Femme</option>
                      <option value="H">Homme</option>
                      <option value="X">Non binaire</option>
                      <option value="A">Autre</option>
                    </select>
                  </label>
                  <label>Maison
                    <select
                      value={addHouseMode ? '__add_house__' : form.maison}
                      onChange={(e) => {
                        if (e.target.value === '__add_house__') {
                          setAddHouseMode(true);
                          set('maison', '');
                        } else {
                          setAddHouseMode(false);
                          set('maison', e.target.value);
                        }
                      }}
                    >
                      <option value="">Aucune maison</option>
                      {houses.map(h => <option key={h} value={h}>{h}</option>)}
                      <option value="__add_house__">＋ Ajouter une maison…</option>
                    </select>
                    {addHouseMode && (
                      <input
                        autoFocus
                        placeholder="Nom de la nouvelle maison"
                        value={form.maison}
                        maxLength={100}
                        onChange={(e) => set('maison', e.target.value)}
                      />
                    )}
                  </label>
                </div>

                <div className="photo-editor">
                  <span className="photo-editor-label">Photo (facultatif)</span>
                  <div className="photo-editor-row">
                    <div className="photo-editor-preview-wrap">
                      <img
                        className="photo-editor-preview"
                        src={photoPreview || (person ? getPhotoUrl(person.id) : FALLBACK_SILHOUETTE)}
                        style={photoFile ? { objectPosition: photoCrop.x + '% ' + photoCrop.y + '%', transform: 'scale(' + photoCrop.zoom + ')' } : undefined}
                        alt={person ? `Photo actuelle de ${person.prenom}` : 'Silhouette par défaut'}
                        onError={(e) => { e.currentTarget.src = FALLBACK_SILHOUETTE; }}
                      />
                    </div>
                    <div className="photo-editor-actions">
                      <input
                        ref={photoInputRef}
                        className="photo-editor-input"
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => {
                          setPhotoFile(e.target.files?.[0] ?? null);
                          setPhotoCrop({ x: 50, y: 50, zoom: 1 });
                          setError('');
                        }}
                      />
                      <button type="button" className="photo-edit-button" onClick={() => photoInputRef.current?.click()}>
                        {photoFile ? 'Changer la sélection' : 'Modifier la photo'}
                      </button>
                      {photoFile && <small>{photoFile.name}</small>}
                      {photoFile && (
                        <button type="button" className="photo-edit-button" onClick={() => setShowCropPopup(true)}>
                          Recadrer la photo
                        </button>
                      )}
                    </div>
                  </div>
                  <small>JPG, PNG ou WebP. La photo sera privée et réservée aux membres ayant le code familial. Une nouvelle photo remplace l’ancienne.</small>
                  {showCropPopup && photoFile && photoPreview && (
                    <div className="photo-crop-overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCropPopup(false); }}>
                      <section className="photo-crop-popup" role="dialog" aria-modal="true" aria-labelledby="photo-crop-title">
                        <h3 id="photo-crop-title">Recadrer la photo</h3>
                        <p>Déplacez l’image pour placer le visage au centre du cercle, puis ajustez le zoom.</p>
                        <div
                          className="photo-crop-viewport"
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            cropDragRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
                          }}
                          onPointerMove={(e) => {
                            const drag = cropDragRef.current;
                            if (!drag || drag.pointerId !== e.pointerId) return;
                            const rect = e.currentTarget.getBoundingClientRect();
                            const image = e.currentTarget.querySelector('img');
                            if (!image || !image.naturalWidth || !image.naturalHeight) return;
                            const dx = e.clientX - drag.x;
                            const dy = e.clientY - drag.y;
                            cropDragRef.current = { ...drag, x: e.clientX, y: e.clientY };

                            // Convertit le déplacement du doigt en pourcentage de toute la
                            // zone réellement déplaçable de l'image (et non du cercle).
                            // Ainsi, à 100 %, on peut atteindre exactement chaque bord
                            // de la photo originale, même sans zoom supplémentaire.
                            const baseScale = Math.max(
                              rect.width / image.naturalWidth,
                              rect.height / image.naturalHeight,
                            );
                            setPhotoCrop(current => {
                              const renderedWidth = image.naturalWidth * baseScale * current.zoom;
                              const renderedHeight = image.naturalHeight * baseScale * current.zoom;
                              const overflowX = Math.max(0, renderedWidth - rect.width);
                              const overflowY = Math.max(0, renderedHeight - rect.height);
                              return {
                                ...current,
                                x: overflowX > 0
                                  ? Math.max(0, Math.min(100, current.x - dx / overflowX * 100))
                                  : current.x,
                                y: overflowY > 0
                                  ? Math.max(0, Math.min(100, current.y - dy / overflowY * 100))
                                  : current.y,
                              };
                            });
                          }}
                          onPointerUp={() => { cropDragRef.current = null; }}
                          onPointerCancel={() => { cropDragRef.current = null; }}
                          onLostPointerCapture={() => { cropDragRef.current = null; }}
                        >
                          <img
                            src={photoPreview}
                            alt="Aperçu du recadrage"
                            draggable={false}
                            onLoad={(e) => setPhotoDimensions({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
                            style={(() => {
                              const ratio = photoDimensions.width && photoDimensions.height
                                ? photoDimensions.width / photoDimensions.height
                                : 1;
                              const width = Math.max(100, ratio * 100) * photoCrop.zoom;
                              const height = Math.max(100, 100 / ratio) * photoCrop.zoom;
                              return {
                                width: width + '%',
                                height: height + '%',
                                left: -((width - 100) * photoCrop.x / 100) + '%',
                                top: -((height - 100) * photoCrop.y / 100) + '%',
                              };
                            })()}
                          />
                          <span className="photo-crop-circle" aria-hidden="true" />
                        </div>
                        <div className="photo-crop-zoom">
                          <button type="button" aria-label="Dézoomer" disabled={photoCrop.zoom <= 1} onClick={() => setPhotoCrop(current => ({ ...current, zoom: Math.max(1, Math.round((current.zoom - 0.1) * 10) / 10) }))}>−</button>
                          <span>{Math.round(photoCrop.zoom * 100)} %</span>
                          <button type="button" aria-label="Zoomer" disabled={photoCrop.zoom >= 3} onClick={() => setPhotoCrop(current => ({ ...current, zoom: Math.min(3, Math.round((current.zoom + 0.1) * 10) / 10) }))}>+</button>
                        </div>
                        <div className="photo-crop-popup-actions">
                          <button type="button" className="photo-crop-cancel" onClick={() => { setPhotoCrop({ x: 50, y: 50, zoom: 1 }); setShowCropPopup(false); }}>Réinitialiser</button>
                          <button type="button" className="photo-crop-confirm" onClick={() => setShowCropPopup(false)}>Valider le cadrage</button>
                        </div>
                      </section>
                    </div>
                  )}
                </div>

                <h3>Liens familiaux</h3>
                <PersonPicker label="Père" all={persons} persons={others.filter(p => p.sexe.toUpperCase() !== 'F')} value={form.pere} onChange={(id) => set('pere', id)} />
                <PersonPicker label="Mère" all={persons} persons={others.filter(p => p.sexe.toUpperCase() !== 'H')} value={form.mere} onChange={(id) => set('mere', id)} />
                <PersonPicker
                  label="Conjoint(e)"
                  all={persons}
                  persons={others}
                  value={form.conjoint}
                  onChange={(id) => {
                    if (id !== form.conjoint) set('divorced', false);
                    set('conjoint', id);
                  }}
                />
                <label className="divorced-checkbox">
                  <input
                    type="checkbox"
                    checked={form.divorced}
                    disabled={!form.conjoint}
                    onChange={(e) => set('divorced', e.target.checked)}
                  />
                  <span>Les conjoints sont divorcés</span>
                </label>

                <label>Message ou recommandation
                  <textarea rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
                </label>
                <label>Votre nom<input maxLength={80} value={auteur} onChange={(e) => setAuteur(e.target.value)} /></label>

                {error && <p className="suggestion-error" role="alert">{error}</p>}
                {mode === 'modification' && personId && (
                  <button type="button" className="person-delete-btn form-delete-btn" onClick={requestDeletion} disabled={deletionSending || status === 'sending'}>
                    {deletionSending ? 'Envoi de la demande…' : 'Supprimer cette personne'}
                  </button>
                )}
                <button type="submit" className="suggestion-submit" disabled={status === 'sending'}>
                  {status === 'sending' ? 'Envoi…' : 'Envoyer'}
                </button>
              </>
            )}
          </form>
        )}
      </div>
    </div>
  );
}

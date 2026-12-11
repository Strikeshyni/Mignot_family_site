import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { Person } from '../types/types';
import PersonPicker from './PersonPicker';
import { describeSuggestion, mailtoLink, sendSuggestion, toCsvRecord } from '../utils/suggestions';
import type { CsvRecord, Suggestion } from '../utils/suggestions';
import '../styles/SuggestionForm.css';

interface Props {
  persons: Person[];
  initialId?: string; // personne présélectionnée (ouverture depuis sa fiche)
  onClose: () => void;
}

type DateParts = { jour: string; mois: string; annee: string };

const EMPTY_DATE: DateParts = { jour: '', mois: '', annee: '' };

async function resizePhoto(file: File): Promise<{ full: string; thumbnail: string }> {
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
  const scale = Math.min(1, 1600 / Math.max(source.naturalWidth, source.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Impossible de préparer la photo.');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const output = canvas.toDataURL('image/jpeg', 0.78);
  if (output.length > 6.5 * 1024 * 1024) throw new Error('La photo compressée reste trop volumineuse.');
  const thumbScale = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
  const thumbnailCanvas = document.createElement('canvas');
  thumbnailCanvas.width = Math.max(1, Math.round(canvas.width * thumbScale));
  thumbnailCanvas.height = Math.max(1, Math.round(canvas.height * thumbScale));
  const thumbnailContext = thumbnailCanvas.getContext('2d');
  if (!thumbnailContext) throw new Error('Impossible de créer la miniature.');
  thumbnailContext.drawImage(canvas, 0, 0, thumbnailCanvas.width, thumbnailCanvas.height);
  return { full: output, thumbnail: thumbnailCanvas.toDataURL('image/jpeg', 0.72) };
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

export default function SuggestionForm({ persons, initialId, onClose }: Props) {
  const personMap = useMemo(() => new Map(persons.map(p => [p.id, p])), [persons]);
  const houses = useMemo(
    () => Array.from(new Set(persons.map(p => p.maison).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'fr')),
    [persons],
  );

  const valuesOf = (p?: Person) => ({
    nom: p?.nomNaissance ?? '',
    prenom: p?.prenom ?? '',
    naissance: p ? toParts(p.dateNaissance, p.jourMoisNaissance) : EMPTY_DATE,
    deces: p ? toParts(p.dateDeces, p.jourMoisDeces) : EMPTY_DATE,
    sexe: p?.sexe.toUpperCase() ?? '',
    maison: p?.maison ?? '',
    pere: p?.pere ?? '',
    mere: p?.mere ?? '',
    conjoint: p?.conjoint ?? '',
  });

  const initial = initialId ? personMap.get(initialId) : undefined;
  const [mode, setMode] = useState<'modification' | 'ajout'>('modification');
  const [personId, setPersonId] = useState(initial?.id ?? '');
  const [form, setForm] = useState(() => valuesOf(initial));
  const [message, setMessage] = useState('');
  const [auteur, setAuteur] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<'edit' | 'sending' | 'sheet' | 'mail' | 'failed'>('edit');
  const [fallback, setFallback] = useState({ subject: '', body: '' });
  const [copied, setCopied] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);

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
    setError('');
  };

  const chooseMode = (next: typeof mode) => {
    if (next === mode) return;
    setMode(next);
    choosePerson('');
  };

  // La fiche au format des colonnes du CSV
  const toRecord = (v: typeof form, base?: Person): CsvRecord => ({
    id: base?.id ?? 'NOUVEAU',
    nomNaissance: clean(v.nom),
    prenom: clean(v.prenom),
    autresPrenoms: base?.autresPrenoms ?? '',
    dateNaissance: v.naissance.annee,
    jourMoisNaissance: toJourMois(v.naissance),
    dateDeces: v.deces.annee,
    jourMoisDeces: toJourMois(v.deces),
    mere: v.mere,
    pere: v.pere,
    conjoint: v.conjoint,
    sexe: v.sexe,
    maison: clean(v.maison),
    // Un changement de conjoint annule la mention "divorcé"
    divorce: base?.divorced && base.conjoint === v.conjoint ? 'TRUE' : '',
    quizz: !base || base.quizz ? 'TRUE' : '',
  });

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
    let photoThumbnailData: string | undefined;
    if (photoFile) {
      try {
        const resized = await resizePhoto(photoFile);
        photoData = resized.full;
        photoThumbnailData = resized.thumbnail;
      }
      catch (err) { setError(err instanceof Error ? err.message : 'Photo illisible.'); return; }
    }

    const suggestion: Suggestion = {
      type: mode,
      photoData,
      photoThumbnailData,
      auteur: clean(auteur),
      message: message.trim(),
      personne: record,
      avant: before,
    };

    setStatus('sending');
    try {
      setStatus(await sendSuggestion(suggestion, persons));
    } catch (err) {
      console.error('Envoi de la proposition impossible :', err);
      setFallback(describeSuggestion(suggestion, persons));
      setCopied(false);
      setStatus('failed');
    }
  };

  useEffect(() => {
    if (status !== 'sheet') return;
    const timer = window.setTimeout(() => window.location.reload(), 1200);
    return () => window.clearTimeout(timer);
  }, [status]);

  const copy = () => {
    navigator.clipboard?.writeText(`${fallback.subject}\n\n${fallback.body}`).then(() => setCopied(true), () => setCopied(false));
  };

  const others = persons.filter(p => p.id !== personId);

  return (
    <div className="suggestion-overlay">
      <div className="suggestion-modal" role="dialog" aria-modal="true" aria-labelledby="suggestion-title">
        <header>
          <h2 id="suggestion-title">Information incorrecte ou recommandation</h2>
          <button type="button" className="suggestion-close" onClick={onClose} aria-label="Fermer">✕</button>
        </header>

        {(status === 'sheet' || status === 'mail') && (
          <div className="suggestion-body">
            <p>
              {status === 'sheet'
                ? "✅ Merci ! L'information est enregistrée. Elle apparaîtra dans l'arbre à la prochaine mise à jour du site."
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

                <DateFields legend="Date de naissance" value={form.naissance} onChange={(v) => set('naissance', v)} />
                <DateFields legend="Date de décès (si décédé)" value={form.deces} onChange={(v) => set('deces', v)} />

                <div className="field-row">
                  <label>Sexe *
                    <select value={form.sexe} onChange={(e) => set('sexe', e.target.value)}>
                      <option value="">Choisir…</option>
                      <option value="F">Femme</option>
                      <option value="H">Homme</option>
                    </select>
                  </label>
                  <label>Maison
                    <input list="houses" value={form.maison} onChange={(e) => set('maison', e.target.value)} />
                    <datalist id="houses">{houses.map(h => <option key={h} value={h} />)}</datalist>
                  </label>
                </div>

                <label>Photo (facultatif)
                  <input type="file" accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)} />
                  <small>JPG, PNG ou WebP. La photo sera privée et réservée aux membres ayant le code familial. Une nouvelle photo remplace l’ancienne. Pour une personne existante, la photo peut être ajoutée même si son prénom ou son nom manque.</small>
                </label>

                <h3>Liens familiaux</h3>
                <PersonPicker label="Père" all={persons} persons={others.filter(p => p.sexe.toUpperCase() !== 'F')} value={form.pere} onChange={(id) => set('pere', id)} />
                <PersonPicker label="Mère" all={persons} persons={others.filter(p => p.sexe.toUpperCase() !== 'H')} value={form.mere} onChange={(id) => set('mere', id)} />
                <PersonPicker label="Conjoint(e)" all={persons} persons={others} value={form.conjoint} onChange={(id) => set('conjoint', id)} />

                <label>Message ou recommandation
                  <textarea rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
                </label>
                <label>Votre nom<input maxLength={80} value={auteur} onChange={(e) => setAuteur(e.target.value)} /></label>

                {error && <p className="suggestion-error" role="alert">{error}</p>}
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

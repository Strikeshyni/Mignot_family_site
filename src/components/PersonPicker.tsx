import { useState } from 'react';
import type { Person } from '../types/types';
import { getFormattedName } from '../utils/helper';

interface Props {
  label: string;
  persons: Person[]; // personnes proposées
  all: Person[];     // tout l'arbre, pour retrouver le nom marital
  value: string; // ID de la personne choisie, '' si aucune
  onChange: (id: string) => void;
}

const normalize = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function PersonPicker({ label, persons, all, value, onChange }: Props) {
  const [search, setSearch] = useState('');
  const selected = persons.find(p => p.id === value);
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const spouseName = (p: Person) => all.find(o => o.id === p.conjoint)?.nomNaissance ?? '';
  const results = words.length
    ? persons
        .filter(p => words.every(w => normalize(`${p.id} ${p.prenom} ${p.autresPrenoms} ${p.nomNaissance} ${spouseName(p)}`).includes(w)))
        .slice(0, 6)
    : [];

  const pick = (id: string) => {
    setSearch('');
    onChange(id);
  };

  const describe = (p: Person) => `${getFormattedName(p) || p.id}${p.dateNaissance ? ` (${p.dateNaissance})` : ''}`;

  return (
    <div className="person-picker">
      <span className="picker-label">{label}</span>
      {selected ? (
        <div className="picker-selected">
          <span>{describe(selected)}</span>
          <button type="button" onClick={() => pick('')} aria-label={`Retirer : ${label}`}>✕</button>
        </div>
      ) : (
        <>
          <input
            type="search"
            placeholder="Taper un prénom, un nom ou un ID…"
            aria-label={label}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault(); // Entrée choisit la personne, sans envoyer le formulaire
              if (results[0]) pick(results[0].id);
            }}
          />
          {words.length > 0 && (
            <ul className="picker-results">
              {results.map(p => (
                <li key={p.id}><button type="button" onClick={() => pick(p.id)}>{describe(p)}</button></li>
              ))}
              {results.length === 0 && <li className="picker-empty">Aucun résultat</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

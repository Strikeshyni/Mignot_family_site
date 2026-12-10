// Pseudo et points gardés dans le navigateur (localStorage)
const PSEUDO_KEY = 'quiz_pseudo';
const POINTS_KEY = 'quiz_points'; // { pseudo: { partie: points } }
const LAST_KEY = 'quiz_last';     // dernière room rejointe, pour y revenir

export interface Session {
  roomId: string;
  playerId: string;
}

const read = (storage: () => Storage, key: string): string => {
  try { return storage().getItem(key) ?? ''; } catch { return ''; }
};
const write = (storage: () => Storage, key: string, value: string) => {
  try { storage().setItem(key, value); } catch { /* navigation privée : on ignore */ }
};
const parse = <T,>(text: string, fallback: T): T => {
  try { return text ? (JSON.parse(text) as T) : fallback; } catch { return fallback; }
};

export const normalizePseudo = (s: string) => s.trim().toLocaleLowerCase('fr');

export const loadPseudo = () => read(() => localStorage, PSEUDO_KEY);
export const savePseudo = (pseudo: string) => write(() => localStorage, PSEUDO_KEY, pseudo);

type Points = Record<string, Record<string, number>>;
const loadPoints = () => parse<Points>(read(() => localStorage, POINTS_KEY), {});

export const getTotalPoints = (pseudo: string): number =>
  Object.values(loadPoints()[normalizePseudo(pseudo)] ?? {}).reduce((sum, n) => sum + n, 0);

/** Enregistre le score d'une partie. Réécrire la même partie ne compte pas deux fois. */
export function recordPoints(pseudo: string, game: string, score: number) {
  const points = loadPoints();
  const key = normalizePseudo(pseudo);
  points[key] = { ...points[key], [game]: score };
  write(() => localStorage, POINTS_KEY, JSON.stringify(points));
}

// Session en cours : propre à l'onglet, elle survit à un rechargement
export const loadSession = () => parse<Session | null>(read(() => sessionStorage, 'quiz_session'), null);
export const saveSession = (s: Session | null) => {
  write(() => sessionStorage, 'quiz_session', s ? JSON.stringify(s) : '');
  if (s) write(() => localStorage, LAST_KEY, JSON.stringify(s));
};
export const loadLastSession = () => parse<Session | null>(read(() => localStorage, LAST_KEY), null);

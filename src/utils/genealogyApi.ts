import type { Person } from '../types/types';

export const GENEALOGY_API_URL = import.meta.env.VITE_GENEALOGY_API_URL ?? 'https://script.google.com/macros/s/AKfycbzAejPUZq9zJEL9Cs28F2eJ5Lht7-Qh7rBoC6MnNKTVGjRaMz0Qk30pSFGGuBbxwc7Rmw/exec';
const TOKEN_KEY = 'mignot_family_session_v1';
type ApiPerson = Partial<Person> & { id: string; prenom: string };
type ApiResponse = { success?: boolean; token?: string; expiresAt?: number; persons?: ApiPerson[]; access?: string; message?: string; photos?: Record<string, string> };

function readSession(): { token: string; expiresAt: number } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
    if (value?.token && value.expiresAt > Date.now()) return value;
  } catch { /* session invalide */ }
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}
async function request(payload: unknown): Promise<ApiResponse> {
  const response = await fetch(GENEALOGY_API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8', Accept: 'application/json' }, body: JSON.stringify(payload) });
  if (!response.ok) throw new Error(`Erreur serveur (${response.status})`);
  const data = await response.json() as ApiResponse;
  if (!data.success) throw new Error(data.message || 'Requête refusée.');
  return data;
}
export async function unlockFamily(code: string): Promise<void> {
  const data = await request({ action: 'unlock', code });
  if (!data.token) throw new Error('Le serveur n’a pas fourni de session.');
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token: data.token, expiresAt: data.expiresAt || Date.now() + 6 * 60 * 60 * 1000 }));
}
export async function loadGenealogy(): Promise<{ persons: Person[]; unlocked: boolean }> {
  const session = readSession();
  const data = await request({ action: 'tree', token: session?.token });
  if (!Array.isArray(data.persons)) throw new Error(data.message || 'Réponse de l’arbre invalide.');
  return { unlocked: data.access === 'family', persons: data.persons.map(p => ({
    id: p.id, prenom: p.prenom || '', nomNaissance: p.nomNaissance || '', autresPrenoms: p.autresPrenoms || '',
    dateNaissance: p.dateNaissance || '', jourMoisNaissance: p.jourMoisNaissance || '', dateDeces: p.dateDeces || '',
    jourMoisDeces: p.jourMoisDeces || '', mere: p.mere || '', pere: p.pere || '', conjoint: p.conjoint || '',
    sexe: p.sexe || '', maison: p.maison || '', divorced: Boolean(p.divorced), quizz: Boolean(p.quizz),
  })) };
}
export function getFamilyToken(): string | null { return readSession()?.token ?? null; }
export function clearFamilySession(): void { sessionStorage.removeItem(TOKEN_KEY); }

/** Charge les photos Drive uniquement avec un jeton familial valide. */
export async function loadFamilyPhotos(): Promise<Record<string, string>> {
  const session = readSession();
  if (!session) return {};
  const data = await request({ action: 'photos', token: session.token });
  return data.photos || {};
}

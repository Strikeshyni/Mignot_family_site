import type { Person } from '../types/types';

export const GENEALOGY_API_URL = import.meta.env.VITE_GENEALOGY_API_URL ?? 'https://script.google.com/macros/s/AKfycbzAejPUZq9zJEL9Cs28F2eJ5Lht7-Qh7rBoC6MnNKTVGjRaMz0Qk30pSFGGuBbxwc7Rmw/exec';
const TOKEN_KEY = 'mignot_family_session_v1';
const PHOTO_DB = 'mignot-family-private-photos';
const PHOTO_STORE = 'photos';
type ApiPerson = Partial<Person> & { id: string; prenom: string };
type ApiResponse = { success?: boolean; token?: string; expiresAt?: number; persons?: ApiPerson[]; access?: string; message?: string; photos?: Record<string, string>; manifest?: Record<string, number> };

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
export function clearFamilySession(): void { sessionStorage.removeItem(TOKEN_KEY); void clearFamilyPhotoCache(); }

export async function clearFamilyPhotoCache(): Promise<void> {
  photoMemory.clear();
  photoManifest = {};
  const db = await openPhotoDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    const tx = db.transaction(PHOTO_STORE, 'readwrite');
    tx.objectStore(PHOTO_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

let photoManifest: Record<string, number> = {};
const photoMemory = new Map<string, { updatedAt: number; dataUrl: string }>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openPhotoDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) dbPromise = new Promise(resolve => {
    const opening = indexedDB.open(PHOTO_DB, 1);
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains(PHOTO_STORE)) opening.result.createObjectStore(PHOTO_STORE, { keyPath: 'id' });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => resolve(null);
  });
  return dbPromise;
}
async function readCachedPhoto(id: string): Promise<{ updatedAt: number; dataUrl: string } | null> {
  const memory = photoMemory.get(id);
  if (memory) return memory;
  const db = await openPhotoDb();
  if (!db) return null;
  return new Promise(resolve => {
    const tx = db.transaction(PHOTO_STORE, 'readonly');
    const req = tx.objectStore(PHOTO_STORE).get(id);
    req.onsuccess = () => {
      const value = req.result;
      if (value?.dataUrl && typeof value.updatedAt === 'number') {
        photoMemory.set(id, value);
        resolve(value);
      } else resolve(null);
    };
    req.onerror = () => resolve(null);
  });
}
async function writeCachedPhoto(id: string, updatedAt: number, dataUrl: string): Promise<void> {
  const value = { id, updatedAt, dataUrl };
  photoMemory.set(id, value);
  const db = await openPhotoDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    const tx = db.transaction(PHOTO_STORE, 'readwrite');
    tx.objectStore(PHOTO_STORE).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/** Récupère uniquement les métadonnées des photos, sans télécharger les images. */
export async function prepareFamilyPhotoManifest(): Promise<void> {
  const session = readSession();
  if (!session) { photoManifest = {}; return; }
  const data = await request({ action: 'photoManifest', token: session.token });
  photoManifest = data.manifest || {};
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('family-photo-manifest-ready'));
}
export function hasFamilyPhoto(id: string): boolean {
  return Boolean(photoManifest[id]);
}

/** Charge uniquement les photos demandées, en réutilisant le cache IndexedDB si elles n'ont pas changé. */
export async function loadFamilyPhotos(ids: string[], onBatch?: (photos: Record<string, string>) => void): Promise<Record<string, string>> {
  const session = readSession();
  if (!session) return {};
  const uniqueIds = Array.from(new Set(ids)).filter(id => Boolean(photoManifest[id]));
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const id of uniqueIds) {
    const cached = await readCachedPhoto(id);
    if (cached && cached.updatedAt === photoManifest[id]) result[id] = cached.dataUrl;
    else missing.push(id);
  }
  if (Object.keys(result).length) onBatch?.({ ...result });
  for (let offset = 0; offset < missing.length; offset += 16) {
    const batch = missing.slice(offset, offset + 16);
    const data = await request({ action: 'photos', token: session.token, ids: batch });
    for (const [id, dataUrl] of Object.entries(data.photos || {})) {
      if (photoManifest[id] && dataUrl) {
        result[id] = dataUrl;
        await writeCachedPhoto(id, photoManifest[id], dataUrl);
      }
    }
    if (Object.keys(data.photos || {}).length) onBatch?.({ ...data.photos });
  }
  return result;
}

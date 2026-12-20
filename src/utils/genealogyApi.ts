import type { Person } from '../types/types';

export const GENEALOGY_API_URL = import.meta.env.VITE_GENEALOGY_API_URL ?? 'https://script.google.com/macros/s/AKfycbzAejPUZq9zJEL9Cs28F2eJ5Lht7-Qh7rBoC6MnNKTVGjRaMz0Qk30pSFGGuBbxwc7Rmw/exec';
const TOKEN_KEY = 'mignot_family_session_v1';
const PHOTO_DB = 'mignot-family-private-photos-originals-v2';
const PHOTO_STORE = 'photos';
type ApiPerson = Partial<Person> & { id: string; prenom: string };
type ApiResponse = { success?: boolean; token?: string; expiresAt?: number; persons?: ApiPerson[]; access?: string; message?: string; photos?: Record<string, string>; manifest?: Record<string, number>; photoToken?: string; photoTokenExpiresAt?: number; emailSent?: boolean };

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
    sexe: p.sexe || '', maison: p.maison || '', email: p.email || '', telephone: p.telephone || '',
    poste: p.poste || '', entreprise: p.entreprise || '', dateDerniereModification: p.dateDerniereModification || '', divorced: Boolean(p.divorced), quizz: Boolean(p.quizz),
  })) };
}
export async function sendPersonDeletionRequest(id: string, name: string, author: string): Promise<void> {
  const token = readSession()?.token;
  if (!token) throw new Error('Session familiale invalide ou expirée.');
  const result = await request({ action: 'deleteRequest', token, id, name, author });
  if (!result.emailSent) throw new Error('La demande n’a pas pu être envoyée par e-mail. Réessayez plus tard.');
}
export function getFamilyToken(): string | null { return readSession()?.token ?? null; }
export function clearFamilySession(): void { sessionStorage.removeItem(TOKEN_KEY); photoAccessToken = null; void clearFamilyPhotoCache(); }

export async function clearFamilyPhotoCache(): Promise<void> {
  photoMemory.clear();
  photoManifest = {};
  if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase('mignot-family-private-photos');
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

let photoAccessToken: { token: string; expiresAt: number } | null = null;

function photoApiUrl(path: string): string {
  const base = String(import.meta.env.VITE_PHOTO_API_URL || '').replace(/\/$/, '');
  if (!base) throw new Error('Le service photo Cloudflare n’est pas configuré (VITE_PHOTO_API_URL).');
  return base + path;
}
async function getPhotoAccessToken(): Promise<string> {
  if (!readSession()) throw new Error('Session familiale expirée.');
  if (photoAccessToken && photoAccessToken.expiresAt > Date.now() + 30_000) return photoAccessToken.token;
  const data = await request({ action: 'photoAccess', token: getFamilyToken() });
  if (!data.photoToken || !data.photoTokenExpiresAt) throw new Error('Le serveur n’a pas autorisé l’accès aux photos.');
  photoAccessToken = { token: data.photoToken, expiresAt: data.photoTokenExpiresAt };
  return photoAccessToken.token;
}
async function photoRequest(path: string, method = 'GET', body?: Blob): Promise<Response> {
  const token = await getPhotoAccessToken();
  const response = await fetch(photoApiUrl(path), {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'image/jpeg' } : {}) },
    body,
  });
  if (!response.ok) throw new Error(`Service photo indisponible (${response.status}).`);
  return response;
}

/** Récupère un index léger depuis R2 ; aucune recherche Drive/App Script au chargement. */
export async function prepareFamilyPhotoManifest(): Promise<void> {
  if (!readSession()) { photoManifest = {}; photoAccessToken = null; return; }
  const response = await photoRequest('/manifest');
  photoManifest = await response.json() as Record<string, number>;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('family-photo-manifest-ready'));
}
export function hasFamilyPhoto(id: string): boolean {
  return Boolean(photoManifest[id]);
}

function bytesToDataUrl(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Impossible de lire la photo téléchargée.'));
    const safeBuffer = new Uint8Array(bytes.byteLength);
    safeBuffer.set(bytes);
    reader.readAsDataURL(new Blob([safeBuffer.buffer], { type: 'image/jpeg' }));
  });
}

/** Télécharge les photos originales R2 en parallèle avec cache mémoire + IndexedDB. */
export async function loadFamilyPhotos(ids: string[], onBatch?: (photos: Record<string, string>) => void): Promise<Record<string, string>> {
  if (!readSession()) return {};
  const uniqueIds = Array.from(new Set(ids)).filter(id => Boolean(photoManifest[id]));
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const id of uniqueIds) {
    const cached = await readCachedPhoto(id);
    if (cached && cached.updatedAt === photoManifest[id]) result[id] = cached.dataUrl;
    else missing.push(id);
  }
  if (Object.keys(result).length) onBatch?.({ ...result });

  const concurrency = 12;
  for (let offset = 0; offset < missing.length; offset += concurrency) {
    const batch = missing.slice(offset, offset + concurrency);
    const downloaded = await Promise.all(batch.map(async id => {
      const response = await photoRequest(`/photo/${encodeURIComponent(id)}/original.jpg`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return [id, await bytesToDataUrl(bytes)] as const;
    }));
    const photos: Record<string, string> = {};
    await Promise.all(downloaded.map(async ([id, dataUrl]) => {
      photos[id] = dataUrl;
      result[id] = dataUrl;
      await writeCachedPhoto(id, photoManifest[id], dataUrl);
    }));
    onBatch?.(photos);
  }
  return result;
}

/** Copie uniquement l'original dans R2 après l'enregistrement Drive via Apps Script. */
export async function uploadFamilyPhoto(personId: string, fullDataUrl: string): Promise<void> {
  if (!readSession()) throw new Error('Authentification familiale requise.');
  if (!/^ID-\d+$/i.test(personId)) throw new Error('Identifiant de personne invalide.');
  const toBlob = async (dataUrl: string) => (await fetch(dataUrl)).blob();
  const fullBlob = await toBlob(fullDataUrl);
  await photoRequest(`/photo/${encodeURIComponent(personId)}/original.jpg`, 'PUT', fullBlob);
  const updatedAt = Date.now();
  photoManifest[personId] = updatedAt;
  const dataUrl = await bytesToDataUrl(new Uint8Array(await fullBlob.arrayBuffer()));
  await writeCachedPhoto(personId, updatedAt, dataUrl);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('family-photo-manifest-ready'));
}

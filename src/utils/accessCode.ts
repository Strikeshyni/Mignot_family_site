const STORAGE_KEY = 'app_access_hash_v1';
// Changez cette chaîne si vous voulez invalider d'anciens accès enregistrés
const ACCESS_SALT = 'family-genealogy-2026-salt';

// Exemple : hash SHA-256 de `${ACCESS_SALT}:{code}`
export const EXPECTED_ACCESS_HASH = '13e5cb9726ca89bef74225400d5e830268bf832eabbe55633730471fcaa0a854';

export function isValidFourDigitCode(code: string): boolean {
  return /^\d{4}$/.test(code.trim());
}

export async function hashAccessCode(code: string): Promise<string> {
  const clean = code.trim();
  const payload = new TextEncoder().encode(`${ACCESS_SALT}:${clean}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyAccessCode(code: string, expectedHash = EXPECTED_ACCESS_HASH): Promise<boolean> {
  if (!isValidFourDigitCode(code) || !expectedHash) return false;
  const actualHash = await hashAccessCode(code);
  // Comparaison en temps constant sur la longueur du hash hex
  if (actualHash.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < actualHash.length; i++) {
    diff |= actualHash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

export function saveStoredAccessHash(hash: string): void {
  localStorage.setItem(STORAGE_KEY, hash);
}

export function loadStoredAccessHash(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}

export function clearStoredAccessHash(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export async function hasValidStoredAccess(expectedHash = EXPECTED_ACCESS_HASH): Promise<boolean> {
  if (!expectedHash) return false;
  const stored = loadStoredAccessHash();
  if (!stored || stored.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < stored.length; i++) {
    diff |= stored.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}
import { useCallback, useEffect, useState } from 'react';
import './App.css';
import GenealogyPage from './pages/GenealogyPage';
import GamesPage from './pages/GamesPage';
import { clearFamilySession, loadGenealogy, unlockFamily } from './utils/genealogyApi';
import type { Person } from './types/types';

type Page = 'genealogie' | 'jeux';
export default function App() {
  const [persons, setPersons] = useState<Person[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [page, setPage] = useState<Page>('genealogie');
  const [gamesOpened, setGamesOpened] = useState(false);
  const refreshTree = useCallback(async () => { const data = await loadGenealogy(); setPersons(data); return data; }, []);
  useEffect(() => {
    let active = true;
    refreshTree().then(() => { if (active) { setIsUnlocked(Boolean(sessionStorage.getItem('mignot_family_session_v1'))); setIsLoading(false); } })
      .catch((error: unknown) => { if (active) { setLoadError(error instanceof Error ? error.message : 'Erreur de chargement.'); setIsLoading(false); } });
    return () => { active = false; };
  }, [refreshTree]);
  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{4}$/.test(code)) { setCodeError('Saisis le code à 4 chiffres.'); return; }
    setUnlocking(true); setCodeError('');
    try { await unlockFamily(code); await refreshTree(); setIsUnlocked(true); setCode(''); }
    catch (error) { setCodeError(error instanceof Error ? error.message : 'Code incorrect ou service indisponible.'); clearFamilySession(); }
    finally { setUnlocking(false); }
  };
  if (isLoading) return <div className="loading-state">Chargement de l'arbre...</div>;
  if (loadError && persons.length === 0) return <div className="loading-state">{loadError}<br /><button onClick={() => location.reload()}>Réessayer</button></div>;
  return <div className="app-shell">
    {!isUnlocked && <div className="guest-access-banner">
      <span>Pour accéder aux données et à toutes les fonctionnalités, saisis le code d’accès familial.</span>
      <form onSubmit={submitCode}>
        <input aria-label="Code d’accès familial" type="password" inputMode="numeric" maxLength={4} autoComplete="one-time-code" placeholder="Code à 4 chiffres" value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))} />
        <button type="submit" disabled={unlocking || code.length !== 4}>{unlocking ? 'Vérification…' : 'Déverrouiller'}</button>
      </form>
      {codeError && <small role="alert">{codeError}</small>}
    </div>}
    <nav className="top-nav"><div className="brand">
      <span className="brand-full">🌳 Généalogie Famille Louis Léon &amp; Marie-Josephe Mignot</span><span className="brand-short">🌳 Famille Mignot</span>
    </div>{isUnlocked && <div className="nav-tabs">
      <button className={`nav-tab ${page === 'genealogie' ? 'active' : ''}`} onClick={() => setPage('genealogie')}>Généalogie</button>
      <button className={`nav-tab ${page === 'jeux' ? 'active' : ''}`} onClick={() => { setPage('jeux'); setGamesOpened(true); }}>Mini-jeux</button>
    </div>}</nav>
    <div className="page-body"><div className="page" hidden={page !== 'genealogie'}><GenealogyPage persons={persons} isUnlocked={isUnlocked} /></div>
      {isUnlocked && gamesOpened && <div className="page" hidden={page !== 'jeux'}><GamesPage persons={persons} /></div>}
    </div>
  </div>;
}

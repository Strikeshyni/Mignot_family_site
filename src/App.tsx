import { useCallback, useEffect, useState } from 'react';
import './App.css';
import GenealogyPage from './pages/GenealogyPage';
import GamesPage from './pages/GamesPage';
import HelpPage from './pages/HelpPage';
import { clearFamilySession, clearFamilyPhotoCache, prepareFamilyPhotoManifest, loadGenealogy, unlockFamily } from './utils/genealogyApi';
import { clearFamilyPhotos } from './utils/helper';
import type { Person } from './types/types';

type Page = 'genealogie' | 'jeux' | 'aide';

export default function App() {
  const [persons, setPersons] = useState<Person[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [hasEntered, setHasEntered] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [page, setPage] = useState<Page>('genealogie');

  const refreshTree = useCallback(async (preservePhotos = false) => {
    const data = await loadGenealogy();
    setIsUnlocked(data.unlocked);
    if (data.unlocked) {
      if (!preservePhotos) {
        clearFamilyPhotos();
        // Les métadonnées sont récupérées en arrière-plan ; les images seront chargées à la demande.
        void prepareFamilyPhotoManifest().catch(error => console.error('Index des photos Cloudflare R2 indisponible :', error));
      }
    } else { clearFamilyPhotos(); void clearFamilyPhotoCache(); }
    setPersons(data.persons);
    return data;
  }, []);

  const refreshTreeSilently = useCallback(async () => {
    // Recharge uniquement les données : pas d'écran de chargement, pas de reset des photos.
    await refreshTree(true);
  }, [refreshTree]);

  useEffect(() => {
    let active = true;
    refreshTree()
      .then(data => {
        if (active) {
          setIsLoading(false);
          if (data.unlocked) setHasEntered(true);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(error instanceof Error ? error.message : 'Erreur de chargement.');
          setIsLoading(false);
        }
      });
    return () => { active = false; };
  }, [refreshTree]);

  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{4,12}$/.test(code)) {
      setCodeError('Saisis le code familial (4 à 12 chiffres).');
      return;
    }
    setUnlocking(true);
    setCodeError('');
    try {
      await unlockFamily(code);
      await refreshTree();
      setCode('');
      setHasEntered(true);
    } catch (error) {
      setCodeError(error instanceof Error ? error.message : 'Code incorrect ou service indisponible.');
      clearFamilySession();
      clearFamilyPhotos();
    } finally {
      setUnlocking(false);
    }
  };

  if (isLoading) return <div className="loading-state">Chargement...</div>;
  if (loadError && persons.length === 0) {
    return <div className="loading-state">{loadError}<br /><button onClick={() => location.reload()}>Réessayer</button></div>;
  }

  if (!hasEntered) {
    return (
      <main className="welcome-screen">
        <section className="welcome-card">
          <div className="welcome-tree" aria-hidden="true">🌳</div>
          <h1>Généalogie de la famille<br />Mignot</h1>
          <p className="welcome-subtitle">Louis Léon &amp; Marie-Joseph Mignot</p>
          <form className="welcome-form" onSubmit={submitCode}>
            <label htmlFor="family-code">Code d’accès familial</label>
            <input
              id="family-code"
              className="access-code-input"
              type="password"
              inputMode="numeric"
              maxLength={12}
              autoComplete="one-time-code"
              placeholder="••••"
              value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 12))}
            />
            <button type="submit" disabled={unlocking || code.length < 4}>
              {unlocking ? 'Vérification…' : 'Entrer'}
            </button>
            {codeError && <p className="form-error" role="alert">{codeError}</p>}
          </form>
          <div className="welcome-divider"><span>ou</span></div>
          <button className="guest-entry-link" onClick={() => setHasEntered(true)}>
            Rentrer sans code
          </button>
          <p className="guest-explanation">
            En rentrant sans code, une grande partie des données est anonymisée et vous n’avez pas accès aux quiz.
          </p>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      {!isUnlocked && (
        <div className="guest-access-banner">
          <span>Vous consultez la généalogie en mode anonymisé. Saisissez le code familial pour accéder aux données complètes et aux quiz.</span>
          <form onSubmit={submitCode}>
            <input
              aria-label="Code d’accès familial"
              type="password"
              inputMode="numeric"
              maxLength={12}
              autoComplete="one-time-code"
              placeholder="Code familial"
              value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 12))}
            />
            <button type="submit" disabled={unlocking || code.length < 4}>
              {unlocking ? 'Vérification…' : 'Déverrouiller'}
            </button>
          </form>
          {codeError && <small role="alert">{codeError}</small>}
        </div>
      )}
      <nav className="top-nav">
        <div className="brand">
          <span className="brand-full">🌳 Généalogie Famille Louis Léon &amp; Marie-Joseph Mignot</span>
          <span className="brand-short">🌳 Famille Mignot</span>
        </div>
        {isUnlocked && (
          <div className="nav-tabs">
            <button className={`nav-tab ${page === 'genealogie' ? 'active' : ''}`} onClick={() => setPage('genealogie')}>Généalogie</button>
            <button className={`nav-tab ${page === 'jeux' ? 'active' : ''}`} onClick={() => setPage('jeux')}>🎮 Mini-jeux</button>
          </div>
        )}
        <div className="nav-tabs">
          <button className={`nav-tab ${page === 'aide' ? 'active' : ''}`} onClick={() => setPage('aide')}>❔ Aide</button>
        </div>
      </nav>
      <div className="page-body">
        <div className="page" hidden={page !== 'genealogie'}>
          <GenealogyPage persons={persons} isUnlocked={isUnlocked} onDataUpdated={refreshTreeSilently} />
        </div>
        {isUnlocked && page === 'jeux' && (
          <div className="page"><GamesPage persons={persons} /></div>
        )}
        {page === 'aide' && (
          <div className="page"><HelpPage onOpenGenealogy={(mode) => {
            setPage('genealogie');
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('open-person-form', { detail: { mode } })), 80);
          }} onOpenGames={() => isUnlocked && setPage('jeux')} /></div>
        )}
      </div>
    </div>
  );
}

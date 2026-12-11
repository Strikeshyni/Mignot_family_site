import { useState, useEffect, useMemo } from 'react';
import './App.css';
import { parseCSV } from './utils/helper';
import GenealogyPage from './pages/GenealogyPage';
import GamesPage from './pages/GamesPage';
import AccessGate from './components/AccessGate';

type Page = 'genealogie' | 'jeux';

export default function App() {
  const [csvContent, setCsvContent] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [page, setPage] = useState<Page>('genealogie');
  // Les pages restent en mémoire : on ne perd ni sa place dans l'arbre ni sa partie en changeant d'onglet
  const [gamesOpened, setGamesOpened] = useState(false);

  useEffect(() => {
    // Le fichier dans public/ est accessible directement via son nom
    fetch('/Genealogie_Mignot_Montgolfier.csv')
      .then((res) => {
        if (!res.ok) throw new Error('Erreur lors du chargement');
        return res.text();
      })
      .then((text) => {
        setCsvContent(text);
        setIsLoading(false);
      })
      .catch((err) => {
        console.error('Erreur chargement CSV:', err);
        setIsLoading(false);
      });
  }, []);

  const persons = useMemo(() => parseCSV(csvContent), [csvContent]);

  if (isLoading) {
    return <div className="loading-state">Chargement de l'arbre...</div>;
  }

  return (
    <AccessGate>
      <div className="app-shell">
        <nav className="top-nav">
          <div className="brand">
            <span className="brand-full">🌳 Généalogie Famille Louis Léon &amp; Marie-Josephe Mignot</span>
            <span className="brand-short">🌳 Famille Mignot</span>
          </div>
          <div className="nav-tabs">
            <button
              className={`nav-tab ${page === 'genealogie' ? 'active' : ''}`}
              onClick={() => setPage('genealogie')}
            >
              Généalogie
            </button>
            <button
              className={`nav-tab ${page === 'jeux' ? 'active' : ''}`}
              onClick={() => { setPage('jeux'); setGamesOpened(true); }}
            >
              Mini-jeux
            </button>
          </div>
        </nav>

        <div className="page-body">
          <div className="page" hidden={page !== 'genealogie'}>
            <GenealogyPage persons={persons} />
          </div>
          {gamesOpened && (
            <div className="page" hidden={page !== 'jeux'}>
              <GamesPage persons={persons} />
            </div>
          )}
        </div>
      </div>
    </AccessGate>
  );
}
import { useEffect, useState } from 'react';
import { onValue, ref } from 'firebase/database';
import { db } from '../firebase';
import { getTotalPoints, normalizePseudo } from '../utils/profile';

export const ROOM_TTL_MS = 2 * 3600000;

interface ListedPlayer {
  id: string;
  name?: string;
  hasLeft?: boolean;
  connected?: boolean;
}

interface ListedRoom {
  id: string;
  status: 'LOBBY' | 'PLAYING' | 'LEADERBOARD' | 'FINISHED';
  createdAt?: number;
  isPrivate?: boolean;
  currentQuestionIndex?: number;
  questions?: unknown[];
  players?: Record<string, ListedPlayer>;
}

interface Props {
  pseudo: string;
  busy: boolean;
  error: string;
  onPseudo: (pseudo: string) => void;
  onCreate: () => void;
  onJoin: (code: string) => void;
  onClearError: () => void;
}

const isAway = (p: ListedPlayer) => p.hasLeft || p.connected === false;

function RoomList({ pseudo, busy, onJoin }: Pick<Props, 'pseudo' | 'busy' | 'onJoin'>) {
  const [rooms, setRooms] = useState<ListedRoom[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => onValue(
    ref(db, 'rooms'),
    (snapshot) => {
      const all = Object.values((snapshot.val() ?? {}) as Record<string, ListedRoom>);
      setFailed(false);
      setRooms(all
        .filter((r) => {
          const players = Object.values(r.players ?? {}).filter((p) => p.name);
          const mine = players.some((p) => normalizePseudo(p.name!) === normalizePseudo(pseudo));
          return !r.isPrivate && r.status !== 'FINISHED'
            && Date.now() - (r.createdAt ?? 0) < ROOM_TTL_MS
            // une room désertée n'est montrée qu'à ceux qui peuvent y revenir
            && (mine || players.some((p) => !isAway(p)));
        })
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));
    },
    (e) => { console.error('Liste des rooms :', e); setFailed(true); },
  ), [pseudo]);

  if (failed) return <p className="form-error">Liste indisponible : entrez le code de la room.</p>;
  if (!rooms) return <p>Recherche des rooms…</p>;
  if (rooms.length === 0) return <p>Aucune room ouverte pour le moment.</p>;

  return (
    <ul className="room-list">
      {rooms.map((r) => {
        const players = Object.values(r.players ?? {}).filter((p) => p.name);
        return (
          <li key={r.id}>
            <button className="room-item" onClick={() => onJoin(r.id)} disabled={busy}>
              <span className="room-item-head">
                <strong>Room {r.id}</strong>
                <span>{players.length} joueur{players.length > 1 ? 's' : ''}</span>
              </span>
              <span className="room-item-status">
                {r.status === 'LOBBY' ? 'En attente' : `En cours · question ${(r.currentQuestionIndex ?? 0) + 1}/${r.questions?.length ?? 10}`}
              </span>
              <span className="chips">
                {players.map((p) => <span key={p.id} className={`chip ${isAway(p) ? 'away' : ''}`}>{p.name}</span>)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function GameMenu({ pseudo, busy, error, onPseudo, onCreate, onJoin, onClearError }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(pseudo);
  const [joining, setJoining] = useState(false);
  const [code, setCode] = useState('');

  const askPseudo = !pseudo || editing;

  return (
    <div className="games-container">
      <div className="game-card welcome-card">
        <h2>🎮 Quizz Multijoueur</h2>

        {askPseudo ? (
          <form
            className="multiplayer-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              onPseudo(draft.trim());
              setEditing(false);
            }}
          >
            <p>{pseudo ? 'Choisissez votre nouveau pseudo' : 'Comment vous appelez-vous ?'}</p>
            <input type="text" placeholder="Votre pseudo" aria-label="Votre pseudo" maxLength={20} autoComplete="nickname" value={draft} onChange={(e) => setDraft(e.target.value)} className="text-input" />
            <button type="submit" className="primary-btn" disabled={!draft.trim()}>Valider</button>
            {pseudo && <button type="button" className="link-btn" onClick={() => setEditing(false)}>Annuler</button>}
          </form>
        ) : (
          <>
            <div className="profile">
              <div>
                <div className="profile-name">👤 {pseudo}</div>
                <div className="profile-points">⭐ {getTotalPoints(pseudo)} point(s) cumulés</div>
              </div>
              <button className="link-btn" onClick={() => { setDraft(pseudo); setEditing(true); onClearError(); }}>Changer de pseudo</button>
            </div>

            {joining ? (
              <div className="multiplayer-form">
                <form className="join-group" onSubmit={(e) => { e.preventDefault(); onJoin(code); }}>
                  <input type="text" inputMode="numeric" maxLength={3} placeholder="Code (ex: 042)" aria-label="Code de la room" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="text-input" />
                  <button type="submit" className="secondary-btn" disabled={busy || !code}>Rejoindre</button>
                </form>
                {error && <p className="form-error" role="alert">{error}</p>}
                <h4 className="list-title">Rooms ouvertes</h4>
                <RoomList pseudo={pseudo} busy={busy} onJoin={onJoin} />
                <button className="link-btn" onClick={() => { setJoining(false); onClearError(); }}>← Retour</button>
              </div>
            ) : (
              <div className="multiplayer-form">
                <button className="primary-btn" onClick={onCreate} disabled={busy}>Créer une room</button>
                <button className="secondary-btn" onClick={() => { setJoining(true); onClearError(); }}>Rejoindre une room</button>
                {error && <p className="form-error" role="alert">{error}</p>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

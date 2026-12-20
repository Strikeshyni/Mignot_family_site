import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { Person } from '../types/types';
import { getFormattedName, getPhotoUrl, FALLBACK_SILHOUETTE } from '../utils/helper';
import { generateQuestions } from '../utils/questions';
import type { Question } from '../utils/questions';
import GameMenu, { ROOM_TTL_MS } from '../components/GameMenu';
import { loadLastSession, loadPseudo, loadSession, normalizePseudo, recordPoints, savePseudo, saveSession } from '../utils/profile';
import type { Session } from '../utils/profile';
import { db } from '../firebase';
import { ref, onValue, set, update, get, runTransaction, onDisconnect } from 'firebase/database';
import '../styles/GamesPage.css';

interface Props {
  persons: Person[];
}

interface Player {
  id: string;
  name: string;
  score: number;
  hasAnswered: boolean;
  hasLeft?: boolean;
  connected?: boolean;
  earnedPoints?: number;
  // dernière réponse, conservée pour la retrouver après un rechargement
  lastCorrect?: boolean;
  timedOut?: boolean;
  choice?: number;
  value?: number;
  order?: string[];
  monthValue?: string;
}

interface RoomState {
  id: string;
  hostId: string;
  status: 'LOBBY' | 'PLAYING' | 'LEADERBOARD' | 'FINISHED';
  currentQuestionIndex: number;
  questionEndsAt: number;
  questionStartsAt?: number;
  createdAt?: number;
  isPrivate?: boolean;
  questions: Question[];
  players: Record<string, Player>;
  answerOrder?: string[];
  correctAnswerOrder?: string[];
}

type Answer = Pick<Player, 'choice' | 'value' | 'order' | 'monthValue'> & {
  isCorrect: boolean;
  points: number;
  timedOut: boolean;
};

const TIMEOUT_GRACE_MS = 1500; // laisse aux téléphones le temps d'envoyer leur réponse
const HOST_TAKEOVER_MS = 8000;

const durationOf = (q: Question) => (q.type === 'ORDER_BY_AGE' ? 30000 : 20000);

const isActive = (p: Player) => !p.hasLeft && p.connected !== false;
const newPlayerId = () => 'player_' + Math.random().toString(36).substring(2, 9);

const onPhotoError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  e.currentTarget.src = FALLBACK_SILHOUETTE;
};

const orderAnswer = (q: Question, order: Person[], timedOut: boolean): Answer => {
  const good = order.filter((p, i) => p.id === q.correctOrderIds![i]).length;
  return { isCorrect: good === q.correctOrderIds!.length, points: good, timedOut, order: order.map((p) => p.id) };
};

const sliderAnswer = (q: Question, value: number, timedOut: boolean): Answer => {
  const isCorrect = value === q.correctCount;
  return { isCorrect, points: isCorrect ? 1 : 0, timedOut, value };
};

const monthAnswer = (q: Question, monthValue: string, timedOut: boolean): Answer => {
  const selectedLabel = q.selectOptions?.find((opt) => opt.value === monthValue)?.label ?? '';
  const isCorrect = !!monthValue && selectedLabel === q.correctAnswerLabel;
  return { isCorrect, points: isCorrect ? 1 : 0, timedOut, monthValue };
};

export default function GamesPage({ persons }: Props) {
  const [session, setSession] = useState<Session | null>(loadSession);
  const roomId = session?.roomId ?? '';
  const myPlayerId = session?.playerId ?? '';
  const [pseudo, setPseudo] = useState(loadPseudo);

  const [room, setRoom] = useState<RoomState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const serverOffset = useRef(0);

  const [sliderValue, setSliderValue] = useState(0);
  const [selectedMonth, setSelectedMonth] = useState('');
  const [userOrder, setUserOrder] = useState<Person[]>([]);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const sliderTouched = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Refs pour éviter les closures obsolètes dans les timers
  const roomRefState = useRef(room);
  roomRefState.current = room;
  const userOrderRef = useRef(userOrder);
  userOrderRef.current = userOrder;
  const sliderValueRef = useRef(sliderValue);
  sliderValueRef.current = sliderValue;
  const selectedMonthRef = useRef(selectedMonth);
  selectedMonthRef.current = selectedMonth;

  useEffect(() => { saveSession(session); }, [session]);
  useEffect(() => { savePseudo(pseudo); }, [pseudo]);

  // Heure du serveur : les horloges des téléphones ne sont pas toutes réglées pareil
  useEffect(() => onValue(ref(db, '.info/serverTimeOffset'), (s) => { serverOffset.current = s.val() || 0; }), []);
  const serverNow = useCallback(() => Date.now() + serverOffset.current, []);

  useEffect(() => {
    if (!roomId) return;
    return onValue(ref(db, `rooms/${roomId}`), (snapshot) => {
      const data = snapshot.val();
      const mine = data?.players?.[myPlayerId];
      if (data?.status && mine?.name && !mine.hasLeft) {
        // on ignore les entrées incomplètes (joueur parti au moment d'une déconnexion)
        const players = Object.fromEntries(Object.entries(data.players as Record<string, Player>).filter(([, p]) => p.name));
        setRoom({ ...data, players });
      } else {
        setRoom(null);
        setSession(null);
      }
    });
  }, [roomId, myPlayerId]);

  const inRoom = !!roomId && room?.id === roomId;

  // Présence : signale les joueurs déconnectés (écran verrouillé, onglet fermé…)
  useEffect(() => {
    if (!inRoom) return;
    const meRef = ref(db, `rooms/${roomId}/players/${myPlayerId}/connected`);
    const unsubscribe = onValue(ref(db, '.info/connected'), (s) => {
      if (s.val() !== true) return;
      onDisconnect(meRef).set(false).then(() => set(meRef, true));
    });
    return () => {
      unsubscribe();
      onDisconnect(meRef).cancel();
    };
  }, [inRoom, roomId, myPlayerId]);

  // Si l'hôte disparaît, un autre joueur prend le relais
  const host = room?.players[room.hostId];
  const hostGone = !!room && (!host || !isActive(host));
  const hostQuit = !!room && (!host || !!host.hasLeft);
  const successor = room
    ? Object.values(room.players).filter((p) => isActive(p) && p.id !== room.hostId).map((p) => p.id).sort()[0]
    : undefined;

  useEffect(() => {
    if (!hostGone || successor !== myPlayerId) return;
    // départ volontaire : relais immédiat ; simple coupure : on attend un peu son retour
    const timer = setTimeout(() => { update(ref(db, `rooms/${roomId}`), { hostId: myPlayerId }); }, hostQuit ? 0 : HOST_TAKEOVER_MS);
    return () => clearTimeout(timer);
  }, [hostGone, hostQuit, successor, myPlayerId, roomId]);

  // Les points sont enregistrés au fil de la partie, même si on la quitte avant la fin
  const me = room?.players[myPlayerId];
  const myName = me?.name;
  const myScore = me?.score;
  const gameKey = room ? `${room.id}-${room.createdAt}` : '';
  useEffect(() => {
    if (gameKey && myName) recordPoints(myName, gameKey, myScore ?? 0);
  }, [gameKey, myName, myScore]);

  const status = room?.status;
  const qIndex = room?.currentQuestionIndex;
  const isHost = room?.hostId === myPlayerId;

  // Nouvelle question : on remet les réponses à zéro (ou on les retrouve après un rechargement)
  const questionKey = inRoom && (status === 'PLAYING' || status === 'LEADERBOARD') ? `${roomId}-${qIndex}` : '';
  useEffect(() => {
    if (!questionKey) return;
    const current = roomRefState.current!;
    const q = current.questions[current.currentQuestionIndex];
    const currentMe = current.players[myPlayerId];
    sliderTouched.current = false;
    setSliderValue(currentMe?.hasAnswered ? currentMe.value ?? 0 : 0);
    setSelectedMonth(currentMe?.hasAnswered ? currentMe.monthValue ?? '' : '');
    const items = q.itemsToOrder ?? [];
    setUserOrder(
      currentMe?.hasAnswered && currentMe.order
        ? currentMe.order.map((id) => items.find((p) => p.id === id)!).filter(Boolean)
        : items
    );
    setDraggedId(null);
    setError('');
    containerRef.current?.scrollTo({ top: 0 });
  }, [questionKey, myPlayerId]);

  const submittedKey = useRef('');

  const submitAnswer = useCallback(async (answer: Answer) => {
    const current = roomRefState.current;
    if (!current || current.status !== 'PLAYING') return;
    const index = current.currentQuestionIndex;
    const key = `${current.id}-${current.createdAt}-${index}`;
    if (submittedKey.current === key || current.players[myPlayerId]?.hasAnswered) return;
    submittedKey.current = key;

    try {
      await runTransaction(ref(db, `rooms/${current.id}`), (data) => {
        if (!data) return data;
        const player = data.players?.[myPlayerId];
        if (!player || player.hasAnswered || data.currentQuestionIndex !== index) return data;

        const totalPlayers = (Object.values(data.players) as Player[]).filter((p) => p.name && isActive(p)).length;
        let points = answer.points;

        // Bonus de rapidité, uniquement pour une réponse entièrement juste
        if (answer.isCorrect && !answer.timedOut) {
          if (data.questions[index].type === 'ORDER_BY_AGE') {
            data.answerOrder = [...(data.answerOrder || []), myPlayerId];
            points += Math.max(0, totalPlayers - (data.answerOrder.length - 1));
          } else {
            data.correctAnswerOrder = [...(data.correctAnswerOrder || []), myPlayerId];
            points = Math.max(1, totalPlayers - (data.correctAnswerOrder.length - 1));
          }
        }

        Object.assign(player, {
          score: (player.score || 0) + points,
          earnedPoints: points,
          hasAnswered: true,
          lastCorrect: answer.isCorrect,
          timedOut: answer.timedOut,
          choice: answer.choice ?? null,
          value: answer.value ?? null,
          order: answer.order ?? null,
          monthValue: answer.monthValue ?? null,
        });
        return data;
      });
    } catch (e) {
      console.error('Réponse non envoyée :', e);
      submittedKey.current = '';
      setError('Réponse non envoyée, réessayez.');
    }
  }, [myPlayerId]);

  useEffect(() => {
    const interval = setInterval(() => {
      setNow(serverNow());
      const current = roomRefState.current;
      if (!current || current.status !== 'PLAYING') return;

      if (current.questionStartsAt && serverNow() < current.questionStartsAt) return;
      const late = serverNow() - current.questionEndsAt;
      const player = current.players[myPlayerId];

      if (late >= 0 && player && !player.hasAnswered) {
        const q = current.questions[current.currentQuestionIndex];
        if (q.type === 'ORDER_BY_AGE') submitAnswer(orderAnswer(q, userOrderRef.current, true));
        else if (q.type === 'COUNT_CHILDREN' && sliderTouched.current) submitAnswer(sliderAnswer(q, sliderValueRef.current, true));
        else if (q.type === 'BIRTH_MONTH' && selectedMonthRef.current) submitAnswer(monthAnswer(q, selectedMonthRef.current, true));
        else submitAnswer({ isCorrect: false, points: 0, timedOut: true });
      }

      const active = Object.values(current.players).filter(isActive);
      const allAnswered = active.length > 0 && active.every((p) => p.hasAnswered);
      if (current.hostId === myPlayerId && (allAnswered || late >= TIMEOUT_GRACE_MS)) {
        update(ref(db, `rooms/${current.id}`), { status: 'LEADERBOARD' });
      }
    }, 200);

    return () => clearInterval(interval);
  }, [myPlayerId, submitAnswer, serverNow]);

  const newPlayer = (id: string): Player => ({
    id, name: pseudo, score: 0, hasAnswered: false, hasLeft: false, connected: true, earnedPoints: 0,
  });

  /** Exécute une action réseau en bloquant les doubles clics et en affichant les erreurs. */
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      console.error(e);
      setError('Connexion impossible. Vérifiez internet et réessayez.');
    } finally {
      setBusy(false);
    }
  };

  const createRoom = () => run(async () => {
    const questions = generateQuestions(persons);
    if (questions.length === 0) return setError('Pas assez de données dans le fichier pour créer des questions.');

    const playerId = newPlayerId();
    for (let attempt = 0; attempt < 100; attempt++) {
      const code = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
      const snapshot = await get(ref(db, `rooms/${code}`));
      if (snapshot.exists() && serverNow() - (snapshot.val().createdAt || 0) < ROOM_TTL_MS) continue;

      await set(ref(db, `rooms/${code}`), {
        id: code,
        hostId: playerId,
        status: 'LOBBY',
        isPrivate: false,
        currentQuestionIndex: 0,
        questionEndsAt: 0,
        createdAt: serverNow(),
        questions,
        players: { [playerId]: newPlayer(playerId) },
      });
      setSession({ roomId: code, playerId });
      return;
    }
    setError('Aucun numéro de room libre. Réessayez.');
  });

  const joinRoom = (input: string) => run(async () => {
    const code = input.padStart(3, '0');
    const data = (await get(ref(db, `rooms/${code}`))).val();
    if (!data?.status) return setError("Cette room n'existe pas ou a expiré.");
    if (data.status === 'FINISHED') return setError('Cette partie est déjà terminée.');

    // Même pseudo qu'un joueur parti : on reprend sa place et son score
    const existing = (Object.values(data.players ?? {}) as Player[])
      .find((p) => p.name && normalizePseudo(p.name) === normalizePseudo(pseudo));
    if (existing) {
      const wasMe = loadLastSession()?.playerId === existing.id;
      if (isActive(existing) && !wasMe) return setError('Ce pseudo est déjà utilisé dans cette room.');
      await update(ref(db, `rooms/${code}/players/${existing.id}`), { hasLeft: false, connected: true });
      setSession({ roomId: code, playerId: existing.id });
      return;
    }
    const playerId = newPlayerId();
    await set(ref(db, `rooms/${code}/players/${playerId}`), newPlayer(playerId));
    setSession({ roomId: code, playerId });
  });

  const leaveRoom = () => {
    const code = roomId;
    const leaving = myPlayerId;
    setRoom(null);
    setSession(null);
    setError('');
    runTransaction(ref(db, `rooms/${code}`), (data) => {
      if (!data?.players?.[leaving]) return data;
      // Avant le lancement on retire le joueur ; ensuite il reste visible (grisé) et peut revenir
      if (data.status === 'LOBBY') delete data.players[leaving];
      else data.players[leaving].hasLeft = true;
      const remaining = (Object.values(data.players ?? {}) as Player[]).filter((p) => p.name && !p.hasLeft);
      if (remaining.length === 0 && (data.status === 'LOBBY' || data.status === 'FINISHED')) return null;
      if (data.hostId === leaving && remaining.length > 0) data.hostId = (remaining.find(isActive) ?? remaining[0]).id;
      return data;
    }).catch((e) => console.error('Erreur au départ de la room :', e));
  };

  const confirmLeave = () => {
    if (window.confirm('Quitter la partie ? Vous pourrez la rejoindre tant qu’elle n’est pas terminée.')) leaveRoom();
  };

  const goToQuestion = (index: number) => run(async () => {
    if (!room) return;
    if (index >= room.questions.length) {
      await update(ref(db, `rooms/${roomId}`), { status: 'FINISHED' });
      return;
    }
    // Mise à jour champ par champ pour ne pas écraser un joueur qui vient d'arriver
    const changes: Record<string, unknown> = {
      status: 'PLAYING',
      currentQuestionIndex: index,
      questionStartsAt: serverNow() + 3000,
      questionEndsAt: serverNow() + 3000 + durationOf(room.questions[index]),
      answerOrder: null,
      correctAnswerOrder: null,
    };
    Object.keys(room.players).forEach((id) => {
      changes[`players/${id}/hasAnswered`] = false;
      changes[`players/${id}/earnedPoints`] = 0;
    });
    await update(ref(db, `rooms/${roomId}`), changes);
  });

  const swap = (from: number, to: number) => {
    setUserOrder((order) => {
      if (to < 0 || to >= order.length || from === to) return order;
      const next = [...order];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  // Glisser-déposer au doigt comme à la souris (le drag HTML5 est peu fiable sur téléphone)
  const onDragMove = (e: React.PointerEvent) => {
    if (!draggedId) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-order-id]')?.getAttribute('data-order-id');
    if (!over || over === draggedId) return;
    swap(userOrder.findIndex((p) => p.id === draggedId), userOrder.findIndex((p) => p.id === over));
  };

  if (!room) {
    return (
      <GameMenu
        pseudo={pseudo}
        busy={busy}
        error={error}
        onPseudo={setPseudo}
        onCreate={createRoom}
        onJoin={joinRoom}
        onClearError={() => setError('')}
      />
    );
  }

  if (room.status === 'LOBBY') {
    return (
      <div className="games-container">
        <div className="game-card">
          <h2>Room n° <span className="room-code">{room.id}</span></h2>
          <div className="players-list">
            <h4>Joueurs ({Object.keys(room.players || {}).length}) :</h4>
            <ul>{Object.values(room.players || {}).map((p) => <li key={p.id} className={isActive(p) ? '' : 'away'}>👤 {p.name} {p.id === room.hostId && '(Hôte)'}{!isActive(p) && ' 💤'}</li>)}</ul>
          </div>
          {isHost ? (
            <label className="private-toggle">
              <input type="checkbox" checked={!!room.isPrivate} onChange={(e) => update(ref(db, `rooms/${roomId}`), { isPrivate: e.target.checked })} />
              <span>🔒 Room privée<small>Absente de la liste, accessible seulement avec le code</small></span>
            </label>
          ) : (
            room.isPrivate && <p>🔒 Room privée</p>
          )}
          {isHost ? <button className="primary-btn" onClick={() => goToQuestion(0)} disabled={busy}>Lancer 🚀</button> : <p>En attente de l'hôte...</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="link-btn" onClick={leaveRoom}>Quitter la room</button>
        </div>
      </div>
    );
  }

  if (room.status === 'PLAYING' || room.status === 'LEADERBOARD') {
    const currentQ = room.questions[room.currentQuestionIndex];
    const myPlayer = room.players[myPlayerId];
    const playersList = Object.values(room.players || {});
    const activePlayers = playersList.filter(isActive);
    const answeredCount = activePlayers.filter(p => p.hasAnswered).length;

    const isAnswered = !!myPlayer?.hasAnswered || room.status === 'LEADERBOARD';
    const options = currentQ.options ?? [];
    const isPhotoOnlyQuestion =
      (currentQ.type === 'MATCH_PHOTO' ||
        currentQ.type === 'FIND_PARENT' ||
        currentQ.type === 'INTRUDER') &&
      options.length > 0 &&
      options.every((o) => !!o.photoUrl);
    const showResults = room.status === 'LEADERBOARD';
    const selectedOption = myPlayer?.hasAnswered ? myPlayer.choice ?? null : null;
    const isCorrect = !!myPlayer?.hasAnswered && !!myPlayer.lastCorrect;
    const timedOut = !myPlayer?.hasAnswered || !!myPlayer.timedOut;
    const timeLeft = Math.min(durationOf(currentQ) / 1000, Math.max(0, Math.ceil((room.questionEndsAt - now) / 1000)));
    const isCountdown = room.status === 'PLAYING' && !!room.questionStartsAt && now < room.questionStartsAt;
    const countdownValue = isCountdown ? Math.max(1, Math.ceil((room.questionStartsAt! - now) / 1000)) : 0;

    let explanation = `La bonne réponse était : ${currentQ.correctAnswerLabel}`;
    if (currentQ.type === 'BIRTH_MONTH') {
      const chosenLabel = currentQ.selectOptions?.find((opt) => opt.value === selectedMonth)?.label;
      if (isCorrect) {
        explanation = `Exact ! Le mois de naissance est bien ${currentQ.correctAnswerLabel}. ${currentQ.targetName} est né(e) le ${currentQ.targetBirthDate}.`;
      } else if (chosenLabel) {
        explanation = `Vous avez choisi ${chosenLabel}. Mais ${currentQ.targetName} est né(e) le ${currentQ.targetBirthDate}.`;
      }
    } else if (selectedOption !== null && options[selectedOption]) {
      explanation = isCorrect
        ? options[selectedOption].explanation
        : `${options[selectedOption].explanation} La bonne réponse était : ${currentQ.correctAnswerLabel}.`;
    } else if (isCorrect) {
      explanation = `C'était bien : ${currentQ.correctAnswerLabel}`;
    }

    const monthSelectClass = showResults
      ? (isCorrect ? 'correct' : 'wrong')
      : '';

    return (
      <div className="games-container" ref={containerRef}>
        <div className="game-card">
          <div className="game-header">
            <span>Question {room.currentQuestionIndex + 1} / {room.questions.length} · Room {room.id}</span>
            {room.status === 'PLAYING' && !isCountdown && (
              <div className="header-right">
                <span className="answered-badge">{answeredCount}/{activePlayers.length} ont répondu</span>
                <span className={`timer-badge ${timeLeft <= 5 ? 'warning' : ''}`}>⏱️ {timeLeft}s</span>
              </div>
            )}
          </div>

          {room.status === 'PLAYING' && (
            <div className="chips players-strip">
              {playersList.map(p => (
                <span key={p.id} className={`chip ${isActive(p) ? '' : 'away'}`}>
                  {p.hasAnswered && '✓ '}{p.name}{p.hasLeft ? ' (parti)' : p.connected === false ? ' (déconnecté)' : ''}
                </span>
              ))}
            </div>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          {isCountdown ? (
            <div className="question-countdown" role="status" aria-live="assertive">
              <span>Préparez-vous…</span>
              <strong>{countdownValue}</strong>
            </div>
          ) : (
            <>
            <h3 className="prompt">{currentQ.prompt}</h3>
  
            {currentQ.photoUrl && (
              <div className="question-photo-wrap">
                <img src={currentQ.photoUrl} alt="Question" onError={onPhotoError} />
              </div>
            )}
            {currentQ.couplePhotos && (
              <div className="couple-photos">
                <div className="photo-frame"><img src={currentQ.couplePhotos[0]} alt="C1" onError={onPhotoError} /></div>
                <span className="couple-plus">+</span>
                <div className="photo-frame"><img src={currentQ.couplePhotos[1]} alt="C2" onError={onPhotoError} /></div>
              </div>
            )}
  
            {currentQ.type === 'BIRTH_MONTH' ? (
              <div className="select-question-container">
                <div className="month-select-wrap">
                  <select
                    className={`month-select ${monthSelectClass}`}
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    disabled={isAnswered}
                    aria-label="Mois de naissance"
                  >
                    <option value="">-- Choisissez un mois --</option>
                    {(currentQ.selectOptions ?? []).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                {!isAnswered && (
                  <button
                    className="primary-btn validate-select-btn"
                    disabled={!selectedMonth}
                    onClick={() => submitAnswer(monthAnswer(currentQ, selectedMonth, false))}
                  >
                    Valider
                  </button>
                )}
              </div>
            ) : currentQ.type === 'COUNT_CHILDREN' ? (
              <div className="slider-question-container">
                <div className="slider-wrap">
                  <span
                    className="slider-val"
                    style={{
                      color: showResults
                        ? (sliderValue === currentQ.correctCount ? '#4caf50' : '#f44336')
                        : (isAnswered ? '#8c7365' : 'inherit'),
                      fontWeight: isAnswered ? 'bold' : 'normal'
                    }}
                  >
                    {sliderValue} enfant(s)
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="15"
                    value={sliderValue}
                    onChange={(e) => { sliderTouched.current = true; setSliderValue(parseInt(e.target.value, 10)); }}
                    aria-label="Nombre d'enfants"
                    disabled={isAnswered}
                    className="children-slider"
                  />
                </div>
                {!isAnswered && (
                  <>
                    <div className="stepper">
                      <button className="order-btn" aria-label="Un enfant de moins" onClick={() => { sliderTouched.current = true; setSliderValue(v => Math.max(0, v - 1)); }}>−</button>
                      <button className="order-btn" aria-label="Un enfant de plus" onClick={() => { sliderTouched.current = true; setSliderValue(v => Math.min(15, v + 1)); }}>+</button>
                    </div>
                    <button className="primary-btn validate-slider-btn" onClick={() => submitAnswer(sliderAnswer(currentQ, sliderValue, false))}>Valider</button>
                  </>
                )}
              </div>
            ) : currentQ.type === 'ORDER_BY_AGE' ? (
              <div className="order-list-container">
                <div className="order-list" onPointerMove={onDragMove} onPointerUp={() => setDraggedId(null)} onPointerCancel={() => setDraggedId(null)} onPointerLeave={() => setDraggedId(null)}>
                  {userOrder.map((person, index) => {
                    let itemClass = '';
                    if (showResults) {
                      itemClass = currentQ.correctOrderIds?.[index] === person.id ? 'order-correct' : 'order-wrong';
                    } else if (isAnswered) {
                      itemClass = 'selected';
                    }
  
                    return (
                      <div key={person.id} data-order-id={person.id} className={`order-item ${itemClass} ${draggedId === person.id ? 'dragging' : ''}`}>
                        <div
                          className={`order-item-content ${isAnswered ? '' : 'draggable'}`}
                          onPointerDown={(e) => { if (!isAnswered) { e.currentTarget.releasePointerCapture(e.pointerId); setDraggedId(person.id); } }}
                        >
                          {!isAnswered && <span className="drag-handle" aria-hidden="true">⠿</span>}
                          <span className="order-item-index">{index + 1}.</span>
                          <span className="order-item-name">{getFormattedName(person)}</span>
                        </div>
                        {!isAnswered && (
                          <div className="order-controls">
                            <button className="order-btn" aria-label="Monter" onClick={() => swap(index, index - 1)} disabled={index === 0}>↑</button>
                            <button className="order-btn" aria-label="Descendre" onClick={() => swap(index, index + 1)} disabled={index === userOrder.length - 1}>↓</button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {!isAnswered && <button className="primary-btn validate-order-btn" onClick={() => submitAnswer(orderAnswer(currentQ, userOrder, false))}>Valider mon ordre</button>}
              </div>
            ) : (
              <div className={`options-grid ${isPhotoOnlyQuestion ? 'photo-grid' : 'text-grid'}`}>
                {options.map((opt, idx) => {
                  let btnClass = 'option-btn';
                  if (isPhotoOnlyQuestion) btnClass += ' photo-only-btn';
  
                  if (showResults) {
                    if (opt.isCorrect) btnClass += ' correct';
                    else if (selectedOption === idx) btnClass += ' wrong';
                    else btnClass += ' dimmed';
                  } else if (isAnswered) {
                    if (selectedOption === idx) btnClass += ' selected';
                    else btnClass += ' dimmed';
                  }
  
                  return (
                    <button
                      key={`${room.currentQuestionIndex}-${idx}`}
                      className={btnClass}
                      onClick={() => submitAnswer({ isCorrect: opt.isCorrect, points: 0, timedOut: false, choice: idx })}
                      disabled={isAnswered}
                    >
                      {opt.photoUrl && (
                        <div className="option-img-wrapper">
                          <img src={opt.photoUrl} alt={showResults ? opt.label : 'Choix'} onError={onPhotoError} />
                        </div>
                      )}
                      {(!isPhotoOnlyQuestion || showResults) && (
                        <span className="option-label">{opt.label}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
  
  
            </>
          )}

          {room.status === 'PLAYING' && myPlayer?.hasAnswered && (
            <div className="waiting-banner">✅ Réponse enregistrée ! En attente des autres joueurs...</div>
          )}

          {room.status === 'LEADERBOARD' && (
            <>
              <div className={`feedback-banner ${isCorrect ? 'correct-banner' : 'wrong-banner'}`}>
                <div className="feedback-header">
                  <span className="feedback-icon">{isCorrect ? '🎉' : timedOut ? '⏱️' : '❌'}</span>
                  <h4>{isCorrect ? 'Bonne réponse !' : timedOut ? 'Temps écoulé !' : 'Mauvaise réponse !'}</h4>
                </div>

                <p className="feedback-explanation">{explanation}</p>

                {currentQ.type === 'COUNT_CHILDREN' && (
                  <div className="children-details-container">
                    {currentQ.childrenList && currentQ.childrenList.length > 0 && (
                      <div className="children-cards-grid">
                        {currentQ.childrenList.map((child) => (
                          <div key={child.id} className="child-detail-card">
                            <img src={getPhotoUrl(child.id)} alt="Enfant" onError={onPhotoError} />
                            <span>{getFormattedName(child)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="multiplayer-leaderboard-section">
                <h2>🏆 Classement Actuel</h2>
                <div className="leaderboard-list">
                  {playersList.sort((a, b) => b.score - a.score).map((p, rank) => {
                    const earned = p.earnedPoints || 0;
                    const prevScore = (p.score || 0) - earned;
                    return (
                      <div key={p.id} className={`leaderboard-item ${p.id === myPlayerId ? 'highlight' : ''} ${isActive(p) ? '' : 'away'}`}>
                        <span className="player-name">#{rank + 1} {p.name}{p.hasLeft && ' (parti)'}</span>
                        <span className="player-points">
                          {prevScore} <span style={{ color: '#4caf50', fontWeight: 'bold' }}>+{earned}</span> pt(s)
                        </span>
                      </div>
                    );
                  })}
                </div>
                {isHost && (
                  <button className="primary-btn mt-3" onClick={() => goToQuestion(room.currentQuestionIndex + 1)} disabled={busy}>
                    {room.currentQuestionIndex + 1 === room.questions.length ? 'Voir les résultats finaux' : 'Question suivante ➔'}
                  </button>
                )}
                {!isHost && <p className="waiting-host-text">En attente de l'hôte...</p>}
              </div>
            </>
          )}
          <button className="link-btn" onClick={confirmLeave}>Quitter la partie</button>
        </div>
      </div>
    );
  }

  if (room.status === 'FINISHED') {
    const sorted = Object.values(room.players || {}).sort((a, b) => b.score - a.score);
    const winners = sorted.filter(p => p.score === sorted[0]?.score).map(p => p.name);

    return (
      <div className="games-container">
        <div className="game-card result-card">
          <div className="result-icon">👑</div>
          <h2>{winners.length > 1 ? `Égalité : ${winners.join(' et ')} !` : `Victoire de ${winners[0]} !`}</h2>
          <div className="leaderboard-list">
            {sorted.map((p) => (
              <div key={p.id} className={`leaderboard-item ${p.id === myPlayerId ? 'highlight' : ''} ${isActive(p) ? '' : 'away'}`}>
                <span className="player-name">#{sorted.findIndex(o => o.score === p.score) + 1} {p.name}</span>
                <span className="player-points">{p.score} pts</span>
              </div>
            ))}
          </div>
          <button className="primary-btn" onClick={leaveRoom}>
            Quitter la room
          </button>
        </div>
      </div>
    );
  }

  return null;
}
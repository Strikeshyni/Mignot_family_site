import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { Person } from '../types/types';
import { getFormattedName, getPhotoUrl, FALLBACK_SILHOUETTE } from '../utils/helper';
import { generateQuestions } from '../utils/questions';
import type { Question } from '../utils/questions';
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
}

interface RoomState {
  id: string;
  hostId: string;
  status: 'LOBBY' | 'PLAYING' | 'LEADERBOARD' | 'FINISHED';
  currentQuestionIndex: number;
  questionEndsAt: number;
  createdAt?: number;
  questions: Question[];
  players: Record<string, Player>;
  answerOrder?: string[];
  correctAnswerOrder?: string[];
}

type Answer = Pick<Player, 'choice' | 'value' | 'order'> & { isCorrect: boolean; points: number; timedOut: boolean };

const TIMEOUT_GRACE_MS = 1500; // laisse aux téléphones le temps d'envoyer leur réponse
const HOST_TAKEOVER_MS = 8000;

const durationOf = (q: Question) => (q.type === 'ORDER_BY_AGE' ? 30000 : 20000);

// Le stockage peut être bloqué (navigation privée) : on ignore alors silencieusement
const load = (key: string) => { try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; } };
const save = (key: string, value: string) => { try { sessionStorage.setItem(key, value); } catch { /* ignore */ } };

const onPhotoError = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.src = FALLBACK_SILHOUETTE; };

const orderAnswer = (q: Question, order: Person[], timedOut: boolean): Answer => {
  const good = order.filter((p, i) => p.id === q.correctOrderIds![i]).length;
  return { isCorrect: good === q.correctOrderIds!.length, points: good, timedOut, order: order.map((p) => p.id) };
};

const sliderAnswer = (q: Question, value: number, timedOut: boolean): Answer => {
  const isCorrect = value === q.correctCount;
  return { isCorrect, points: isCorrect ? 1 : 0, timedOut, value };
};

export default function GamesPage({ persons }: Props) {
  const [roomId, setRoomId] = useState(() => load('quiz_room'));
  const [inputRoomId, setInputRoomId] = useState('');
  const [playerName, setPlayerName] = useState(() => load('quiz_name'));
  const [myPlayerId] = useState(() => {
    const id = load('quiz_player') || 'player_' + Math.random().toString(36).substring(2, 9);
    save('quiz_player', id);
    return id;
  });

  const [room, setRoom] = useState<RoomState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const serverOffset = useRef(0);

  const [sliderValue, setSliderValue] = useState(0);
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

  useEffect(() => { save('quiz_room', roomId); }, [roomId]);
  useEffect(() => { save('quiz_name', playerName); }, [playerName]);

  // Heure du serveur : les horloges des téléphones ne sont pas toutes réglées pareil
  useEffect(() => onValue(ref(db, '.info/serverTimeOffset'), (s) => { serverOffset.current = s.val() || 0; }), []);
  const serverNow = useCallback(() => Date.now() + serverOffset.current, []);

  useEffect(() => {
    if (!roomId) return;
    return onValue(ref(db, `rooms/${roomId}`), (snapshot) => {
      const data = snapshot.val();
      if (data?.status && data.players?.[myPlayerId]) setRoom(data);
      else { setRoom(null); setRoomId(''); }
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
    return () => { unsubscribe(); onDisconnect(meRef).cancel(); };
  }, [inRoom, roomId, myPlayerId]);

  // Si l'hôte disparaît, un autre joueur prend le relais
  const host = room?.players[room.hostId];
  const hostGone = !!room && (!host || host.connected === false);
  const successor = room
    ? Object.values(room.players).filter((p) => p.connected !== false && !p.hasLeft && p.id !== room.hostId).map((p) => p.id).sort()[0]
    : undefined;

  useEffect(() => {
    if (!hostGone || successor !== myPlayerId) return;
    const timer = setTimeout(() => { update(ref(db, `rooms/${roomId}`), { hostId: myPlayerId }); }, HOST_TAKEOVER_MS);
    return () => clearTimeout(timer);
  }, [hostGone, successor, myPlayerId, roomId]);

  const status = room?.status;
  const qIndex = room?.currentQuestionIndex;
  const isHost = room?.hostId === myPlayerId;

  // Nouvelle question : on remet les réponses à zéro (ou on les retrouve après un rechargement)
  const questionKey = inRoom && (status === 'PLAYING' || status === 'LEADERBOARD') ? `${roomId}-${qIndex}` : '';
  useEffect(() => {
    if (!questionKey) return;
    const current = roomRefState.current!;
    const q = current.questions[current.currentQuestionIndex];
    const me = current.players[myPlayerId];
    sliderTouched.current = false;
    setSliderValue(me?.hasAnswered ? me.value ?? 0 : 0);
    const items = q.itemsToOrder ?? [];
    setUserOrder(me?.hasAnswered && me.order
      ? me.order.map((id) => items.find((p) => p.id === id)!).filter(Boolean)
      : items);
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
        const me = data.players?.[myPlayerId];
        if (!me || me.hasAnswered || data.currentQuestionIndex !== index) return data;

        const totalPlayers = Object.keys(data.players).length;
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

        Object.assign(me, {
          score: (me.score || 0) + points,
          earnedPoints: points,
          hasAnswered: true,
          lastCorrect: answer.isCorrect,
          timedOut: answer.timedOut,
          choice: answer.choice ?? null,
          value: answer.value ?? null,
          order: answer.order ?? null,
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

      const late = serverNow() - current.questionEndsAt;
      const me = current.players[myPlayerId];

      if (late >= 0 && me && !me.hasAnswered) {
        const q = current.questions[current.currentQuestionIndex];
        if (q.type === 'ORDER_BY_AGE') submitAnswer(orderAnswer(q, userOrderRef.current, true));
        else if (q.type === 'COUNT_CHILDREN' && sliderTouched.current) submitAnswer(sliderAnswer(q, sliderValueRef.current, true));
        else submitAnswer({ isCorrect: false, points: 0, timedOut: true });
      }

      const active = Object.values(current.players).filter((p) => p.connected !== false);
      const allAnswered = active.length > 0 && active.every((p) => p.hasAnswered);
      if (current.hostId === myPlayerId && (allAnswered || late >= TIMEOUT_GRACE_MS)) {
        update(ref(db, `rooms/${current.id}`), { status: 'LEADERBOARD' });
      }
    }, 200);

    return () => clearInterval(interval);
  }, [myPlayerId, submitAnswer, serverNow]);

  const newPlayer = (): Player => ({
    id: myPlayerId, name: playerName.trim(), score: 0, hasAnswered: false, hasLeft: false, connected: true, earnedPoints: 0,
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
    if (!playerName.trim()) return setError('Entrez un pseudo.');
    const questions = generateQuestions(persons);
    if (questions.length === 0) return setError('Pas assez de données dans le fichier pour créer des questions.');

    for (let attempt = 0; attempt < 100; attempt++) {
      const code = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
      const snapshot = await get(ref(db, `rooms/${code}`));
      if (snapshot.exists() && serverNow() - (snapshot.val().createdAt || 0) < 3600000) continue;

      await set(ref(db, `rooms/${code}`), {
        id: code,
        hostId: myPlayerId,
        status: 'LOBBY',
        currentQuestionIndex: 0,
        questionEndsAt: 0,
        createdAt: serverNow(),
        questions,
        players: { [myPlayerId]: newPlayer() },
      });
      setRoomId(code);
      return;
    }
    setError('Aucun numéro de room libre. Réessayez.');
  });

  const joinRoom = () => run(async () => {
    if (!playerName.trim() || !inputRoomId) return setError('Entrez un pseudo et le code de la room.');
    const code = inputRoomId.padStart(3, '0');
    const snapshot = await get(ref(db, `rooms/${code}`));
    const data = snapshot.val();
    if (!data?.status) return setError("Cette room n'existe pas ou a expiré.");
    if (data.status === 'FINISHED') return setError('Cette partie est déjà terminée.');
    if (!data.players?.[myPlayerId]) await set(ref(db, `rooms/${code}/players/${myPlayerId}`), newPlayer());
    setRoomId(code);
  });

  const leaveRoom = () => {
    const code = roomId;
    setRoom(null);
    setRoomId('');
    setError('');
    runTransaction(ref(db, `rooms/${code}`), (data) => {
      if (!data?.players?.[myPlayerId]) return data;
      // En fin de partie on garde le joueur pour que les autres voient le classement
      if (data.status === 'FINISHED') data.players[myPlayerId].hasLeft = true;
      else delete data.players[myPlayerId];
      const remaining = (Object.values(data.players) as Player[]).filter((p) => !p.hasLeft);
      if (remaining.length === 0) return null;
      if (data.hostId === myPlayerId) data.hostId = remaining[0].id;
      return data;
    }).catch((e) => console.error('Erreur au départ de la room :', e));
  };

  const confirmLeave = () => { if (window.confirm('Quitter la partie ?')) leaveRoom(); };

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
      questionEndsAt: serverNow() + durationOf(room.questions[index]),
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
      <div className="games-container">
        <div className="game-card welcome-card">
          <h2>🎮 Quizz Multijoueur</h2>
          <div className="multiplayer-form">
            <input type="text" placeholder="Votre pseudo" aria-label="Votre pseudo" maxLength={20} autoComplete="nickname" value={playerName} onChange={(e) => setPlayerName(e.target.value)} className="text-input"/>
            <button className="primary-btn" onClick={createRoom} disabled={busy}>Créer une Room</button>
            <form className="join-group" onSubmit={(e) => { e.preventDefault(); joinRoom(); }}>
              <input type="text" inputMode="numeric" maxLength={3} placeholder="Code (ex: 042)" aria-label="Code de la room" value={inputRoomId} onChange={(e) => setInputRoomId(e.target.value.replace(/\D/g, ''))} className="text-input"/>
              <button type="submit" className="secondary-btn" disabled={busy}>Rejoindre</button>
            </form>
            {error && <p className="form-error" role="alert">{error}</p>}
          </div>
        </div>
      </div>
    );
  }

  if (room.status === 'LOBBY') {
    return (
      <div className="games-container">
        <div className="game-card">
          <h2>Room n° <span className="room-code">{room.id}</span></h2>
          <div className="players-list">
            <h4>Joueurs ({Object.keys(room.players || {}).length}) :</h4>
            <ul>{Object.values(room.players || {}).map((p) => <li key={p.id}>👤 {p.name} {p.id === room.hostId && '(Hôte)'}{p.connected === false && ' 💤'}</li>)}</ul>
          </div>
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
    const answeredCount = playersList.filter(p => p.hasAnswered).length;

    const isAnswered = !!myPlayer?.hasAnswered || room.status === 'LEADERBOARD';
    const options = currentQ.options ?? [];
    const isPhotoOnlyQuestion = (currentQ.type === 'MATCH_PHOTO' || currentQ.type === 'FIND_PARENT') && options.every(o => o.photoUrl);
    const showResults = room.status === 'LEADERBOARD';
    const selectedOption = myPlayer?.hasAnswered ? myPlayer.choice ?? null : null;
    const isCorrect = !!myPlayer?.hasAnswered && !!myPlayer.lastCorrect;
    const timedOut = !myPlayer?.hasAnswered || !!myPlayer.timedOut;
    const timeLeft = Math.min(durationOf(currentQ) / 1000, Math.max(0, Math.ceil((room.questionEndsAt - now) / 1000)));

    let explanation = `La bonne réponse était : ${currentQ.correctAnswerLabel}`;
    if (selectedOption !== null && options[selectedOption]) {
      explanation = isCorrect ? options[selectedOption].explanation : `${options[selectedOption].explanation} La bonne réponse était : ${currentQ.correctAnswerLabel}.`;
    } else if (isCorrect) {
      explanation = `C'était bien : ${currentQ.correctAnswerLabel}`;
    }

    return (
      <div className="games-container" ref={containerRef}>
        <div className="game-card">
          <div className="game-header">
            <span>Question {room.currentQuestionIndex + 1} / {room.questions.length} · Room {room.id}</span>
            {room.status === 'PLAYING' && (
              <div className="header-right">
                <span className="answered-badge">{answeredCount}/{playersList.length} ont répondu</span>
                <span className={`timer-badge ${timeLeft <= 5 ? 'warning' : ''}`}>⏱️ {timeLeft}s</span>
              </div>
            )}
          </div>

          {error && <p className="form-error" role="alert">{error}</p>}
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

          {currentQ.type === 'COUNT_CHILDREN' ? (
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
                  <button key={`${room.currentQuestionIndex}-${idx}`} className={btnClass} onClick={() => submitAnswer({ isCorrect: opt.isCorrect, points: 0, timedOut: false, choice: idx })} disabled={isAnswered}>
                    {opt.photoUrl && <div className="option-img-wrapper"><img src={opt.photoUrl} alt="Option" onError={onPhotoError} /></div>}
                    {(!isPhotoOnlyQuestion || showResults) && <span className="option-label">{opt.label}</span>}
                  </button>
                );
              })}
            </div>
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
                      <div key={p.id} className={`leaderboard-item ${p.id === myPlayerId ? 'highlight' : ''}`}>
                        <span className="player-name">#{rank + 1} {p.name}</span>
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
              <div key={p.id} className={`leaderboard-item ${p.id === myPlayerId ? 'highlight' : ''}`}>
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
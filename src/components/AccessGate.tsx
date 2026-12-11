import React, { useCallback, useEffect, useState } from 'react';
import {
  hasValidStoredAccess,
  hashAccessCode,
  isValidFourDigitCode,
  saveStoredAccessHash,
  verifyAccessCode,
} from '../utils/accessCode';

interface Props {
  children: React.ReactNode;
}

export default function AccessGate({ children }: Props) {
  const [checking, setChecking] = useState(true);
  const [unlocked, setUnlocked] = useState(false);
  const [code, setCode] = useState('');
  const [rememberLocal, setRememberLocal] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    hasValidStoredAccess()
      .then((ok) => {
        if (active) {
          setUnlocked(ok);
          setChecking(false);
        }
      })
      .catch(() => {
        if (active) {
          setChecking(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const attemptValidation = useCallback(async (candidateCode: string) => {
    if (submitting) return;

    if (!isValidFourDigitCode(candidateCode)) {
      setError('Veuillez saisir un code à 4 chiffres.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const valid = await verifyAccessCode(candidateCode);
      if (!valid) {
        setCode('');
        setError('Code incorrect.');
        setSubmitting(false);
        return;
      }

      if (rememberLocal) {
        const hash = await hashAccessCode(candidateCode);
        saveStoredAccessHash(hash);
      }

      setCode('');
      setUnlocked(true);
    } catch {
      setCode('');
      setError('Impossible de vérifier le code.');
    } finally {
      setSubmitting(false);
    }
  }, [rememberLocal, submitting]);

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 4);
    setCode(digitsOnly);
    if (error) setError('');

    if (digitsOnly.length === 4) {
      void attemptValidation(digitsOnly);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await attemptValidation(code);
  };

  if (checking) {
    return null;
  }

  if (unlocked) {
    return <>{children}</>;
  }

  return (
    <div className="games-container">
      <div className="game-card welcome-card">
        <div className="welcome-icon" aria-hidden="true">🔐</div>
        <h2>Accès protégé</h2>
        <p>Entrez le code à 4 chiffres pour accéder au site. (Si vous ne l'avez pas, contactez l'administrateur ou un membre de la famille)</p>

        <form className="multiplayer-form" onSubmit={handleSubmit}>
          <input
            type="password"
            inputMode="numeric"
            pattern="\d{4}"
            maxLength={4}
            autoComplete="one-time-code"
            placeholder="••••"
            value={code}
            onChange={handleCodeChange}
            disabled={submitting}
            className="text-input access-code-input"
            aria-label="Code à 4 chiffres"
            autoFocus
          />

          <label className="private-toggle">
            <input
              type="checkbox"
              checked={rememberLocal}
              onChange={(e) => setRememberLocal(e.target.checked)}
              disabled={submitting}
            />
            <span>
              Enregistrer pour les prochaines visites
            </span>
          </label>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="primary-btn" disabled={submitting || code.length !== 4}>
            {submitting ? 'Vérification...' : 'Valider le code'}
          </button>
        </form>
      </div>
    </div>
  );
}
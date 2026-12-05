import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Coin, ToyButton } from '../ui';
import { COIN_FLIP_MS, COIN_TEXTS, coinDurationMs, coinFlips, coinReason } from './steps';
import type { ImproCoin } from './types';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const value = (bits: readonly number[]) => bits.reduce((n, b) => n * 2 + b, 0);

/**
 * Rejoue, lancer après lancer, le verdict DÉJÀ enregistré par le serveur: ce composant ne tire jamais rien. `elapsedMs` (temps écoulé
 * depuis le lancer côté serveur) évite de rejouer ce qu'une reconnexion a manqué; sans animation (mouvement réduit), tout s'affiche d'un coup.
 */
export function CoinVerdict({ coin, winner, elapsedMs = 0, onDone, small = false }: { coin: ImproCoin; winner: string; elapsedMs?: number; onDone?: () => void; small?: boolean }) {
  const flips = coinFlips(coin);
  const total = flips.length;
  const [done, setDone] = useState(() => (reducedMotion() ? total : Math.min(total, Math.max(0, Math.floor(elapsedMs / COIN_FLIP_MS)))));
  const [flipping, setFlipping] = useState(false);
  const callback = useRef(onDone);
  callback.current = onDone;

  useEffect(() => {
    if (done >= total) {
      setFlipping(false);
      callback.current?.();
      return;
    }
    setFlipping(true);
    const t = window.setTimeout(() => setDone((d) => d + 1), COIN_FLIP_MS);
    return () => window.clearTimeout(t);
  }, [done, total]);

  const finished = done >= total;
  const current = Math.min(done, total - 1);
  const k = coin.finalists.length;
  return (
    <div className={`imp-coin ${small ? 'imp-coin--small' : ''}`} data-done={finished ? 'oui' : 'non'} data-flips={total}>
      <Coin key={current} side={flips[current] ? 'face' : 'pile'} flipping={flipping && !finished} small={small} />
      <p className="imp-coin__line" role="status">{finished ? `${COIN_TEXTS.spoke} Proposition ${winner}.` : COIN_TEXTS.heads}</p>
      <ol className="imp-coin__rounds" aria-label="Les lancers">
        {coin.rounds.map((bits, ri) => {
          const shown = Math.max(0, Math.min(bits.length, done - ri * bits.length));
          if (!shown) return null;
          const complete = shown === bits.length;
          const n = value(bits);
          return (
            <li key={ri}>
              {bits.slice(0, shown).map((b, i) => <span key={i} className={`imp-coin__chip ${b ? 'is-face' : 'is-pile'}`}>{b ? 'Face' : 'Pile'}</span>)}
              {complete && k > 2 && <span className="imp-coin__out">{n >= k ? ` = ${n}: hors plage, on recommence` : ` = ${n + 1}: proposition ${coin.finalists[n]}`}</span>}
              {complete && k === 2 && <span className="imp-coin__out"> : proposition {coin.finalists[n]}</span>}
            </li>
          );
        })}
      </ol>
      {finished && <p className="hint">{coinReason(coin)}</p>}
    </div>
  );
}

/**
 * Montre le verdict à pile ou face d'abord, puis seulement `children` (la case survivante): synchronisé sur le début serveur de
 * l'étape pour que la régie, l'écran de diffusion et les joueurs voient le même moment. Sans pièce, `children` s'affiche aussitôt.
 */
export function CoinGate({ coin, winner, phaseAt, offset, keep = true, children }: { coin: ImproCoin | null; winner: string; phaseAt: string | null; offset: number; /** Garder le récapitulatif des lancers une fois terminé (écran de diffusion: non). */ keep?: boolean; children: ReactNode }) {
  const elapsed = phaseAt ? Date.now() + offset - Date.parse(phaseAt) : 0;
  const [finished, setFinished] = useState(() => !coin || elapsed >= coinDurationMs(coin) + 300);
  return (
    <>
      {coin && (keep || !finished) && <CoinVerdict coin={coin} winner={winner} elapsedMs={Math.max(0, elapsed)} onDone={() => setFinished(true)} />}
      {finished && children}
    </>
  );
}

/** Multi asynchrone: le verdict est déjà tombé pendant l'absence; un bouton permet de revoir le lancer enregistré. */
export function CoinReplay({ coin, winner }: { coin: ImproCoin; winner: string }) {
  const [playing, setPlaying] = useState(false);
  if (playing) return <CoinVerdict coin={coin} winner={winner} small />;
  return (
    <div className="imp-coin-replay">
      <ToyButton variant="soft" size="s" icon="rotate" onClick={() => setPlaying(true)}>Revoir le lancer</ToyButton>
      <span className="hint">{coinReason(coin)}</span>
    </div>
  );
}

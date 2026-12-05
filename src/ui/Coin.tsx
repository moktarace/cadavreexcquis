/** Pièce virtuelle commune à Cases Impro (Solo, Multi asynchrone, Live): elle ne tire rien, elle montre un côté déjà décidé. */
export type CoinSide = 'pile' | 'face';

export const coinLabel = (s: CoinSide) => (s === 'pile' ? 'Pile' : 'Face');

export function Coin({ side, flipping = false, small = false }: { side: CoinSide; flipping?: boolean; small?: boolean }) {
  return (
    <div className={`toy-coin ${small ? 'toy-coin--small' : ''} ${flipping ? 'is-flipping' : ''}`} data-side={side} role="img" aria-label={flipping ? 'La pièce tourne' : `La pièce montre ${coinLabel(side)}`}>
      <div className="toy-coin__disc">
        <span className="toy-coin__face">PILE</span>
        <span className="toy-coin__face toy-coin__face--face">FACE</span>
      </div>
    </div>
  );
}

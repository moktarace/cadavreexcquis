/** Pièce virtuelle commune à Cases Impro (Solo, Multi asynchrone, Live): elle ne tire rien, elle montre un côté déjà décidé. */
export type CoinSide = 'pile' | 'face';

export const coinLabel = (s: CoinSide) => (s === 'pile' ? 'Pile' : 'Face');

/** `mystery`: pièce encore au repos, sans résultat (Solo avant le lancer): les deux faces montrent « ? ». */
export function Coin({ side, flipping = false, small = false, mystery = false }: { side: CoinSide; flipping?: boolean; small?: boolean; mystery?: boolean }) {
  return (
    <div className={`toy-coin ${small ? 'toy-coin--small' : ''} ${flipping ? 'is-flipping' : ''}`} data-side={side} role="img" aria-label={mystery ? 'La pièce, prête à être lancée' : flipping ? 'La pièce tourne' : `La pièce montre ${coinLabel(side)}`}>
      <div className="toy-coin__disc">
        <span className="toy-coin__face">{mystery ? '?' : 'PILE'}</span>
        <span className="toy-coin__face toy-coin__face--face">{mystery ? '?' : 'FACE'}</span>
      </div>
    </div>
  );
}

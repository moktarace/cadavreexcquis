import { useState } from 'react';
import { go } from '../../app/router';
import { ToyButton } from '../../ui';
import { matchmake } from '../api';
import { errorText } from '../forms';

/** « Rejouer » / « Dessiner encore »: une nouvelle recherche de partie, selon les règles actuelles. */
export function useAgain() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      go({ name: 'game', id: (await matchmake()).game.id });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return { busy, error, again };
}

/** Quand le serveur est injoignable, le Solo reste jouable: il ne demande rien au réseau. */
export function SoloFallback({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="imp-notice imp-notice--error as-fallback" role="alert">
      <span>{message}</span>
      <span className="row-buttons">
        {onRetry && <ToyButton variant="soft" size="s" icon="rotate" onClick={onRetry}>Réessayer</ToyButton>}
        <ToyButton variant="soft" size="s" icon="pencil" onClick={() => go({ name: 'solo', cases: 4 })}>Jouer en Solo en attendant</ToyButton>
      </span>
    </div>
  );
}

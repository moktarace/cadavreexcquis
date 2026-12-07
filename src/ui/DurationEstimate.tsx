import type { ReactNode } from 'react';
import { PixelIcon } from './PixelIcon';
import { formatRange } from './duration';
import './estimate.css';

/** Durée estimée d'une partie: une fourchette lisible, ses hypothèses en une phrase, et « Format longue durée » pour 32 et 64 cases. Jamais un chronomètre. */
export function DurationEstimate({ lowSeconds, highSeconds, note, long = false, children }: { lowSeconds: number; highSeconds: number; note: string; long?: boolean; children?: ReactNode }) {
  return (
    <div className="de" data-testid="duration-estimate" role="group" aria-label="Durée estimée">
      <PixelIcon name="clock" size={24} className="de__icon" />
      <div className="de__body">
        <p className="de__head">
          <span className="de__label">Durée estimée</span>
          <strong className="de__range" data-testid="duration-range">{formatRange(lowSeconds, highSeconds)}</strong>
          {long && <span className="de__badge">Format longue durée</span>}
        </p>
        {children}
        <p className="de__note">{note}</p>
      </div>
    </div>
  );
}

import type { ReactNode } from 'react';
import { progressPercent, pageCount, pageSlice, PAGE } from '../impro/long';
import { ToyButton } from './Toy';
import './longformat.css';

/**
 * Progression compacte des formats longs (plus de 16 cases): « Case 37/64 », une barre, les dernières cases survivantes et l'accès à la
 * planche complète. Jamais 64 miniatures d'un coup.
 */
export function LongProgress({ total, current, done, tail, onOpen, openLabel = 'La BD jusqu’ici', className = '' }: {
  total: number;
  /** Case en cours (1 à `total`). */
  current: number;
  /** Cases survivantes déjà placées. */
  done: number;
  /** Les dernières cases survivantes: `index` depuis 0 et leur miniature. */
  tail: { index: number; node: ReactNode }[];
  onOpen?: () => void;
  openLabel?: string;
  className?: string;
}) {
  const shown = Math.min(Math.max(current, 1), total);
  return (
    <div className={`lf ${className}`} data-testid="long-progress">
      <p className="lf__count"><strong>Case {shown}/{total}</strong></p>
      <div className="lf__bar" role="progressbar" aria-label="Progression de la BD" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${progressPercent(done, total)}%` }} />
      </div>
      {tail.length > 0 && (
        <ol className="lf__tail" aria-label="Dernières cases survivantes">
          {tail.map((t) => (
            <li key={t.index} className="lf__thumb">
              {t.node}
              <span className="lf__no">{t.index + 1}</span>
            </li>
          ))}
        </ol>
      )}
      {onOpen && done > 0 && <ToyButton variant="soft" size="s" icon="eye" onClick={onOpen}>{openLabel} ({done} case{done > 1 ? 's' : ''})</ToyButton>}
    </div>
  );
}

/** Navigation par groupes de 16 cases dans la planche complète. */
export function PageNav({ page, total, onPage, size = PAGE }: { page: number; total: number; onPage: (p: number) => void; size?: number }) {
  const pages = pageCount(total, size);
  if (pages <= 1) return null;
  const { label } = pageSlice(page, total, size);
  return (
    <div className="lf__nav" role="group" aria-label="Pages de la planche">
      <ToyButton variant="ghost" size="s" disabled={page <= 0} onClick={() => onPage(page - 1)} aria-label="Cases précédentes">Précédentes</ToyButton>
      <span className="lf__page" data-testid="page-label">{label} · {page + 1}/{pages}</span>
      <ToyButton variant="ghost" size="s" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} aria-label="Cases suivantes">Suivantes</ToyButton>
    </div>
  );
}

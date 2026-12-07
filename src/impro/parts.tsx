import { useMemo, useState } from 'react';
import { ToyButton, ToyDialog } from '../ui';
import { LongProgress, PageNav } from '../ui/LongProgress';
import { TAIL, isCompact, pageSlice } from './long';
import { CaseImage, useSignedImages, type ImgStatus, type SignedImages } from './images';
import { signedUrls } from './api';
import { qrMatrix } from './qr';
import { clock, secondsLeft } from './steps';
import { useClock } from './useGame';
import type { ImproCase, ImproPlayer, ImproProposal, ImproView } from './types';

/** Les adresses de lecture durent 10 min: elles sont renouvelées seules pendant que l'écran reste ouvert. */
const IMAGE_SOURCE = { sign: signedUrls, renewAfterMs: 8 * 60_000 };
export const useImproImages = (paths: readonly string[]): SignedImages => useSignedImages(paths, IMAGE_SOURCE);

/**
 * Chemins d'images à signer pour cette vue. Formats courts: tout ce que la vue contient (inchangé). Formats longs (> 16 cases): la case en cours et
 * les dernières cases survivantes seulement; la planche complète signe ses pages à la demande (`CasesPager`).
 */
export function viewImagePaths(view: Pick<ImproView, 'total_cases' | 'position' | 'proposals' | 'cases'>): string[] {
  if (!isCompact(view.total_cases)) return [...new Set([...view.proposals.map((p) => p.image_path), ...view.cases.map((c) => c.image_path)])];
  const tail = [...view.cases].sort((a, b) => a.position - b.position).slice(-2 * TAIL);
  return [...new Set([...tail.map((c) => c.image_path), ...view.proposals.filter((p) => p.position === view.position).map((p) => p.image_path)])];
}

/** Planche complète par groupes de 16 cases: seules les images de la page affichée sont demandées et montées. */
export function CasesPager({ cases, total, start }: { cases: readonly ImproCase[]; total: number; start?: number }) {
  const sorted = useMemo(() => [...cases].sort((a, b) => a.position - b.position), [cases]);
  const [page, setPage] = useState(() => Math.floor((Math.max(start ?? sorted.length, 1) - 1) / 16));
  const { from, to } = pageSlice(page, total);
  const slice = sorted.filter((c) => c.position > from && c.position <= to);
  const images = useImproImages(slice.map((c) => c.image_path));
  return (
    <div className="imp-pager" data-testid="cases-pager">
      <PageNav page={page} total={total} onPage={setPage} />
      <ol className="imp-strip" style={{ ['--cols' as string]: 4 }} aria-label="La BD jusqu’ici">
        {Array.from({ length: to - from }, (_, k) => {
          const pos = from + k + 1;
          const c = slice.find((x) => x.position === pos);
          return (
            <li key={pos} className={`imp-strip__slot ${c ? 'is-filled' : ''}`}>
              {c ? <CaseImage path={c.image_path} images={images} alt={`Case ${pos}, par ${c.author}`} className="imp-thumb" /> : <span className="imp-strip__empty" aria-hidden="true">{pos}</span>}
              <span className="imp-strip__no">{pos}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Chronomètre aligné sur l'horloge du serveur; se fige en pause. */
export function Timer({ view, offset, className = '' }: { view: Pick<ImproView, 'deadline_at' | 'paused' | 'seconds_left'>; offset: number; className?: string }) {
  const now = useClock(250);
  const left = secondsLeft(view, offset, now);
  if (left === null) return null;
  const low = !view.paused && left <= 10;
  return (
    <span className={`imp-timer ${low ? 'is-low' : ''} ${view.paused ? 'is-paused' : ''} ${className}`} role="timer" aria-label={view.paused ? 'Chronomètre en pause' : 'Temps restant'}>
      {clock(left)}
      {view.paused && <small> en pause</small>}
    </span>
  );
}

/** La BD en construction: les cases retenues, puis l'emplacement de la prochaine. */
/** `fit` (écran de diffusion): colonnes et largeur de case en unités `--u`, calculées pour tenir dans la zone. */
export function Strip(props: { cases: readonly ImproCase[]; total: number; next?: number | null; images: SignedImages; className?: string; cols?: number; fit?: { cols: number; cw: number } }) {
  return isCompact(props.total) ? <StripLong cases={props.cases} total={props.total} next={props.next} images={props.images} /> : <StripShort {...props} />;
}

/** Formats longs: « Case 37/64 », barre de progression, dernières cases survivantes et accès à la planche complète. */
function StripLong({ cases, total, next, images }: { cases: readonly ImproCase[]; total: number; next?: number | null; images: SignedImages }) {
  const [open, setOpen] = useState(false);
  const sorted = useMemo(() => [...cases].sort((a, b) => a.position - b.position), [cases]);
  const tail = sorted.slice(-TAIL).map((c) => ({ index: c.position - 1, node: <CaseImage path={c.image_path} images={images} alt={`Case ${c.position}, par ${c.author}`} className="imp-thumb" /> }));
  return (
    <>
      <LongProgress total={total} current={next ?? total} done={sorted.length} tail={tail} onOpen={() => setOpen(true)} />
      <ToyDialog open={open} title="La BD jusqu’ici" onClose={() => setOpen(false)} actions={<ToyButton variant="primary" onClick={() => setOpen(false)}>Fermer</ToyButton>}>
        {open && <CasesPager cases={sorted} total={total} />}
      </ToyDialog>
    </>
  );
}

function StripShort({ cases, total, next, images, className = '', cols, fit }: { cases: readonly ImproCase[]; total: number; next?: number | null; images: SignedImages; className?: string; cols?: number; fit?: { cols: number; cw: number } }) {
  const slots = Array.from({ length: total }, (_, i) => cases.find((c) => c.position === i + 1));
  return (
    <ol className={`imp-strip ${className}`} style={fit ? { gridTemplateColumns: `repeat(${fit.cols}, calc(var(--u) * ${fit.cw.toFixed(2)}))`, justifyContent: 'center' } : { ['--cols' as string]: cols ?? Math.min(total, 4) }} aria-label="La BD jusqu’ici">
      {slots.map((c, i) => (
        <li key={i} className={`imp-strip__slot ${c ? 'is-filled' : ''} ${next === i + 1 ? 'is-next' : ''}`}>
          {c ? <CaseImage path={c.image_path} images={images} alt={`Case ${i + 1}, par ${c.author}`} className="imp-thumb" /> : <span className="imp-strip__empty" aria-hidden="true">{i + 1}</span>}
          <span className="imp-strip__no">{i + 1}</span>
        </li>
      ))}
    </ol>
  );
}

export interface CardState {
  selected?: boolean;
  disabled?: boolean;
  /** Légende additionnelle sous le dessin (« Ton dessin », « 3 voix »…). */
  note?: string | null;
}

/** Une proposition, anonymisée par une lettre; l'auteur et les voix n'apparaissent qu'une fois révélés. */
export function ProposalCard({ p, images, state = {}, onPick, interactive = false, onStatus, big = false }: { p: ImproProposal; images: SignedImages; state?: CardState; onPick?: () => void; /** Toujours un bouton (désactivé si `onPick` manque): le type d'élément ne change pas, l'image n'est pas recréée. */ interactive?: boolean; onStatus?: (path: string, s: ImgStatus) => void; big?: boolean }) {
  const label = p.label ?? '·';
  const body = (
    <>
      <span className="imp-card__letter" aria-hidden="true">{label}</span>
      <CaseImage path={p.image_path} images={images} alt={`Proposition ${label}`} className="imp-thumb" onStatus={onStatus} />
      <span className="imp-card__cap">
        {p.author && <strong>{p.author}</strong>}
        {p.votes !== null && <span>{p.votes} voix</span>}
        {state.note && <em>{state.note}</em>}
      </span>
    </>
  );
  const cls = `imp-card ${big ? 'imp-card--big' : ''} ${state.selected ? 'is-selected' : ''} ${p.selected ? 'is-survivor' : ''} ${p.mine ? 'is-mine' : ''}`;
  return onPick || interactive ? (
    <button type="button" className={cls} aria-pressed={!!state.selected} disabled={state.disabled || !onPick} onClick={onPick} aria-label={`Proposition ${label}`}>{body}</button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function PlayerChips({ players, showDone }: { players: readonly ImproPlayer[]; showDone?: boolean }) {
  const density = players.length > 12 ? 'imp-chips--tiny' : players.length > 8 ? 'imp-chips--dense' : '';
  return (
    <ul className={`imp-chips ${density}`} aria-label="Dessinateurs">
      {players.map((p) => (
        <li key={p.seat} className={`imp-chip ${p.status === 'left' ? 'is-left' : ''} ${showDone && p.done ? 'is-done' : ''}`}>
          {showDone && <span aria-hidden="true">{p.done ? '✓' : '…'}</span>} {p.nickname}
          {p.is_me && <small> (toi)</small>}
          {p.status === 'left' && <small> · parti</small>}
          {showDone && <span className="sr-only">{p.done ? ' a terminé' : ' n’a pas terminé'}</span>}
        </li>
      ))}
    </ul>
  );
}

/** QR code vectoriel (zone de silence incluse) d'un lien à partager. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const m = useMemo(() => qrMatrix(text, 'M'), [text]);
  const n = m.length + 8;
  const d = m.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <svg className="imp-qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** Copie un texte dans le presse-papiers, ou le propose à la sélection si le navigateur refuse. */
export function CopyButton({ text, children }: { text: string; children: string }) {
  return (
    <ToyButton
      variant="soft"
      size="s"
      icon="copy"
      onClick={() => {
        void navigator.clipboard?.writeText(text).catch(() => window.prompt('Copie ce lien :', text));
        if (!navigator.clipboard) window.prompt('Copie ce lien :', text);
      }}
    >
      {children}
    </ToyButton>
  );
}

export const basePath = () => `${window.location.origin}${window.location.pathname}`;

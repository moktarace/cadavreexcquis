import { useState, type ReactNode } from 'react';
import { ToyButton, ToyDialog } from '../../ui';
import { LongProgress } from '../../ui/LongProgress';
import { TAIL, isCompact } from '../long';
import { CasesPager } from '../parts';
import { CaseImage, type ImgStatus, type SignedImages } from '../images';
import type { ImproCase } from '../types';
import './async.css';

/** Dessin cliquable: un bouton transparent par-dessus l'image ouvre l'agrandissement (jamais un vote). Il s'efface si l'image est en erreur pour laisser « Réessayer ». */
export function ZoomableImage({ path, images, alt, label, onOpen, onStatus }: {
  path: string; images: SignedImages; alt: string; label: string; onOpen: () => void; onStatus?: (path: string, s: ImgStatus) => void;
}) {
  const [status, setStatus] = useState<ImgStatus>('loading');
  return (
    <div className="as-zoomable">
      <CaseImage path={path} images={images} alt={alt} className="as-img" onStatus={(p, s) => { setStatus(s); onStatus?.(p, s); }} />
      {status !== 'error' && <button type="button" className="as-zoomable__open" aria-label={label} onClick={onOpen} />}
    </div>
  );
}

/** Un dessin en grand. Les actions du bas sont celles de l'écran appelant (« Choisir », « Fermer »…). */
export function ImageZoom({ open, title, path, images, alt, caption, onClose, actions }: {
  open: boolean; title: string; path: string | null; images: SignedImages; alt: string; caption?: string; onClose: () => void; actions?: ReactNode;
}) {
  return (
    <ToyDialog open={open && !!path} title={title} onClose={onClose} actions={actions ?? <ToyButton variant="primary" onClick={onClose}>Fermer</ToyButton>}>
      {path && <CaseImage path={path} images={images} alt={alt} className="as-img as-img--big" />}
      {caption && <p className="hint as-zoom__caption">{caption}</p>}
    </ToyDialog>
  );
}

/** Colonnes de la planche: une rangée jusqu'à 8 cases, deux rangées de 8 pour 16. */
export const boardCols = (total: number) => Math.min(8, Math.max(1, total));

/**
 * Progression de la BD: cases survivantes en miniatures (touche pour agrandir), case en cours en évidence, cases à venir vides.
 * Remplace les compteurs: on voit tout de suite où l'on en est dans l'histoire.
 */
export function AsyncBoard({ cases, total, current, images, label = true, highlight = [] }: {
  cases: readonly ImproCase[]; total: number; current: number | null; images: SignedImages; label?: boolean; /** Cases désignées depuis la dernière visite. */ highlight?: readonly number[];
}) {
  const [zoom, setZoom] = useState<ImproCase | null>(null);
  const [all, setAll] = useState(false);
  if (isCompact(total)) {
    // Formats longs: compteur, barre, dernières cases et accès à la planche complète par groupes de 16.
    const sorted = [...cases].sort((a, b) => a.position - b.position);
    const tail = sorted.slice(-TAIL).map((c) => ({ index: c.position - 1, node: <ZoomableImage path={c.image_path} images={images} alt="" label={`Voir la case ${c.position}, par ${c.author}`} onOpen={() => setZoom(c)} /> }));
    return (
      <div className="as-board as-board--long">
        <LongProgress total={total} current={Math.min(current ?? total, total)} done={sorted.length} tail={tail} onOpen={() => setAll(true)} />
        <ImageZoom open={!!zoom} title={zoom ? `Case ${zoom.position} sur ${total}` : ''} path={zoom?.image_path ?? null} images={images} alt={zoom ? `Case ${zoom.position}` : ''} caption={zoom ? `Dessinée par ${zoom.author}` : undefined} onClose={() => setZoom(null)} />
        <ToyDialog open={all} title="La BD jusqu’ici" onClose={() => setAll(false)} actions={<ToyButton variant="primary" onClick={() => setAll(false)}>Fermer</ToyButton>}>
          {all && <CasesPager cases={sorted} total={total} start={current ?? sorted.length} />}
        </ToyDialog>
      </div>
    );
  }
  return (
    <div className="as-board">
      {label && current !== null && <p className="as-board__label">Case {Math.min(current, total)} sur {total}</p>}
      <ol className="as-board__slots" style={{ ['--cols' as string]: boardCols(total) }} aria-label="Progression de la BD">
        {Array.from({ length: total }, (_, i) => {
          const c = cases.find((x) => x.position === i + 1);
          return (
            <li key={i} className={`as-board__slot ${c ? 'is-done' : current === i + 1 ? 'is-current' : 'is-todo'} ${highlight.includes(i + 1) ? 'is-fresh' : ''}`}>
              {c ? (
                <ZoomableImage path={c.image_path} images={images} alt="" label={`Voir la case ${i + 1}, par ${c.author}`} onOpen={() => setZoom(c)} />
              ) : (
                <span className="as-board__empty" aria-label={current === i + 1 ? `Case ${i + 1}, en cours` : `Case ${i + 1}, à venir`}>{i + 1}</span>
              )}
            </li>
          );
        })}
      </ol>
      <ImageZoom open={!!zoom} title={zoom ? `Case ${zoom.position} sur ${total}` : ''} path={zoom?.image_path ?? null} images={images} alt={zoom ? `Case ${zoom.position}` : ''} caption={zoom ? `Dessinée par ${zoom.author}` : undefined} onClose={() => setZoom(null)} />
    </div>
  );
}

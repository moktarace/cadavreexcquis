import { useEffect, useRef, useState } from 'react';
import { getGame, signedUrls } from '../api';
import { UrlCache } from '../images';
import { clock } from '../steps';
import type { ImproSummary } from '../types';
import { cardInfo, deletionIn, hasNewResult, resolvedCount } from './progress';
import './async.css';

/** Adresses de lecture des miniatures: en mémoire seulement, renouvelées avant leur échéance, jamais conservées au-delà de la page. */
const urlCache = new UrlCache(signedUrls, Date.now, 8 * 60_000);
const paths = new Map<string, { key: string; at: number; list: string[] }>();
const TTL = 5 * 60_000;

/** Les dernières cases survivantes d'une partie: une lecture de la partie, mise en cache, demandée seulement quand la carte est visible. */
async function recentPaths(g: ImproSummary): Promise<string[]> {
  const key = `${g.status}:${g.position}`;
  const hit = paths.get(g.id);
  if (hit && hit.key === key && Date.now() - hit.at < TTL) return hit.list;
  const view = await getGame(g.id);
  const list = view.cases.slice(g.status === 'finished' ? -4 : -3).map((c) => c.image_path).reverse();
  paths.set(g.id, { key, at: Date.now(), list });
  return list;
}

/** Une carte ne montre de miniatures que si des dessins existent encore et que leur lecture est permise. */
export const hasThumbs = (g: ImproSummary) => g.mode === 'async' && g.status !== 'expired' && g.status !== 'lobby' && resolvedCount(g) > 0;

function useInView(): [React.RefObject<HTMLLIElement | null>, boolean] {
  const ref = useRef<HTMLLIElement | null>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

function useThumbs(g: ImproSummary, visible: boolean): string[] {
  const [urls, setUrls] = useState<string[]>([]);
  const key = `${g.id}:${g.status}:${g.position}`;
  useEffect(() => {
    if (!visible || !hasThumbs(g)) return;
    let alive = true;
    recentPaths(g)
      .then(async (list) => {
        await urlCache.ensure(list);
        if (alive) setUrls(list.map((p) => urlCache.urls.get(p)?.url).filter((u): u is string => !!u));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, key]);
  return urls;
}

/** Progression de la BD en petites pastilles: cases désignées, case en cours, cases à venir. */
function Pips({ g }: { g: ImproSummary }) {
  const done = resolvedCount(g);
  const open = g.status === 'drawing' || g.status === 'voting';
  return (
    <div className="gc__pips" role="img" aria-label={`${done} case${done > 1 ? 's' : ''} désignée${done > 1 ? 's' : ''} sur ${g.total_cases}`}>
      {Array.from({ length: g.total_cases }, (_, i) => <span key={i} className={`gc__pip ${i < done ? 'is-done' : open && i === done ? 'is-current' : 'is-todo'}`} />)}
    </div>
  );
}

/** Une partie asynchrone dans « Mes parties »: la BD en miniatures, l'action attendue, le temps réel qui reste. */
export function GameCard({ g, href, seen }: { g: ImproSummary; href: string; seen: number }) {
  const info = cardInfo(g);
  const [ref, visible] = useInView();
  const urls = useThumbs(g, visible);
  const fresh = hasNewResult(g, seen);
  const resolved = resolvedCount(g);
  const del = info.tone === 'done' && g.status !== 'expired' ? deletionIn(g.expires_at) : null;
  const wanted = hasThumbs(g) ? Math.min(g.status === 'finished' ? 4 : 3, resolved) : 0;
  return (
    <li ref={ref} className={`gc gc--${info.tone} ${fresh ? 'is-new' : ''}`}>
      <a className="gc__link" href={href}>
        <span className={`gc__thumbs ${info.tone === 'done' ? 'gc__thumbs--sheet' : ''}`} aria-hidden="true">
          {wanted > 0
            ? Array.from({ length: wanted }, (_, i) => urls[i] ? <img key={i} className="gc__thumb" src={urls[i]} alt="" /> : <span key={i} className="gc__thumb gc__thumb--empty">·</span>)
            : <span className="gc__thumb gc__thumb--empty">BD</span>}
        </span>
        <span className="gc__body">
          <strong className="gc__theme">{g.theme}</strong>
          <Pips g={g} />
          <span className="gc__line">{info.line}</span>
          <span className="gc__meta">
            {fresh && <span className="gc__chip gc__chip--new">{g.status === 'finished' ? 'BD terminée' : `Nouveau : case ${resolved} désignée`}</span>}
            {info.left !== null && info.tone !== 'done' && <span className="gc__chip gc__chip--time">{g.status === 'lobby' ? 'Départ automatique dans' : 'Fin du tour dans'} {clock(info.left)}</span>}
            {del && <span className="gc__chip">{del.text.replace(/\.$/, '')}</span>}
          </span>
          {info.action && <span className="gc__cta">{info.action}</span>}
        </span>
      </a>
    </li>
  );
}

import { useSyncExternalStore } from 'react';
import { DEFAULT_SOLO_CASES, SOLO_FORMATS } from '../solo/config';

export type Route =
  /** Accueil: jouer. */
  | { name: 'home' }
  | { name: 'games' }
  /** Mode Solo: tout se passe en mémoire, sans compte ni serveur. */
  | { name: 'solo'; cases: number }
  | { name: 'settings' }
  | { name: 'admin' }
  /** Invitation (jeton), partie (identifiant), régie (identifiant), écran de diffusion (jeton). */
  | { name: 'join'; token: string }
  | { name: 'game'; id: string }
  | { name: 'host'; id: string }
  | { name: 'display'; token: string }
  /** Lien d'une ancienne version (Cadavre Exquis, Survivor): écran explicite, jamais une page blanche. */
  | { name: 'old'; kind: 'invite' | 'other' };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Premiers segments des liens des anciennes versions. */
const OLD_HEADS = new Set(['play', 'continue', 'read', 'browse', 'published', 'case', 'reply', 'finished', 'story', 'tree', 'mine', 'archives', 'week', 'draw']);
const SCREENS = ['join', 'game', 'host', 'display'] as const;

const segments = (hash: string) => hash.replace(/^#\/?/, '').split('/').filter(Boolean);

function screen(head: string | undefined, arg: string | undefined): Route | null {
  if (!arg || !ID.test(arg)) return null;
  switch (head) {
    case 'join':
      return { name: 'join', token: arg };
    case 'display':
      return { name: 'display', token: arg };
    case 'game':
      return { name: 'game', id: arg };
    case 'host':
      return { name: 'host', id: arg };
    default:
      return null;
  }
}

/**
 * Ancien préfixe `#/lab/cases-impro/...` (Cases Impro quand c'était un laboratoire): renvoie l'adresse équivalente
 * d'aujourd'hui, ou null si le lien n'est pas de cette forme. Les liens déjà partagés continuent donc de fonctionner.
 */
export function canonicalHash(hash: string): string | null {
  const [head, arg, sub, token] = segments(hash);
  if (head !== 'lab' || arg !== 'cases-impro') return null;
  if (sub && (SCREENS as readonly string[]).includes(sub) && token && ID.test(token)) return `#/${sub}/${token}`;
  return '#/';
}

export function parseHash(hash: string): Route {
  const canonical = canonicalHash(hash);
  const parts = segments(canonical ?? hash);
  const [head, arg, sub] = parts;
  switch (head) {
    case undefined:
    case 'home':
      return { name: 'home' };
    case 'games':
      return { name: 'games' };
    case 'solo': {
      const cases = Number(arg);
      return { name: 'solo', cases: SOLO_FORMATS.some((f) => f.cases === cases) ? cases : DEFAULT_SOLO_CASES };
    }
    case 'settings':
      return { name: 'settings' };
    case 'admin':
      return { name: 'admin' };
    case 'join':
    case 'display':
    case 'game':
    case 'host':
      return screen(head, arg) ?? { name: 'home' };
    case 'lab':
      // Laboratoire Survivor: ses invitations ne valent plus rien, tout le reste est simplement obsolète.
      return { name: 'old', kind: arg === 'survivor' && sub === 'invite' ? 'invite' : 'other' };
    default:
      return OLD_HEADS.has(head) ? { name: 'old', kind: 'other' } : { name: 'home' };
  }
}

export function hrefOf(r: Route): string {
  switch (r.name) {
    case 'home':
      return '#/';
    case 'join':
    case 'display':
      return `#/${r.name}/${r.token}`;
    case 'game':
    case 'host':
      return `#/${r.name}/${r.id}`;
    case 'old':
      return '#/';
    case 'solo':
      return r.cases === DEFAULT_SOLO_CASES ? '#/solo' : `#/solo/${r.cases}`;
    default:
      return `#/${r.name}`;
  }
}

/** Remplace l'ancienne adresse par l'adresse d'aujourd'hui, sans ajouter d'entrée à l'historique. */
export function normalizeLocation(): void {
  const next = canonicalHash(window.location.hash);
  if (next !== null && next !== window.location.hash) history.replaceState(null, '', next);
}

const subscribe = (fn: () => void) => {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
};

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return parseHash(hash);
}

export function go(route: Route, replace = false) {
  const href = hrefOf(route);
  if (replace) {
    history.replaceState(null, '', href);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = href;
  }
}

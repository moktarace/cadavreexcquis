import type { ImproAction, ImproStep, ImproSummary, ImproView } from './types';

/** Titre court de chaque étape, tel qu'affiché sur les écrans (joueur, régie, diffusion). */
export const STEP_TITLES: Record<ImproStep, string> = {
  lobby: 'On attend les dessinateurs',
  drawing: 'Dessinez la prochaine case',
  reveal: 'Voici les propositions',
  voting: 'Votez pour votre case préférée',
  result_hidden: 'Le vote est clos',
  result: 'La case survivante',
  finished: 'La BD est terminée',
  abandoned: 'Partie interrompue',
  expired: 'Dessins supprimés',
};

/** Ce que doit faire un joueur, dit simplement. */
export const ACTION_TEXTS: Record<ImproAction, string> = {
  draw: 'Dessiner la prochaine case',
  vote: 'Voter pour ma case préférée',
  wait: 'En attente des autres',
  watch: 'Tu regardes la partie',
  done: 'Partie terminée',
};

export interface HostNext {
  step: ImproStep;
  /** Verbe de l'action: « Voir les propositions »… */
  label: string;
  /** Action sans retour demandant confirmation. */
  confirm: boolean;
}

/** Prochaine action de la régie (live): celle que le bouton principal déclenche, ou null quand il n'y en a plus. */
export function hostNext(v: Pick<ImproView, 'mode' | 'step' | 'position' | 'total_cases' | 'counts'>): HostNext | null {
  if (v.mode !== 'live') return null;
  switch (v.step) {
    case 'lobby':
      return { step: 'lobby', label: 'Lancer la partie', confirm: false };
    case 'drawing':
      return { step: 'drawing', label: 'Voir les propositions', confirm: v.counts.submitted === 0 };
    case 'reveal':
      return { step: 'reveal', label: 'Ouvrir les votes', confirm: false };
    case 'voting':
      return { step: 'voting', label: 'Clôturer les votes', confirm: false };
    case 'result_hidden':
      return { step: 'result_hidden', label: 'Découvrir la case survivante', confirm: false };
    case 'result':
      return { step: 'result', label: v.position >= v.total_cases ? 'Afficher la BD finale' : 'Case suivante', confirm: false };
    default:
      return null;
  }
}

/** Décalage entre l'horloge du serveur et celle de l'appareil (ms): les délais restent justes même si l'appareil est déréglé. */
export const serverOffset = (v: Pick<ImproView, 'server_now'>, localNow = Date.now()) => Date.parse(v.server_now) - localNow;

/** Secondes restantes (affichage): le serveur reste juge, ceci n'est qu'un chronomètre local aligné sur son horloge. */
export function secondsLeft(v: Pick<ImproView, 'deadline_at' | 'paused' | 'seconds_left'>, offsetMs: number, localNow = Date.now()): number | null {
  if (v.paused) return v.seconds_left;
  if (!v.deadline_at) return null;
  return Math.max(0, Math.ceil((Date.parse(v.deadline_at) - (localNow + offsetMs)) / 1000));
}

/** 2:05, 0:09; au-delà d'une heure: 3 h 05. */
export function clock(seconds: number | null): string {
  if (seconds === null) return '';
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Date et heure de suppression des dessins, lisibles. */
export function deletionNotice(expiresAt: string | null, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const t = Date.parse(expiresAt);
  const when = new Date(t).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return t <= now ? 'Les dessins vont être supprimés.' : `Les dessins seront supprimés le ${when}. Exporte tes créations avant.`;
}

/** Lien de partie (base de l'application incluse, compatible GitHub Pages). */
export function improLink(base: string, kind: 'join' | 'display' | 'game' | 'host', arg: string) {
  return `${base.replace(/\/$/, '')}/#/${kind}/${arg}`;
}

/** Texte de situation pour l'accessibilité et les statuts. */
export function phaseSummary(v: Pick<ImproView, 'step' | 'position' | 'total_cases'>): string {
  const base = STEP_TITLES[v.step];
  return v.position > 0 && v.step !== 'finished' && v.step !== 'abandoned' && v.step !== 'expired' ? `Case ${v.position}/${v.total_cases} · ${base}` : base;
}

/** Rangement fin de « Mes parties »: ce que j'ai à faire d'abord, puis ce que j'attends, puis le passé. */
export type GameKind = 'draw' | 'vote' | 'host' | 'recruiting' | 'drawings' | 'votes' | 'lobby' | 'done';
export const KIND_ORDER: readonly GameKind[] = ['draw', 'vote', 'host', 'recruiting', 'drawings', 'votes', 'lobby', 'done'];
export const KIND_TITLES: Record<GameKind, string> = {
  draw: 'À dessiner',
  vote: 'À voter',
  host: 'À animer',
  recruiting: 'En recherche de dessinateurs',
  drawings: 'En attente des dessins',
  votes: 'En attente des votes',
  lobby: 'En attente de joueurs',
  done: 'Terminées',
};

export type GameBucket = 'mine' | 'waiting' | 'done';

export const BUCKET_TITLES: Record<GameBucket, string> = { mine: 'À toi de jouer', waiting: 'En attente des autres', done: 'Terminées' };

const finishedStatus = (g: Pick<ImproSummary, 'status'>) => g.status === 'finished' || g.status === 'abandoned' || g.status === 'expired';

/** Une partie est « à moi » quand j'ai quelque chose à faire (dessiner, voter, animer une partie en direct non terminée). */
export function bucketOf(g: Pick<ImproSummary, 'status' | 'my_action' | 'is_host' | 'mode'>): GameBucket {
  if (finishedStatus(g)) return 'done';
  if (g.my_action === 'draw' || g.my_action === 'vote' || (g.is_host && g.mode === 'live')) return 'mine';
  return 'waiting';
}

/** Où ranger une partie dans « Mes parties » (une partie en recrutement dont j'ai publié mon dessin est « en recherche de dessinateurs »). */
export function kindOf(g: Pick<ImproSummary, 'status' | 'my_action' | 'is_host' | 'mode' | 'recruiting'>): GameKind {
  if (finishedStatus(g)) return 'done';
  if (g.my_action === 'draw') return 'draw';
  if (g.my_action === 'vote') return 'vote';
  if (g.is_host && g.mode === 'live') return 'host';
  if (g.status === 'lobby') return 'lobby';
  if (g.recruiting && g.status === 'drawing') return 'recruiting';
  return g.status === 'voting' ? 'votes' : 'drawings';
}

/** Parties rangées par type, chaque type par urgence (comme `groupGames`). */
export function groupByKind(list: readonly ImproSummary[]): Record<GameKind, ImproSummary[]> {
  const out = Object.fromEntries(KIND_ORDER.map((k) => [k, [] as ImproSummary[]])) as Record<GameKind, ImproSummary[]>;
  for (const g of list) out[kindOf(g)].push(g);
  const soon = (a: ImproSummary, b: ImproSummary) => (listSecondsLeft(a) ?? Infinity) - (listSecondsLeft(b) ?? Infinity) || b.created_at.localeCompare(a.created_at);
  for (const k of KIND_ORDER) out[k].sort(k === 'done' ? (a, b) => b.created_at.localeCompare(a.created_at) : soon);
  return out;
}

/**
 * Après la publication de son dessin dans une partie en recrutement: où en est la recherche d'autres dessinateurs, dit avec les faits
 * (nombre de dessins, présence ou non d'une échéance) et jamais d'engagement que le serveur ne tient pas.
 */
export function recruitingStatus(v: Pick<ImproView, 'counts' | 'max_players' | 'deadline_at'>): string {
  const { players, submitted } = v.counts;
  const drawings = `${submitted} dessin${submitted > 1 ? 's' : ''} envoyé${submitted > 1 ? 's' : ''}`;
  const need = submitted < 2 ? ' Il faut au moins deux dessins pour passer au vote: sinon la partie reste ouverte aux nouveaux dessinateurs.' : '';
  if (players >= v.max_players) return `La table est complète (${players}/${v.max_players}): ${drawings}.${need}`;
  return `${players}/${v.max_players} dessinateurs, ${drawings}.${v.deadline_at ? ' D’autres peuvent encore rejoindre avant la fin du délai.' : ''}${need}`;
}

export type NotifState = 'on' | 'off' | 'unavailable' | null;

/** Dernière phrase de l'écran « proposition envoyée »: on ne promet une alerte que si les notifications sont réellement actives. */
export function followUpText(notif: NotifState): string {
  if (notif === 'on') return 'Tu seras prévenu quand la partie avancera.';
  if (notif === 'off') return 'Active les notifications dans les réglages pour être prévenu quand la partie avancera, ou reviens dans « Mes parties ».';
  return 'Reviens dans « Mes parties » pour suivre la partie.';
}

/** Secondes restantes avant l'échéance au moment de la lecture (horloge du serveur), ou null. */
export function listSecondsLeft(g: Pick<ImproSummary, 'deadline_at' | 'server_now'>): number | null {
  if (!g.deadline_at) return null;
  return Math.max(0, Math.ceil((Date.parse(g.deadline_at) - Date.parse(g.server_now)) / 1000));
}

/** Parties rangées par urgence: ce qui se termine le plus tôt d'abord; les terminées, les plus récentes d'abord. */
export function groupGames(list: readonly ImproSummary[]): Record<GameBucket, ImproSummary[]> {
  const out: Record<GameBucket, ImproSummary[]> = { mine: [], waiting: [], done: [] };
  for (const g of list) out[bucketOf(g)].push(g);
  const soon = (a: ImproSummary, b: ImproSummary) => (listSecondsLeft(a) ?? Infinity) - (listSecondsLeft(b) ?? Infinity) || b.created_at.localeCompare(a.created_at);
  out.mine.sort(soon);
  out.waiting.sort(soon);
  out.done.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return out;
}

/** Contrats de Cases Impro: miroir des vues JSON renvoyées par les RPC `impro_*` (supabase/migrations/0003_impro_engine.sql, 0007_impro_async_instant.sql). */

export type ImproMode = 'async' | 'live';
export type ImproStatus = 'lobby' | 'drawing' | 'reveal' | 'voting' | 'result' | 'finished' | 'abandoned' | 'expired';
/** Étape vue de l'animateur: `result` est scindé en résultat caché (scrutin clos) puis dévoilé. */
export type ImproStep = Exclude<ImproStatus, 'result'> | 'result_hidden' | 'result';
export type ImproRole = 'host' | 'player' | 'display';
/** Ce que l'interface propose à ce joueur maintenant. */
export type ImproAction = 'draw' | 'vote' | 'wait' | 'watch' | 'done';
/** `coin`: verdict à pile ou face (deux propositions, égalité, aucun vote). `tiebreak` et `fallback` ne subsistent que dans l'historique d'avant la migration 0008. */
export type ImproMethod = 'majority' | 'coin' | 'tiebreak' | 'sole' | 'fallback';

/**
 * Pile ou face déjà décidé par le serveur: finalistes (lettres, dans l'ordre Pile = premier…), puis les lancers de chaque essai
 * (0 = Pile, 1 = Face; un essai hors plage est rejeté et recommencé). Les clients rejouent ces lancers, ils n'en tirent jamais.
 */
export interface ImproCoin {
  reason: 'two' | 'tie' | 'no_votes';
  finalists: string[];
  rounds: (0 | 1)[][];
}
export type ImproEndReason = 'completed' | 'cancelled' | 'inactive' | 'no_players' | 'not_enough_players';

export interface ImproPlayer {
  seat: number;
  nickname: string;
  status: 'active' | 'left';
  is_host: boolean;
  is_me: boolean;
  /** A dessiné (phase de dessin) ou a voté (phase de vote); nul ailleurs. Jamais quoi, ni pour qui. */
  done: boolean | null;
}

export interface ImproProposal {
  id: string;
  position: number;
  /** Lettre attribuée à la révélation; nulle pour sa propre proposition tant qu'elle n'est pas révélée. */
  label: string | null;
  image_path: string;
  mine: boolean;
  /** Auteur, voix et issue: nuls jusqu'au résultat de la case. */
  author: string | null;
  votes: number | null;
  selected: boolean | null;
}

export interface ImproCase {
  position: number;
  proposal_id: string;
  label: string;
  image_path: string;
  author: string;
  /** Nul quand aucun vote n'a eu lieu (deux propositions: la pièce décide). */
  votes: number | null;
  method: ImproMethod;
  coin: ImproCoin | null;
}

export interface ImproView {
  id: string;
  mode: ImproMode;
  status: ImproStatus;
  step: ImproStep;
  visibility: 'open' | 'invite';
  /** Partie asynchrone publique en recrutement: on y dessine tout de suite, d'autres dessinateurs peuvent encore la rejoindre. */
  recruiting: boolean;
  /** Nul tant que l'animateur tient le thème secret (lobby). */
  theme: string | null;
  theme_secret: boolean;
  total_cases: number;
  /** Case en cours (0 au lobby). */
  position: number;
  min_players: number;
  max_players: number;
  draw_seconds: number;
  vote_seconds: number;
  host_plays: boolean;
  host: string;
  deadline_at: string | null;
  paused: boolean;
  seconds_left: number | null;
  server_now: string;
  /** Change à chaque évolution visible de la partie. */
  rev: number;
  role: ImproRole;
  is_host: boolean;
  is_player: boolean;
  my_action: ImproAction;
  invite_token: string;
  /** Fourni à l'animateur seulement. */
  display_token: string | null;
  counts: { players: number; submitted: number; voted: number; proposals: number };
  players: ImproPlayer[];
  proposals: ImproProposal[];
  cases: ImproCase[];
  my_proposal: { id: string; position: number; image_path: string; label: string | null } | null;
  my_vote: string | null;
  created_at: string;
  finished_at: string | null;
  expires_at: string | null;
  purged_at: string | null;
  ended_reason: ImproEndReason | null;
  /** Début de l'étape en cours (serveur): sert à caler l'animation de la pièce entre régie, écran et joueurs. */
  phase_at: string | null;
  /** Live: une égalité attend d'être départagée (le verdict reste caché jusqu'à ce que la régie lance la pièce). */
  coin_pending: boolean;
  /** Live, au lobby: carton de la présentation des règles affiché sur tous les écrans (0 à 5), nul sans présentation. Absent sur un serveur sans la migration 0009. */
  rules_card?: number | null;
}

export interface ImproResult {
  outcome: 'created' | 'searching' | 'updated' | 'joined' | 'left' | 'started' | 'cancelled' | 'stepped' | 'submitted' | 'duplicate' | 'voted' | 'timer' | 'rules';
  game: ImproView;
}

/** Réponse de `impro_poll` quand rien n'a changé depuis la révision connue. */
export interface ImproUnchanged {
  unchanged: true;
  rev: number;
  server_now: string;
}

export interface ImproSummary {
  id: string;
  mode: ImproMode;
  status: ImproStatus;
  step: ImproStep;
  theme: string;
  position: number;
  total_cases: number;
  is_host: boolean;
  my_action: ImproAction;
  deadline_at: string | null;
  server_now: string;
  expires_at: string | null;
  players: number;
  max_players: number;
  invite_token: string;
  created_at: string;
  recruiting: boolean;
}

export interface ImproInvite {
  mode: ImproMode;
  status: ImproStatus;
  theme: string | null;
  from: string;
  players: number;
  max_players: number;
  total_cases: number;
  mine: boolean;
  joinable: boolean;
}

export interface ImproRules {
  players: { async_min: number; async_max: number; async_default: number; live_min: number; live_max: number; live_default: number };
  total_cases: { options: number[]; default: number; min: number; max: number };
  async: { hours_options: number[]; draw_hours: number; vote_hours: number; lobby_hours: number; absent_after_rounds: number; max_active: number };
  live: { draw_seconds: number; vote_seconds: number; draw_min: number; draw_max: number; vote_min: number; vote_max: number; grace_seconds: number };
  recruit: { resume_ratio: number; join_min_ratio: number; empty_join_hours: number; empty_abandon_hours: number };
  empty_rounds_max: number;
  retention_hours: number;
  reminder_hours: number;
  abandon_days: number;
  max_viewers: number;
  url_ttl_seconds: number;
}

export interface CreateInput {
  mode: ImproMode;
  visibility?: 'open' | 'invite';
  theme?: string | null;
  totalCases?: number;
  maxPlayers?: number | null;
  drawSeconds?: number | null;
  voteSeconds?: number | null;
  hostPlays?: boolean;
  themeSecret?: boolean;
}

export type ConfigPatch = Partial<Pick<CreateInput, 'theme' | 'totalCases' | 'maxPlayers' | 'drawSeconds' | 'voteSeconds' | 'hostPlays' | 'themeSecret'>>;

/** Chemin Storage d'un dessin: `<joueur>/<partie>/<envoi>.png` (la forme exigée par la base). */
export const improPath = (userId: string, gameId: string, submissionId: string) => `${userId}/${gameId}/${submissionId}.png`;

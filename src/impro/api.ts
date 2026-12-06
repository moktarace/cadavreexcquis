import { ApiError, ensureSession, resetSession } from '../backend/api';
import { supabase } from '../backend/client';
import { improPath, type ConfigPatch, type CreateInput, type ImproInvite, type ImproResult, type ImproRules, type ImproStep, type ImproSummary, type ImproUnchanged, type ImproView } from './types';

/** Messages des erreurs levées par les RPC `impro_*` (la base ne dit jamais plus que le code). */
export const MESSAGES: Record<string, string> = {
  NOT_AUTHENTICATED: 'Session expirée. Recharge la page.',
  GAME_NOT_FOUND: 'Cette partie est introuvable : elle a peut-être été supprimée, ou son lien date d’avant la remise à zéro de Cases Impro.',
  GAME_NOT_OPEN: 'Cette partie n’accepte plus de nouveaux joueurs. Tu peux en lancer une autre avec « Jouer en Multi asynchrone ».',
  GAME_FULL: 'Cette partie est complète.',
  ASYNC_LIMIT: 'Tu as déjà trop de parties en cours (6 au plus): termine ou quitte l’une d’elles.',
  INVITE_NOT_FOUND: 'Invitation introuvable. Si ce lien date d’avant la remise à zéro de Cases Impro, il n’est plus valable : demande un nouveau lien à la personne qui t’a invité.',
  LEFT_GAME: 'Tu as quitté cette partie.',
  HOST_NOT_PLAYING: 'Tu animes cette partie sans y dessiner.',
  HOST_CANNOT_LEAVE: 'Le créateur ne peut qu’annuler la partie.',
  NOT_A_PLAYER: 'Tu ne joues pas dans cette partie.',
  NOT_ENOUGH_PLAYERS: 'Il faut plus de joueurs pour lancer la partie.',
  INVALID_CONFIG: 'Ces réglages ne sont pas possibles.',
  INVALID_MODE: 'Mode inconnu.',
  ILLEGAL_PHASE: 'Cette action n’est pas possible à cette étape.',
  STALE_STEP: 'La partie a déjà changé d’étape: elle a été actualisée.',
  STALE_POSITION: 'Cette case n’est plus d’actualité: la partie a été actualisée.',
  PHASE_CLOSED: 'Le temps est écoulé pour cette étape.',
  NOT_LIVE: 'Seules les parties en direct ont une régie.',
  RULES_OPEN: 'La présentation des règles est en cours : termine-la ou quitte-la avant de lancer la partie.',
  ALREADY_SUBMITTED: 'Tu as déjà envoyé ton dessin pour cette case.',
  INVALID_SUBMISSION: 'Cet envoi ne t’appartient pas.',
  INVALID_IMAGE: 'Le dessin envoyé n’est pas valide.',
  IMAGE_MISSING: 'Le dessin n’a pas été reçu: réessaie.',
  ALREADY_VOTED: 'Tu as déjà voté pour cette case.',
  OWN_PROPOSAL: 'Tu ne peux pas voter pour ton propre dessin.',
  INVALID_PROPOSAL: 'Cette proposition n’existe pas.',
  TOO_MANY_VIEWERS: 'Trop d’écrans de diffusion pour cette partie.',
  RATE_LIMITED: 'Trop d’actions en peu de temps: réessaie dans une minute.',
};

function db() {
  if (!supabase) throw new ApiError('NO_BACKEND', 'Serveur non configuré (variables VITE_SUPABASE_* manquantes).');
  return supabase;
}

/** Identité refusée par le serveur (jeton expiré, compte supprimé par une réinitialisation de la base). */
const identityRefused = (error: { message: string; code?: string }) => /NOT_AUTHENTICATED|JWT|PGRST30[0-9]/.test(`${error.message} ${error.code ?? ''}`);

export async function rpc<T>(name: string, args?: Record<string, unknown>, retried = false): Promise<T> {
  await ensureSession();
  const { data, error } = await db().rpc(name, args);
  if (error) {
    // Une seule reprise: la session est rouverte et revérifiée (nouveau compte anonyme si l'ancien n'existe plus).
    if (!retried && identityRefused(error)) {
      resetSession();
      return rpc<T>(name, args, true);
    }
    const code = Object.keys(MESSAGES).find((c) => error.message.includes(c));
    const offline = /failed to fetch|networkerror|load failed/i.test(error.message);
    throw new ApiError(code ?? 'SERVER', code ? MESSAGES[code] : offline ? 'Pas de connexion au serveur.' : error.message);
  }
  return data as T;
}

export const fetchRules = () => rpc<ImproRules>('impro_rules');
export const myGames = () => rpc<ImproSummary[]>('impro_my_games').then((rows) => rows ?? []);
export const getGame = (id: string) => rpc<ImproView>('impro_get_game', { p_game: id });
export const getDisplay = (id: string) => rpc<ImproView>('impro_get_display', { p_game: id });
/** Lecture par révision: la vue complète si la partie a changé depuis `rev`, sinon seulement `{ unchanged, rev, server_now }`. */
export const pollGame = (id: string, rev: number | null, display = false) => rpc<ImproView | ImproUnchanged>('impro_poll', { p_game: id, p_rev: rev, p_public: display });
export const hostTimer = (id: string, action: 'pause' | 'resume' | 'add', seconds: number | null = null) =>
  rpc<ImproResult>('impro_host_timer', { p_game: id, p_action: action, p_seconds: seconds });
/** Régie live, au lobby: affiche le carton `card` (0 à 5) de la présentation des règles sur tous les écrans; `null` la ferme. */
export const hostRules = (id: string, card: number | null) => rpc<ImproResult>('impro_host_rules', { p_game: id, p_card: card });
export const displayJoin = (token: string) => rpc<ImproView>('impro_display_join', { p_token: token });
/**
 * « Jouer en Multi asynchrone »: le serveur rejoint ou crée une partie publique en recrutement, tirage du thème compris; le joueur dessine
 * aussitôt. Sans options (nulles), les valeurs par défaut du serveur s'appliquent.
 */
export const matchmake = (opts: { totalCases?: number; maxPlayers?: number; hours?: number } = {}) =>
  rpc<ImproResult>('impro_matchmake', { p_total: opts.totalCases ?? null, p_max: opts.maxPlayers ?? null, p_hours: opts.hours ?? null });
export const peekInvite = (token: string) => rpc<ImproInvite>('impro_peek_invite', { p_token: token });

export const createGame = (c: CreateInput) =>
  rpc<ImproResult>('impro_create_game', {
    p_mode: c.mode,
    p_visibility: c.visibility ?? 'invite',
    p_theme: c.theme ?? null,
    p_total: c.totalCases ?? 4,
    p_max_players: c.maxPlayers ?? null,
    p_draw_seconds: c.drawSeconds ?? null,
    p_vote_seconds: c.voteSeconds ?? null,
    p_host_plays: c.hostPlays ?? true,
    p_theme_secret: c.themeSecret ?? false,
  });
export const updateConfig = (id: string, p: ConfigPatch) =>
  rpc<ImproResult>('impro_update_config', {
    p_game: id,
    p_theme: p.theme ?? null,
    p_total: p.totalCases ?? null,
    p_max_players: p.maxPlayers ?? null,
    p_draw_seconds: p.drawSeconds ?? null,
    p_vote_seconds: p.voteSeconds ?? null,
    p_host_plays: p.hostPlays ?? null,
    p_theme_secret: p.themeSecret ?? null,
  });
export const joinGame = (token: string) => rpc<ImproResult>('impro_join', { p_token: token });
export const leaveGame = (id: string) => rpc<ImproResult>('impro_leave', { p_game: id });
export const startGame = (id: string) => rpc<ImproResult>('impro_start', { p_game: id });
export const cancelGame = (id: string) => rpc<ImproResult>('impro_cancel', { p_game: id });
/** Régie live: l'étape attendue protège des doubles clics (STALE_STEP: la vue est déjà plus avancée). */
export const hostStep = (id: string, step: ImproStep, position: number | null = null) =>
  rpc<ImproResult>('impro_host_step', { p_game: id, p_step: step, p_position: position });
export const submitProposal = (id: string, position: number, submission: string, image: string) =>
  rpc<ImproResult>('impro_submit_proposal', { p_game: id, p_position: position, p_submission: submission, p_image: image });
export const castVote = (id: string, position: number, proposal: string) => rpc<ImproResult>('impro_vote', { p_game: id, p_position: position, p_proposal: proposal });

// ───────────── Stockage privé des dessins ─────────────
const BUCKET = 'impro';

/** Envoie le PNG d'une proposition. Un fichier déjà reçu (relance après un échec) n'est pas une erreur: le chemin ne change pas. */
export async function uploadProposal(gameId: string, submissionId: string, png: Uint8Array): Promise<string> {
  const me = await ensureSession();
  const path = improPath(me.userId, gameId, submissionId);
  const { error } = await db().storage.from(BUCKET).upload(path, png, { contentType: 'image/png', upsert: false });
  if (error && !/already exists|duplicate/i.test(error.message)) {
    throw new ApiError('UPLOAD', /failed to fetch|networkerror|load failed/i.test(error.message) ? 'Pas de connexion au serveur.' : error.message);
  }
  return path;
}

/** Durée de vie des adresses de lecture: courte, la lecture reste liée au droit de voir la proposition. */
export const URL_TTL_SECONDS = 600;

export async function signedUrls(paths: readonly string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  await ensureSession();
  const { data, error } = await db().storage.from(BUCKET).createSignedUrls([...paths], URL_TTL_SECONDS);
  if (error) throw new ApiError('SERVER', error.message);
  const out: Record<string, string> = {};
  for (const d of data ?? []) if (d.signedUrl && d.path) out[d.path] = d.signedUrl;
  return out;
}

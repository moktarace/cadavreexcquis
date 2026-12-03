import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { supabase } from './client';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  NOT_AUTHENTICATED: 'Session expirée. Recharge la page.',
  FORBIDDEN: 'Accès réservé à l’administration.',
  RATE_LIMITED: 'Trop d’actions en peu de temps, réessaie dans une minute.',
  THEME_DUPLICATE: 'Ce thème existe déjà dans la banque (ou un titre presque identique).',
  THEME_INVALID: 'Titre invalide : entre 3 et 60 caractères.',
  THEME_NOT_FOUND: 'Thème introuvable.',
  INVALID_SOURCE: 'Provenance inconnue.',
};

export function explain(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e);
  for (const [code, text] of Object.entries(MESSAGES)) if (msg.includes(code)) return text;
  if (/anonymous sign-ins are disabled/i.test(msg)) {
    return 'Les connexions anonymes ne sont pas activées sur le projet Supabase (Authentication > Sign In / Providers).';
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return 'Pas de connexion au serveur.';
  return msg;
}

export function db() {
  if (!supabase) throw new ApiError('NO_BACKEND', 'Serveur non configuré (variables VITE_SUPABASE_* manquantes).');
  return supabase;
}

export function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new ApiError(Object.keys(MESSAGES).find((code) => error.message.includes(code)) ?? 'SERVER', explain(error));
}

// ───────────── Session anonyme persistante ─────────────

export interface Me {
  userId: string;
  isAnonymous: boolean;
  email: string | null;
}

let opening: Promise<Me> | null = null;

const toMe = (user: { id: string; is_anonymous?: boolean; email?: string | null }): Me => ({ userId: user.id, isAnonymous: !!user.is_anonymous, email: user.email ?? null });

/**
 * Ouvre la session (une seule fois par chargement de page). Une session conservée par le navigateur est toujours
 * revérifiée auprès du serveur: après une réinitialisation de la base, le compte n'existe plus, et on repart proprement
 * avec un nouveau compte anonyme au lieu de rester bloqué sur « profil introuvable ». Hors connexion, on garde la session locale.
 */
async function open(): Promise<Me> {
  const client = db();
  const { data } = await client.auth.getSession();
  let user = data.session?.user;
  if (user) {
    const check = await client.auth.getUser();
    if (check.error && isAuthRetryableFetchError(check.error)) return toMe(user); // pas de réseau: le serveur jugera plus tard
    if (check.error || !check.data.user) {
      await client.auth.signOut({ scope: 'local' });
      user = undefined;
    } else user = check.data.user;
  }
  if (!user) {
    const res = await client.auth.signInAnonymously();
    fail(res.error);
    user = res.data.user ?? undefined;
  }
  if (!user) throw new ApiError('NO_USER', 'Connexion impossible.');
  return toMe(user);
}

export function ensureSession(): Promise<Me> {
  opening ??= open().catch((e) => {
    opening = null;
    throw e;
  });
  return opening;
}

/** À appeler quand le serveur refuse l'identité en cours: la prochaine requête rouvre (et revérifie) la session. */
export function resetSession(): void {
  opening = null;
}

/** Pseudonyme du joueur; un compte sans profil (création interrompue, base reconstruite) en reçoit un automatiquement. */
export async function getNickname(userId: string): Promise<string> {
  const { data, error } = await db().from('profiles').select('nickname').eq('id', userId).maybeSingle();
  fail(error);
  if (data) return data.nickname;
  const created = await db().rpc('ensure_profile');
  fail(created.error);
  return created.data as string;
}

export async function setNickname(userId: string, nickname: string): Promise<void> {
  const clean = nickname.trim();
  if (clean.length < 1 || clean.length > 24) throw new ApiError('NICKNAME', 'Le pseudonyme doit faire de 1 à 24 caractères.');
  await getNickname(userId); // garantit l'existence du profil
  const { error } = await db().from('profiles').update({ nickname: clean }).eq('id', userId);
  fail(error);
}

/** Rattache le compte anonyme à une adresse e-mail (un lien de confirmation est envoyé). */
export async function linkEmail(email: string): Promise<void> {
  const { error } = await db().auth.updateUser({ email });
  fail(error);
}

// ───────────── Administration (toutes les opérations sont revérifiées côté serveur par is_admin()) ─────────────

export async function isAdmin(): Promise<boolean> {
  const { data, error } = await db().rpc('is_admin');
  return !error && data === true;
}

const ms = (v: string | null) => (v ? Date.parse(v) : null);

export interface BankTheme {
  id: string;
  text: string;
  source: string;
  note: string | null;
  createdAtMs: number;
}

export const BANK_PAGE = 50;

export async function adminThemeBank(search: string, offset: number): Promise<{ items: BankTheme[]; total: number }> {
  const { data, error } = await db().rpc('admin_theme_bank', { p_search: search.trim() || null, p_limit: BANK_PAGE, p_offset: offset });
  fail(error);
  const rows = (data as any[]) ?? [];
  return {
    total: rows[0] ? Number(rows[0].total) : 0,
    items: rows.map((r) => ({ id: r.id, text: r.text, source: r.source, note: r.note, createdAtMs: ms(r.created_at) ?? 0 })),
  };
}

export async function adminThemeAdd(text: string, note?: string): Promise<string> {
  const { data, error } = await db().rpc('admin_theme_add', { p_text: text, p_source: 'original', p_note: note?.trim() || null });
  fail(error);
  return data as string;
}

export async function adminThemeUpdate(id: string, text: string, note?: string): Promise<void> {
  const { error } = await db().rpc('admin_theme_update', { p_id: id, p_text: text, p_note: note?.trim() || null });
  fail(error);
}

export async function adminThemeRemove(id: string): Promise<void> {
  const { error } = await db().rpc('admin_theme_remove', { p_id: id });
  fail(error);
}

export interface ThemeImportReport {
  added: number;
  skipped: { text: string; reason: 'invalid' | 'duplicate' }[];
}

export async function adminThemeImport(items: readonly { text: string; note?: string }[], source: 'imported' | 'referee'): Promise<ThemeImportReport> {
  const { data, error } = await db().rpc('admin_theme_import', { p_items: items, p_source: source });
  fail(error);
  return data as ThemeImportReport;
}

/** Tous les titres de la banque (pour repérer les doublons avant un import). */
export async function adminThemeTexts(): Promise<string[]> {
  const texts: string[] = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const { data, error } = await db().rpc('admin_theme_bank', { p_search: null, p_limit: 200, p_offset: offset });
    fail(error);
    const rows = (data as any[]) ?? [];
    texts.push(...rows.map((r) => r.text as string));
    if (rows.length < 200) break;
  }
  return texts;
}

// ───────────── Maintenance ─────────────

export interface Maintenance {
  purgeArmed: boolean;
  filesPending: number;
  filesFailing: number;
  notificationsPending: number;
  gamesActive: number;
  gamesWaitingPurge: number;
}

export async function adminMaintenance(): Promise<Maintenance> {
  const { data, error } = await db().rpc('admin_maintenance');
  fail(error);
  const m = data as any;
  return {
    purgeArmed: m.purge_armed === true,
    filesPending: Number(m.files_pending),
    filesFailing: Number(m.files_failing),
    notificationsPending: Number(m.notifications_pending),
    gamesActive: Number(m.games_active),
    gamesWaitingPurge: Number(m.games_waiting_purge),
  };
}

export interface PurgeLogEntry {
  id: string;
  kind: 'expiry' | 'orphans';
  gameId: string | null;
  status: 'ok' | 'error';
  details: Record<string, number> | null;
  error: string | null;
  createdAt: number;
}

export async function adminPurgeLog(): Promise<PurgeLogEntry[]> {
  const { data, error } = await db().rpc('admin_purge_log', { p_limit: 30 });
  fail(error);
  return ((data as any[]) ?? []).map((l) => ({ id: l.id, kind: l.kind, gameId: l.game_id, status: l.status, details: l.details, error: l.error, createdAt: Date.parse(l.created_at) }));
}

/** Lance tout de suite la suppression des fichiers en attente (sinon la planification s'en charge). */
export async function purgeFilesNow(): Promise<{ removed: number; failed: number }> {
  const { data, error } = await db().functions.invoke('purge', { method: 'POST' });
  if (error) throw new ApiError('PURGE', 'La suppression des fichiers sera reprise automatiquement.');
  return { removed: data?.removed ?? 0, failed: data?.failed ?? 0 };
}

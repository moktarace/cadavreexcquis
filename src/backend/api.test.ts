import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = {
  getSession: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
  signInAnonymously: vi.fn(),
};
const rpc = vi.fn();
const maybeSingle = vi.fn();
vi.mock('./client', () => ({
  supabase: { auth, rpc: (...a: unknown[]) => rpc(...a), from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) },
}));

const user = (id: string) => ({ id, is_anonymous: true, email: null });
const load = async () => {
  vi.resetModules();
  return import('./api');
};

beforeEach(() => {
  for (const m of [...Object.values(auth), rpc, maybeSingle]) m.mockReset();
  auth.signOut.mockResolvedValue({ error: null });
});

describe('ouverture de la session', () => {
  it('sans session: un compte anonyme est ouvert, une seule fois même si plusieurs écrans le demandent', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    auth.signInAnonymously.mockResolvedValue({ data: { user: user('new') }, error: null });
    const api = await load();
    const [a, b] = await Promise.all([api.ensureSession(), api.ensureSession()]);
    expect(a.userId).toBe('new');
    expect(b).toBe(a);
    expect(auth.signInAnonymously).toHaveBeenCalledTimes(1);
    expect(auth.getUser).not.toHaveBeenCalled();
  });

  it('session conservée et valide: vérifiée auprès du serveur, jamais remplacée', async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: user('old') } } });
    auth.getUser.mockResolvedValue({ data: { user: user('old') }, error: null });
    const api = await load();
    expect((await api.ensureSession()).userId).toBe('old');
    expect(auth.getUser).toHaveBeenCalledTimes(1);
    expect(auth.signInAnonymously).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('compte supprimé par une réinitialisation de la base: session locale effacée, nouveau compte anonyme', async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: user('gone') } } });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'User from sub claim in JWT does not exist', status: 403 } });
    auth.signInAnonymously.mockResolvedValue({ data: { user: user('fresh') }, error: null });
    const api = await load();
    expect((await api.ensureSession()).userId).toBe('fresh');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.signInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('hors connexion: la session locale est gardée (rien n’est effacé sur une simple panne réseau)', async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: user('old') } } });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) });
    const api = await load();
    expect((await api.ensureSession()).userId).toBe('old');
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(auth.signInAnonymously).not.toHaveBeenCalled();
  });

  it('échec de connexion anonyme: erreur lisible, et la prochaine demande réessaie', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    auth.signInAnonymously.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Anonymous sign-ins are disabled' } });
    const api = await load();
    await expect(api.ensureSession()).rejects.toThrow(/anonymes ne sont pas activées/);
    auth.signInAnonymously.mockResolvedValueOnce({ data: { user: user('ok') }, error: null });
    expect((await api.ensureSession()).userId).toBe('ok');
  });

  it('resetSession force une nouvelle vérification à la demande suivante', async () => {
    auth.getSession.mockResolvedValue({ data: { session: { user: user('a') } } });
    auth.getUser.mockResolvedValue({ data: { user: user('a') }, error: null });
    const api = await load();
    await api.ensureSession();
    await api.ensureSession();
    expect(auth.getUser).toHaveBeenCalledTimes(1);
    api.resetSession();
    await api.ensureSession();
    expect(auth.getUser).toHaveBeenCalledTimes(2);
  });
});

describe('profil', () => {
  it('lit le pseudonyme existant', async () => {
    maybeSingle.mockResolvedValue({ data: { nickname: 'Lou' }, error: null });
    const api = await load();
    expect(await api.getNickname('u')).toBe('Lou');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('un compte sans profil en reçoit un (ensure_profile) au lieu de rester bloqué', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    rpc.mockResolvedValue({ data: 'Joueur ab12', error: null });
    const api = await load();
    expect(await api.getNickname('u')).toBe('Joueur ab12');
    expect(rpc).toHaveBeenCalledWith('ensure_profile');
  });

  it('refuse un pseudonyme vide ou trop long avant tout appel serveur', async () => {
    const api = await load();
    await expect(api.setNickname('u', '   ')).rejects.toThrow(/1 à 24/);
    await expect(api.setNickname('u', 'x'.repeat(25))).rejects.toThrow(/1 à 24/);
    expect(maybeSingle).not.toHaveBeenCalled();
  });
});

describe('messages', () => {
  it('traduit les codes du serveur et les pannes réseau', async () => {
    const api = await load();
    expect(api.explain({ message: 'FORBIDDEN' })).toMatch(/administration/);
    expect(api.explain({ message: 'THEME_DUPLICATE' })).toMatch(/existe déjà/);
    expect(api.explain(new Error('Failed to fetch'))).toBe('Pas de connexion au serveur.');
    expect(api.explain({ message: 'RATE_LIMITED' })).toMatch(/Trop d’actions/);
  });
});

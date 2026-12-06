import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_TEXTS, COIN_FLIP_MS, COIN_TEXTS, STEP_TITLES, clock, coinDurationMs, coinFlips, backendLacksCoin, coinReason, deletionNotice, hostNext, improLink, methodNote, phaseSummary, secondsLeft, serverOffset } from './steps';
import { improPath, type ImproStep, type ImproView } from './types';

const rpcMock = vi.fn();
const uploadMock = vi.fn();
const signedMock = vi.fn();
const resetMock = vi.fn();
vi.mock('../backend/client', () => ({
  supabase: { rpc: (...a: unknown[]) => rpcMock(...a), storage: { from: (b: string) => ({ upload: (...a: unknown[]) => uploadMock(b, ...a), createSignedUrls: (...a: unknown[]) => signedMock(b, ...a) }) } },
}));
vi.mock('../backend/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
  ensureSession: async () => ({ userId: '11111111-1111-1111-1111-111111111111', isAnonymous: true, email: null }),
  resetSession: () => resetMock(),
}));

const api = await import('./api');
const SQL = ['0003_impro_engine.sql', '0004_storage.sql'].map((f) => readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8')).join('\n');

const live = (over: Partial<ImproView> = {}): Pick<ImproView, 'mode' | 'step' | 'position' | 'total_cases' | 'counts'> => ({
  mode: 'live',
  step: 'drawing',
  position: 1,
  total_cases: 4,
  counts: { players: 4, submitted: 3, voted: 0, proposals: 0 },
  ...over,
});

describe('régie live', () => {
  it('enchaîne les étapes dans l’ordre du moteur, avec des verbes clairs', () => {
    const order: ImproStep[] = ['lobby', 'drawing', 'reveal', 'voting', 'result_hidden', 'result'];
    const labels = order.map((step) => hostNext(live({ step }))?.label);
    expect(labels).toEqual(['Lancer la partie', 'Voir les propositions', 'Ouvrir les votes', 'Clôturer les votes', 'Découvrir la case survivante', 'Case suivante']);
    expect(hostNext(live({ step: 'result', position: 4 }))?.label).toBe('Afficher la BD finale');
  });

  it('demande confirmation pour passer à la révélation sans aucun dessin, et ne propose rien hors live ou en fin de partie', () => {
    expect(hostNext(live({ counts: { players: 4, submitted: 0, voted: 0, proposals: 0 } }))?.confirm).toBe(true);
    expect(hostNext(live())?.confirm).toBe(false);
    expect(hostNext(live({ mode: 'async' }))).toBeNull();
    for (const step of ['finished', 'abandoned', 'expired'] as const) expect(hostNext(live({ step }))).toBeNull();
  });
});

describe('pile ou face', () => {
  const coin = { reason: 'tie' as const, finalists: ['A', 'C', 'D'], rounds: [[1, 1], [0, 1]] as (0 | 1)[][] };

  it('la régie propose la pièce à deux propositions, le vote à trois ou plus, et lance la pièce pour départager une égalité', () => {
    expect(hostNext(live({ step: 'reveal', counts: { players: 4, submitted: 2, voted: 0, proposals: 2 } }))?.label).toBe('Lancer la pièce');
    for (const proposals of [3, 4, 8]) expect(hostNext(live({ step: 'reveal', counts: { players: 4, submitted: proposals, voted: 0, proposals } }))?.label).toBe('Ouvrir les votes');
    expect(hostNext({ ...live({ step: 'result_hidden' }), coin_pending: true })?.label).toBe('Lancer la pièce');
    expect(hostNext({ ...live({ step: 'result_hidden' }), coin_pending: false })?.label).toBe('Découvrir la case survivante');
    // Même bouton, même étape serveur: le client ne choisit jamais le résultat.
    expect(hostNext(live({ step: 'reveal', counts: { players: 3, submitted: 2, voted: 0, proposals: 2 } }))?.step).toBe('reveal');
  });

  it('un serveur sans la migration 0008 (pas de coin_pending) est détecté en Live, jamais en async', () => {
    expect(backendLacksCoin({ mode: 'live' })).toBe(true);
    expect(backendLacksCoin({ mode: 'live', coin_pending: false })).toBe(false);
    expect(backendLacksCoin({ mode: 'async' })).toBe(false);
  });

  it('les lancers à rejouer sont ceux du serveur, essais rejetés compris, avec une durée proportionnelle', () => {
    expect(coinFlips(coin)).toEqual([1, 1, 0, 1]);
    expect(coinDurationMs(coin)).toBe(4 * COIN_FLIP_MS);
  });

  it('dit pourquoi la pièce a décidé et remplace toute mention de tirage au sort', () => {
    expect(coinReason({ reason: 'two', finalists: ['A', 'B'] })).toContain('pas de vote');
    expect(coinReason(coin)).toContain('Égalité entre 3 propositions');
    expect(coinReason({ reason: 'no_votes', finalists: ['A', 'B', 'C'] })).toContain('Aucun vote');
    const notes = [methodNote({ method: 'coin', coin, votes: 1 }), methodNote({ method: 'tiebreak', coin: null, votes: 2 }), methodNote({ method: 'fallback', coin: null, votes: 0 }), methodNote({ method: 'majority', coin: null, votes: 3 }), methodNote({ method: 'sole', coin: null, votes: 0 })];
    expect(notes.join(' ')).not.toMatch(/au sort|tirage/i);
    expect(notes[3]).toBe(' · 3 voix');
    expect(Object.values(COIN_TEXTS)).toEqual(['Pile ou face !', 'La pièce va décider.', 'La pièce a parlé !', 'Égalité ! Place au pile ou face.', 'Voici la case survivante.']);
  });
});

describe('chronomètre', () => {
  it('suit l’horloge du serveur, pas celle de l’appareil', () => {
    const v = { server_now: '2026-01-01T12:00:00Z', deadline_at: '2026-01-01T12:03:00Z', paused: false, seconds_left: 180 };
    const deviceBehind = Date.parse('2026-01-01T11:50:00Z');
    const offset = serverOffset(v, deviceBehind);
    expect(secondsLeft(v, offset, deviceBehind)).toBe(180);
    expect(secondsLeft(v, offset, deviceBehind + 61_500)).toBe(119);
    expect(secondsLeft(v, offset, deviceBehind + 999_000)).toBe(0);
  });

  it('se fige en pause et reste absent sans échéance', () => {
    expect(secondsLeft({ deadline_at: null, paused: true, seconds_left: 42 }, 0, 0)).toBe(42);
    expect(secondsLeft({ deadline_at: null, paused: false, seconds_left: null }, 0, 0)).toBeNull();
  });

  it('formate minutes, secondes et grandes durées', () => {
    expect(clock(185)).toBe('3:05');
    expect(clock(9)).toBe('0:09');
    expect(clock(0)).toBe('0:00');
    expect(clock(-5)).toBe('0:00');
    expect(clock(3 * 3600 + 5 * 60)).toBe('3 h 05');
    expect(clock(null)).toBe('');
  });
});

describe('textes et liens', () => {
  it('a un titre pour chaque étape et un texte pour chaque action', () => {
    for (const s of ['lobby', 'drawing', 'reveal', 'voting', 'result_hidden', 'result', 'finished', 'abandoned', 'expired'] as const) expect(STEP_TITLES[s]).toBeTruthy();
    for (const a of ['draw', 'vote', 'wait', 'watch', 'done'] as const) expect(ACTION_TEXTS[a]).toBeTruthy();
    expect(ACTION_TEXTS.draw).toBe('Dessiner la prochaine case');
    expect(ACTION_TEXTS.vote).toBe('Voter pour ma case préférée');
  });

  it('résume la phase avec le numéro de case', () => {
    expect(phaseSummary({ step: 'drawing', position: 2, total_cases: 4 })).toBe('Case 2/4 · Dessinez la prochaine case');
    expect(phaseSummary({ step: 'lobby', position: 0, total_cases: 4 })).toBe('On attend les dessinateurs');
    expect(phaseSummary({ step: 'finished', position: 4, total_cases: 4 })).toBe('La BD est terminée');
  });

  it('annonce la date de suppression des dessins', () => {
    expect(deletionNotice(null)).toBeNull();
    expect(deletionNotice('2026-03-10T12:00:00Z', Date.parse('2026-03-09T12:00:00Z'))).toMatch(/seront supprimés le .*mars/);
    expect(deletionNotice('2026-03-10T12:00:00Z', Date.parse('2026-03-11T12:00:00Z'))).toMatch(/vont être supprimés/);
  });

  it('construit des liens compatibles GitHub Pages sans doubler le slash', () => {
    expect(improLink('https://x.github.io/app/', 'join', 'abc')).toBe('https://x.github.io/app/#/join/abc');
    expect(improLink('https://x.github.io/app', 'display', 'tok')).toBe('https://x.github.io/app/#/display/tok');
  });

});

describe('contrat avec la base', () => {
  it('chaque code d’erreur levé par les RPC publiques a un message lisible', () => {
    const internal = new Set(['IMMUTABLE_CONFIG', 'IMMUTABLE_PROPOSAL', 'ILLEGAL_TRANSITION', 'NO_PROPOSAL']);
    const codes = new Set([...SQL.matchAll(/raise exception '([A-Z_]+)/g)].map((m) => m[1]));
    const missing = [...codes].filter((c) => !internal.has(c) && !(c in api.MESSAGES));
    expect(missing).toEqual([]);
  });

  it('le chemin d’un dessin respecte la forme exigée par la base', () => {
    const u = '11111111-1111-1111-1111-111111111111';
    const path = improPath(u, '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333');
    expect(path).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/);
    // La base exige exactement cette forme (identifiants UUID, extension .png): le même motif doit accepter ce chemin.
    const pattern = /p_name !~ '([^']+)'/.exec(SQL)?.[1];
    expect(pattern).toBeDefined();
    expect(new RegExp(pattern!).test(path)).toBe(true);
    expect(new RegExp(pattern!).test(`${path}.exe`)).toBe(false);
    expect(new RegExp(pattern!).test(`../${path}`)).toBe(false);
  });
});

describe('appels serveur', () => {
  beforeEach(() => {
    rpcMock.mockReset();
    uploadMock.mockReset();
    signedMock.mockReset();
    resetMock.mockReset();
  });

  it('identité refusée (compte supprimé par une réinitialisation): session rouverte, appel repris une seule fois', async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'NOT_AUTHENTICATED' } }).mockResolvedValueOnce({ data: [], error: null });
    expect(await api.myGames()).toEqual([]);
    expect(resetMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it('identité refusée deux fois: erreur claire, jamais de boucle', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'JWT expired', code: 'PGRST301' } });
    await expect(api.getGame('g')).rejects.toBeInstanceOf(Error);
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  it('une autre erreur n’ouvre pas de nouvelle session', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'GAME_FULL' } });
    await expect(api.joinGame('t')).rejects.toMatchObject({ code: 'GAME_FULL' });
    expect(resetMock).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it('traduit les codes de la base en messages, sans exposer le détail technique', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'OWN_PROPOSAL' } });
    await expect(api.castVote('g', 1, 'p')).rejects.toMatchObject({ code: 'OWN_PROPOSAL', message: expect.stringContaining('propre dessin') });
    rpcMock.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    await expect(api.getGame('g')).rejects.toMatchObject({ message: 'Pas de connexion au serveur.' });
  });

  it('nomme les paramètres comme la base et ne passe que ce qu’elle attend', async () => {
    rpcMock.mockResolvedValue({ data: { outcome: 'created' }, error: null });
    await api.createGame({ mode: 'live', theme: 'Pirates', totalCases: 8, maxPlayers: 6, drawSeconds: 120, voteSeconds: 45, hostPlays: false, themeSecret: true });
    expect(rpcMock).toHaveBeenCalledWith('impro_create_game', {
      p_mode: 'live', p_visibility: 'invite', p_theme: 'Pirates', p_total: 8, p_max_players: 6, p_draw_seconds: 120, p_vote_seconds: 45, p_host_plays: false, p_theme_secret: true,
    });
    await api.hostStep('g', 'drawing', 2);
    expect(rpcMock).toHaveBeenLastCalledWith('impro_host_step', { p_game: 'g', p_step: 'drawing', p_position: 2 });
    await api.submitProposal('g', 1, 's', 'path');
    expect(rpcMock).toHaveBeenLastCalledWith('impro_submit_proposal', { p_game: 'g', p_position: 1, p_submission: 's', p_image: 'path' });
  });

  it('envoie le PNG dans le bucket privé, sans écraser, et tolère une relance', async () => {
    uploadMock.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { message: 'The resource already exists' } });
    const png = new Uint8Array([1, 2, 3]);
    const a = await api.uploadProposal('22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', png);
    const b = await api.uploadProposal('22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', png);
    expect(a).toBe(b);
    expect(uploadMock).toHaveBeenCalledWith('impro', a, png, { contentType: 'image/png', upsert: false });
    uploadMock.mockResolvedValueOnce({ error: { message: 'Failed to fetch' } });
    await expect(api.uploadProposal('g', 's', png)).rejects.toMatchObject({ code: 'UPLOAD', message: 'Pas de connexion au serveur.' });
  });

  it('demande des adresses de lecture de courte durée', async () => {
    signedMock.mockResolvedValue({ data: [{ path: 'a', signedUrl: 'https://u/a' }, { path: 'b', signedUrl: null }], error: null });
    expect(await api.signedUrls(['a', 'b'])).toEqual({ a: 'https://u/a' });
    expect(signedMock).toHaveBeenCalledWith('impro', ['a', 'b'], api.URL_TTL_SECONDS);
    expect(api.URL_TTL_SECONDS).toBeLessThanOrEqual(900);
    expect(await api.signedUrls([])).toEqual({});
  });
});

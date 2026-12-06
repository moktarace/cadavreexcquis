import { beforeEach, describe, expect, it } from 'vitest';
import type { ImproCase, ImproSummary, ImproView } from '../types';
import { asyncSections, cardInfo, deletionIn, discovery, drawBrief, durationText, hasNewResult, namesLine, recruitingHint, resolvedCount, seatsOf, sentLine, waitingHeadline } from './progress';
import { markSeen, seenCount } from './seen';

const summary = (o: Partial<ImproSummary> = {}): ImproSummary => ({
  id: 'g1', mode: 'async', status: 'drawing', step: 'drawing', theme: 'Pirates', position: 1, total_cases: 4, is_host: false, my_action: 'wait',
  deadline_at: null, server_now: '2026-12-05T10:00:00Z', expires_at: null, players: 1, max_players: 3, invite_token: 't', created_at: '2026-12-05T09:00:00Z', recruiting: false, ...o,
});

const caze = (position: number, o: Partial<ImproCase> = {}): ImproCase => ({ position, proposal_id: `p${position}`, label: 'A', image_path: `x/${position}.png`, author: 'Lou', votes: null, method: 'majority', coin: null, ...o });

describe('Mes parties: état réel de chaque partie asynchrone', () => {
  it('compte les verdicts déjà tombés d\'après le résumé', () => {
    expect(resolvedCount(summary({ status: 'lobby', position: 0 }))).toBe(0);
    expect(resolvedCount(summary({ position: 1 }))).toBe(0);
    expect(resolvedCount(summary({ position: 3 }))).toBe(2);
    expect(resolvedCount(summary({ status: 'finished', position: 4 }))).toBe(4);
  });

  it('signale un résultat jamais découvert, et seulement en asynchrone', () => {
    expect(hasNewResult(summary({ position: 3 }), 0)).toBe(true);
    expect(hasNewResult(summary({ position: 3 }), 2)).toBe(false);
    expect(hasNewResult(summary({ status: 'finished' }), 3)).toBe(true);
    expect(hasNewResult(summary({ status: 'expired', position: 3 }), 0)).toBe(false);
    expect(hasNewResult(summary({ mode: 'live', position: 3 }), 0)).toBe(false);
  });

  it('dessiner, voter: action explicite et temps réel seulement s\'il existe une échéance', () => {
    const draw = cardInfo(summary({ my_action: 'draw', position: 2, deadline_at: '2026-12-05T11:00:00Z' }));
    expect(draw).toMatchObject({ tone: 'mine', action: 'Dessiner la suite', left: 3600 });
    expect(cardInfo(summary({ my_action: 'draw', position: 1 })).action).toBe('Dessiner ma case');
    expect(cardInfo(summary({ my_action: 'vote', status: 'voting', step: 'voting' }))).toMatchObject({ tone: 'mine', action: 'Voter', line: 'Les propositions sont arrivées !' });
    expect(cardInfo(summary({ my_action: 'draw' })).left).toBeNull();
  });

  it('attente: dit ce qu\'on attend, jamais de compte à rebours inventé', () => {
    const waiting = cardInfo(summary({ recruiting: true, players: 2, max_players: 3 }));
    expect(waiting).toMatchObject({ tone: 'waiting', action: null, left: null });
    expect(waiting.line).toBe('Ton dessin est envoyé. Encore un dessinateur attendu.');
    expect(cardInfo(summary({ recruiting: true, players: 1, max_players: 4 })).line).toContain('Encore 3 dessinateurs attendus');
    expect(cardInfo(summary({ players: 3, max_players: 3 })).line).toBe('Ton dessin est envoyé. En attente des autres dessins.');
    expect(cardInfo(summary({ status: 'voting', step: 'voting' })).line).toContain('autres votes');
    expect(cardInfo(summary({ status: 'lobby', step: 'lobby', position: 0 })).line).toBe('En attente de joueurs (1/3).');
  });

  it('terminées, interrompues, supprimées', () => {
    expect(cardInfo(summary({ status: 'finished' })).line).toBe('Votre BD est née !');
    expect(cardInfo(summary({ status: 'abandoned' })).line).toBe('Partie interrompue.');
    expect(cardInfo(summary({ status: 'expired' })).line).toBe('Les dessins ont été supprimés.');
  });

  it('range les parties en trois sections, par urgence, et ignore le Live', () => {
    const list = [
      summary({ id: 'late', my_action: 'draw', deadline_at: '2026-12-05T20:00:00Z' }),
      summary({ id: 'soon', my_action: 'vote', status: 'voting', deadline_at: '2026-12-05T10:30:00Z' }),
      summary({ id: 'wait' }),
      summary({ id: 'end', status: 'finished' }),
      summary({ id: 'live', mode: 'live', my_action: 'draw' }),
    ];
    const s = asyncSections(list);
    expect(s.mine.map((g) => g.id)).toEqual(['soon', 'late']);
    expect(s.waiting.map((g) => g.id)).toEqual(['wait']);
    expect(s.done.map((g) => g.id)).toEqual(['end']);
  });
});

describe('suppression des dessins', () => {
  const now = Date.parse('2026-12-05T10:00:00Z');
  it('durées lisibles', () => {
    expect(durationText(47 * 3600 + 12 * 60)).toBe('1 j 23 h');
    expect(durationText(5 * 3600 + 7 * 60)).toBe('5 h 07');
    expect(durationText(12 * 60)).toBe('12 min');
    expect(durationText(5)).toBe('1 min');
  });
  it('utilise la vraie date d\'expiration du serveur', () => {
    expect(deletionIn(null, now)).toBeNull();
    expect(deletionIn('2026-12-07T10:00:00Z', now)).toEqual({ soon: false, text: 'Les dessins seront supprimés dans 2 j 0 h.' });
    expect(deletionIn('2026-12-05T12:00:00Z', now)?.soon).toBe(true);
    expect(deletionIn('2026-12-05T09:00:00Z', now)).toEqual({ soon: true, text: 'Les dessins vont être supprimés.' });
  });
});

describe('après l\'envoi d\'un dessin', () => {
  const view = (o: Partial<ImproView> = {}) => ({
    recruiting: true, max_players: 3, deadline_at: null, counts: { players: 2, submitted: 1, voted: 0, proposals: 0 },
    players: [
      { seat: 1, nickname: 'Lou', status: 'active', is_host: false, is_me: true, done: true },
      { seat: 2, nickname: 'Max', status: 'active', is_host: false, is_me: false, done: false },
      { seat: 3, nickname: 'Ex', status: 'left', is_host: false, is_me: false, done: null },
    ],
    ...o,
  }) as ImproView;

  it('montre l\'avancement sans rien dévoiler: dessin envoyé, en cours, place libre', () => {
    expect(seatsOf(view())).toEqual([
      { name: 'Lou', state: 'sent' }, { name: 'Max', state: 'drawing' }, { name: null, state: 'empty' },
    ]);
    expect(seatsOf(view({ recruiting: false }))).toHaveLength(2);
    expect(sentLine(view())).toBe('1 dessin sur 3 envoyé');
    expect(sentLine(view({ counts: { players: 3, submitted: 2, voted: 0, proposals: 0 } }))).toBe('2 dessins sur 3 envoyés');
    expect(sentLine(view({ recruiting: false, counts: { players: 3, submitted: 2, voted: 0, proposals: 0 } }))).toBe('2 dessins sur 3 envoyés');
  });

  it('dit si on cherche encore des dessinateurs ou si on attend les propositions', () => {
    expect(waitingHeadline(view())).toBe('Recherche de dessinateurs');
    expect(waitingHeadline(view({ counts: { players: 3, submitted: 1, voted: 0, proposals: 0 } }))).toBe('En attente des autres propositions');
  });

  it('ne promet que ce que le serveur tient', () => {
    expect(recruitingHint(view())).toContain('la pièce désigne la case survivante');
    expect(recruitingHint(view())).not.toContain('La table est complète');
    const full = recruitingHint(view({ counts: { players: 3, submitted: 2, voted: 0, proposals: 0 } }));
    expect(full).toBe('La table est complète.');
    expect(recruitingHint(view({ deadline_at: 'x', counts: { players: 2, submitted: 2, voted: 0, proposals: 0 } }))).toBe('D’autres peuvent encore rejoindre avant la fin du délai.');
  });
});

describe('découverte du verdict au retour', () => {
  const base = (cases: ImproCase[], mineId: string | null, action: ImproView['my_action'] = 'draw', position = cases.length + 1, total = 4) => ({
    cases,
    my_action: action,
    position,
    total_cases: total,
    proposals: cases.map((c) => ({ id: c.proposal_id, position: c.position, label: 'A', image_path: c.image_path, mine: c.proposal_id === mineId, author: 'Lou', votes: null, selected: true })),
  }) as unknown as Pick<ImproView, 'cases' | 'proposals' | 'my_action' | 'position' | 'total_cases'>;

  it('rien à découvrir: aucun écran intermédiaire', () => {
    expect(discovery(base([], null), 0)).toBeNull();
    expect(discovery(base([caze(1)], null), 1)).toBeNull();
  });

  it('sa propre case a survécu', () => {
    const d = discovery(base([caze(1)], 'p1'), 0)!;
    expect(d).toMatchObject({ title: 'Ta case a survécu !', cta: 'Dessiner la suite', kicker: null, several: null });
  });

  it('une autre case a survécu, et c\'est le pile ou face qui a décidé', () => {
    const coin = { reason: 'two' as const, finalists: ['A', 'B'], rounds: [[1]] as (0 | 1)[][] };
    const d = discovery(base([caze(1, { method: 'coin', coin })], null), 0)!;
    expect(d).toMatchObject({ title: 'Découvre la suite de votre histoire !', kicker: 'La pièce a parlé !' });
  });

  it('un vote ouvert: le bouton mène aux nouvelles propositions', () => {
    expect(discovery(base([caze(1)], null, 'vote'), 0)!.cta).toBe('Découvrir les nouvelles propositions');
  });

  it('dernière case: le bouton propose une fin, sans changer la découverte', () => {
    const d = discovery(base([caze(1), caze(2), caze(3)], null, 'draw', 4, 4), 2)!;
    expect(d).toMatchObject({ finalCase: true, cta: 'Dessiner la fin' });
    expect(discovery(base([caze(1)], null, 'draw', 2, 4), 0)!).toMatchObject({ finalCase: false, cta: 'Dessiner la suite' });
    expect(discovery(base([caze(1), caze(2), caze(3)], null, 'vote', 4, 4), 2)!.finalCase).toBe(false);
  });

  it('plusieurs cases pendant l\'absence: un résumé, pas plusieurs animations', () => {
    const d = discovery(base([caze(1), caze(2), caze(3)], null), 1)!;
    expect(d.fresh.map((c) => c.position)).toEqual([2, 3]);
    expect(d.several).toBe('Pendant ton absence, 2 cases ont été désignées.');
  });

  it('énumère les participants', () => {
    expect(namesLine(['Lou'])).toBe('Lou');
    expect(namesLine(['Lou', 'Max', 'Zoé', 'Max'])).toBe('Lou, Max et Zoé');
    expect(namesLine([])).toBe('');
  });
});

describe('repère local des verdicts découverts', () => {
  beforeEach(() => markSeen('reset', 0));
  it('ne garde que des identifiants et des nombres, et ne recule jamais', () => {
    expect(seenCount('abc')).toBe(0);
    markSeen('abc', 2);
    expect(seenCount('abc')).toBe(2);
    markSeen('abc', 1);
    expect(seenCount('abc')).toBe(2);
    markSeen('abc', 3);
    expect(seenCount('abc')).toBe(3);
  });
});

describe('briefing avant d\'ouvrir l\'éditeur', () => {
  const v = (o: Record<string, unknown> = {}) => ({
    position: 1, total_cases: 4, cases: [], recruiting: true, max_players: 3, deadline_at: null, counts: { players: 1, submitted: 0, voted: 0, proposals: 0 }, ...o,
  }) as unknown as Parameters<typeof drawBrief>[0];

  it('premier dessin: vrai nombre de cases, vraies informations de recrutement, jamais de participant inventé', () => {
    const b = drawBrief(v());
    expect(b).toMatchObject({ kind: 'first', eyebrow: 'MULTI ASYNCHRONE — CASE 1/4' });
    expect(b.lines[1]).toBe('Une seule proposition deviendra la case survivante.');
    expect(b.recruit).toBe('Tu es le premier dessinateur de cette partie. Il reste 2 places : d’autres peuvent rejoindre. Tu peux commencer sans les attendre.');
    expect(drawBrief(v({ counts: { players: 2, submitted: 1, voted: 0, proposals: 0 }, deadline_at: 'x' })).recruit).toContain('2 dessinateurs sont déjà dans la partie. Il reste 1 place : d’autres peuvent rejoindre avant la fin du délai.');
    expect(drawBrief(v({ counts: { players: 3, submitted: 0, voted: 0, proposals: 0 } })).recruit).toContain('La table est complète.');
    expect(drawBrief(v({ recruiting: false })).recruit).toBeNull();
  });

  it('case suivante déjà découverte: contexte compact', () => {
    const b = drawBrief(v({ position: 3, cases: [caze(1), caze(2)] }));
    expect(b).toMatchObject({ kind: 'next', title: 'Case 3 sur 4 à dessiner', recruit: null });
  });

  it('dernière case de la BD collective: plusieurs conclusions possibles, règles de sélection habituelles', () => {
    const b = drawBrief(v({ position: 4, cases: [caze(1), caze(2), caze(3)] }));
    expect(b).toMatchObject({ kind: 'final', title: 'À toi de proposer une fin !' });
    expect(b.lines.join(' ')).toContain('plusieurs dessinateurs peuvent proposer leur conclusion');
    expect(b.lines.join(' ')).not.toContain('pile ou face');
  });
});

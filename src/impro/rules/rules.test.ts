import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COIN_RULES, RULES_CARD_COUNT, boardColumns, humanDuration, openCard, rulesCards, rulesConfig, selectionKind, type RulesConfig } from './cards';
import { RulesDeck } from './RulesDeck';
import { ARROW_ROWS, CLOCK_ROWS, SCENE_H, SCENE_PALETTE, SCENE_W, STORY, artistRows, sceneRows, type SceneName } from './scenes';

const cfg = (o: Partial<RulesConfig> = {}): RulesConfig => ({ totalCases: 4, maxPlayers: 4, drawSeconds: 180, voteSeconds: 60, themeSecret: false, ...o });
const SCENES: SceneName[] = ['start', 'spy', 'loaf', 'sabotage', 'duel', 'peace'];

describe('présentation des règles: contenu', () => {
  it('six cartons dans l’ordre prévu, chacun avec un titre, une ou deux instructions', () => {
    const cards = rulesCards(cfg());
    expect(cards).toHaveLength(RULES_CARD_COUNT);
    expect(cards.map((c) => c.title)).toEqual(['Une seule BD. Plusieurs dessinateurs.', 'Tout commence par un thème.', 'Chacun dessine sa proposition.', 'Quelle direction va prendre l’histoire ?', 'Votez pour la suite !', 'Tout le monde repart de la case survivante.']);
    cards.forEach((c, i) => { expect(c.index).toBe(i); expect(c.lines.length).toBeGreaterThanOrEqual(1); expect(c.lines.length).toBeLessThanOrEqual(2); });
    expect(cards[5]!.outro).toBe('Prêts à dessiner ?');
    expect(cards[4]!.outro).toBe('La case survivante rejoint la BD.');
  });

  it('le carton 5 dépend de la configuration: deux dessinateurs = la pièce décide, sans vote; trois ou plus = vote et règles de départage', () => {
    expect(selectionKind(2)).toBe('coin');
    expect(selectionKind(3)).toBe('vote');
    expect(selectionKind(16)).toBe('vote');
    const two = rulesCards(cfg({ maxPlayers: 2 }))[4]!;
    expect(two.title).toBe('La pièce décide !');
    expect(two.lines.join(' ')).toContain('Deux propositions : pas de vote.');
    expect(two.lines.join(' ')).not.toMatch(/voter/);
    const many = rulesCards(cfg({ maxPlayers: 6, voteSeconds: 45 }))[4]!;
    expect(many.title).toBe('Votez pour la suite !');
    expect(many.lines).toContain('Vous ne pouvez pas voter pour votre propre dessin.');
    expect(many.chips).toEqual(['Vote : 45 s']);
    // Les règles de départage parlent de propositions REÇUES, jamais d'inscrits.
    expect(COIN_RULES.join(' ')).toMatch(/Deux propositions reçues.*sans vote/);
    expect(COIN_RULES.join(' ')).toMatch(/Égalité ou aucun vote/);
    expect(COIN_RULES.join(' ')).toMatch(/Une seule proposition/);
    expect(COIN_RULES.join(' ')).not.toMatch(/inscrit|dessinateurs/);
  });

  it('les réglages réels remplacent les valeurs par défaut (durée, nombre de cases, dessinateurs); thème secret annoncé', () => {
    expect(humanDuration(180)).toBe('3 min');
    expect(humanDuration(90)).toBe('1 min 30 s');
    expect(humanDuration(45)).toBe('45 s');
    expect(humanDuration(3600)).toBe('1 h');
    expect(humanDuration(30)).toBe('30 s');
    const custom = rulesCards(cfg({ drawSeconds: 45, totalCases: 16, maxPlayers: 12, themeSecret: true }));
    expect(custom[2]!.lines[0]).toBe('Vous avez 45 s pour dessiner votre version de la case.');
    expect(custom[0]!.chips).toEqual(['Jusqu’à 12 dessinateurs', '16 cases']);
    expect(custom[5]!.chips).toEqual(['16 cases']);
    expect(custom[1]!.lines).toContain('Le vrai thème sera dévoilé au lancement de la partie.');
    expect(JSON.stringify(custom)).not.toMatch(/3 min|180/);
    expect(rulesCards(cfg())[1]!.lines).toHaveLength(1);
    expect(rulesCards(cfg({ maxPlayers: 2 }))[0]!.chips[0]).toBe('Deux dessinateurs');
  });

  it('formats longs: 32 et 64 cases annoncés comme « Format longue durée »; jamais en dessous de 32', () => {
    for (const n of [32, 64]) expect(rulesCards(cfg({ totalCases: n }))[0]!.chips).toEqual(['Jusqu’à 4 dessinateurs', `${n} cases`, 'Format longue durée']);
    expect(rulesCards(cfg({ totalCases: 16 }))[0]!.chips).not.toContain('Format longue durée');
  });

  it('le thème réel n’est jamais une donnée de la présentation', () => {
    const view = { total_cases: 8, max_players: 4, draw_seconds: 120, vote_seconds: 60, theme_secret: true, theme: 'LE VRAI THEME', host: 'Anim' };
    expect(JSON.stringify(rulesConfig(view))).not.toContain('VRAI');
    expect(JSON.stringify(rulesCards(rulesConfig(view)))).not.toContain('VRAI');
  });

  it('colonnes de la planche: de 2 à 16 cases, jamais plus de huit', () => {
    for (let n = 2; n <= 16; n++) { const c = boardColumns(n); expect(c).toBeGreaterThanOrEqual(1); expect(c).toBeLessThanOrEqual(8); expect(c).toBeLessThanOrEqual(n); }
    expect([4, 8, 16].map(boardColumns)).toEqual([4, 4, 8]);
  });
});

describe('présentation des règles: état affiché (indépendant des phases du jeu)', () => {
  const base = { mode: 'live' as const, step: 'lobby' as const };
  it('un carton n’existe qu’en Live, au lobby, avec un indice valide', () => {
    expect(openCard({ ...base, rules_card: 0 })).toBe(0);
    expect(openCard({ ...base, rules_card: 5 })).toBe(5);
    expect(openCard({ ...base, rules_card: null })).toBeNull();
    expect(openCard({ ...base })).toBeNull();
    expect(openCard({ ...base, rules_card: 6 })).toBeNull();
    expect(openCard({ ...base, rules_card: -1 })).toBeNull();
    expect(openCard({ mode: 'async', step: 'lobby', rules_card: 2 })).toBeNull();
    for (const step of ['drawing', 'reveal', 'voting', 'result_hidden', 'result', 'finished', 'abandoned', 'expired'] as const) expect(openCard({ mode: 'live', step, rules_card: 2 })).toBeNull();
  });
});

describe('présentation des règles: illustrations', () => {
  it('chaque scène est une grille 40 × 30 qui n’utilise que la palette; les scènes sont toutes différentes', () => {
    const seen = new Set<string>();
    for (const name of SCENES) {
      const rows = sceneRows(name);
      expect(rows).toHaveLength(SCENE_H);
      for (const r of rows) { expect(r).toHaveLength(SCENE_W); for (const ch of r) expect(SCENE_PALETTE[ch], `${name}: « ${ch} »`).toBeTruthy(); }
      seen.add(rows.join(''));
    }
    expect(seen.size).toBe(SCENES.length);
    expect(STORY.every((s) => SCENES.includes(s))).toBe(true);
  });

  it('dessinateurs, horloge et flèche: grilles rectangulaires dans la palette', () => {
    for (const rows of [artistRows('r'), artistRows('u'), CLOCK_ROWS, ARROW_ROWS]) {
      expect(new Set(rows.map((r) => r.length)).size).toBe(1);
      for (const r of rows) for (const ch of r) if (ch !== '.') expect(SCENE_PALETTE[ch]).toBeTruthy();
    }
    expect(artistRows('r').join('')).not.toBe(artistRows('u').join(''));
  });
});

describe('présentation des règles: rendu', () => {
  const html = (card: number, c = cfg(), variant: 'display' | 'player' | 'preview' = 'display') => renderToStaticMarkup(createElement(RulesDeck, { card, cfg: c, variant }));

  it('chaque carton affiche son titre, sa progression « n/6 » et aucune commande (lecture seule)', () => {
    const titles = rulesCards(cfg()).map((c) => c.title);
    for (let i = 0; i < RULES_CARD_COUNT; i++) {
      const out = html(i);
      expect(out).toContain(`data-card="${i}"`);
      expect(out).toContain(`${i + 1}/${RULES_CARD_COUNT}`);
      expect(out).toContain(titles[i]!);
      expect(out).not.toMatch(/<button|<a /);
    }
  });

  it('la planche du dernier carton compte autant de cases que la partie', () => {
    for (const n of [2, 4, 8, 16]) expect(html(5, cfg({ totalCases: n })).match(/class="rd-slot /g)).toHaveLength(n);
  });

  it('carton 5: la variante suit la configuration (pièce à deux, vote ensuite)', () => {
    expect(html(4, cfg({ maxPlayers: 2 }))).toContain('rd-art--coin');
    expect(html(4, cfg({ maxPlayers: 2 }))).not.toContain('rd-art--vote');
    expect(html(4, cfg({ maxPlayers: 5 }))).toContain('rd-art--vote');
    expect(html(4, cfg({ maxPlayers: 5 }))).toContain('Deux propositions reçues');
  });

  it('quatre variantes de mise en page selon l’écran; propositions fictives clairement marquées comme exemples', () => {
    expect(html(0, cfg(), 'display')).toContain('rd-wrap--display');
    expect(html(0, cfg(), 'preview')).toContain('rd-wrap--preview');
    expect(html(0, cfg(), 'player')).toContain('rd-wrap--tall');
    expect(html(1)).toContain('Exemple de thème');
    expect(html(3)).toContain('(exemple)');
  });
});

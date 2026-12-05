/**
 * Moteur du mode Solo: fonctions pures, sans React, sans réseau, sans stockage. Une partie vit uniquement en mémoire.
 * `D` est le contenu d'un dessin validé (opaque pour le moteur). Toute action illégale lève une `SoloError`: l'état n'est jamais
 * modifié sur place, chaque action renvoie un nouvel état.
 *
 * Étapes: draw_intro → [constraints → draw_a → draw_b → flip → verdict]* → draw_final → done (ou abandoned à tout moment).
 * Pile = proposition A, Face = proposition B.
 */
import { drawConstraints, type Constraint } from './constraints';
import { soloFormat, type SoloFormat } from './config';
import type { Rng } from './random';
import { pickTheme } from './themes';

export type Side = 'pile' | 'face';
export type SoloPhase = 'draw_intro' | 'constraints' | 'draw_a' | 'draw_b' | 'flip' | 'verdict' | 'draw_final' | 'done' | 'abandoned';

export type SoloErrorCode = 'ILLEGAL_PHASE' | 'NO_JOKER' | 'JOKER_ALREADY_USED' | 'GAME_OVER';

export class SoloError extends Error {
  constructor(readonly code: SoloErrorCode) {
    super(code);
  }
}

/** Les deux propositions d'une case intermédiaire. */
export interface SoloStep<D> {
  constraints: readonly [Constraint, Constraint];
  /** Identifiants de ces contraintes déjà rencontrés plus tôt dans la partie (réplique du Rédacteur en chef seulement). */
  repeated: readonly string[];
  pile: D | null;
  face: D | null;
  /** Résultat de la pièce, tiré une seule fois. */
  flip: Side | null;
  /** Case survivante: le résultat de la pièce, inversé si un Joker a été utilisé. */
  winner: Side | null;
  jokerUsed: boolean;
}

export interface SoloGame<D> {
  readonly format: SoloFormat;
  readonly theme: string;
  readonly phase: SoloPhase;
  /** Case en cours de construction (1 à `format.cases`). */
  readonly position: number;
  /** Cases survivantes, dans l'ordre narratif. */
  readonly survivors: readonly D[];
  readonly step: SoloStep<D> | null;
  readonly jokersLeft: number;
  /** Dessins validés depuis le début (et pile ou face lancés), pour la progression. */
  readonly drawings: number;
  readonly flips: number;
  /** Contraintes déjà rencontrées, en mémoire vive: sert à repérer les répétitions, n'influence jamais le tirage. */
  readonly seen: readonly string[];
}

export const isOver = (g: Pick<SoloGame<unknown>, 'phase'>) => g.phase === 'done' || g.phase === 'abandoned';

export function newSoloGame<D>(cases: number, rng: Rng, theme?: string): SoloGame<D> {
  const format = soloFormat(cases);
  return {
    format,
    theme: theme ?? pickTheme(rng),
    phase: 'draw_intro',
    position: 1,
    survivors: [],
    step: null,
    jokersLeft: format.jokers,
    drawings: 0,
    flips: 0,
    seen: [],
  };
}

function guard<D>(g: SoloGame<D>, ...allowed: SoloPhase[]): void {
  if (isOver(g)) throw new SoloError('GAME_OVER');
  if (!allowed.includes(g.phase)) throw new SoloError('ILLEGAL_PHASE');
}

/** Prépare la case suivante: dernière case libre, ou deux contraintes différentes à présenter avant de dessiner. */
function openCase<D>(g: SoloGame<D>, rng: Rng): SoloGame<D> {
  if (g.position >= g.format.cases) return { ...g, phase: 'draw_final', step: null };
  const pair = drawConstraints(rng, g.position, g.format.cases);
  const repeated = pair.map((k) => k.id).filter((id) => g.seen.includes(id));
  return {
    ...g,
    phase: 'constraints',
    step: { constraints: pair, repeated, pile: null, face: null, flip: null, winner: null, jokerUsed: false },
    seen: [...g.seen, ...pair.map((k) => k.id)],
  };
}

/** Valide le dessin de l'étape en cours: il est définitif (aucune action ne peut le remplacer ou le rouvrir). */
export function submitDrawing<D>(g: SoloGame<D>, drawing: D, rng: Rng): SoloGame<D> {
  guard(g, 'draw_intro', 'draw_a', 'draw_b', 'draw_final');
  const drawings = g.drawings + 1;
  switch (g.phase) {
    case 'draw_intro':
      return openCase({ ...g, drawings, survivors: [drawing], position: 2 }, rng);
    case 'draw_a':
      return { ...g, drawings, phase: 'draw_b', step: { ...g.step!, pile: drawing } };
    case 'draw_b':
      return { ...g, drawings, phase: 'flip', step: { ...g.step!, face: drawing } };
    default:
      return { ...g, drawings, phase: 'done', survivors: [...g.survivors, drawing], position: g.format.cases };
  }
}

/** Les deux contraintes ont été lues: on ouvre l'éditeur de la proposition A (Pile). */
export function beginDrawing<D>(g: SoloGame<D>): SoloGame<D> {
  guard(g, 'constraints');
  return { ...g, phase: 'draw_a' };
}

/** Lance la pièce: possible une seule fois par case, et seulement quand les deux propositions sont validées. */
export function flipCoin<D>(g: SoloGame<D>, rng: Rng): SoloGame<D> {
  guard(g, 'flip');
  const side: Side = rng() < 0.5 ? 'pile' : 'face';
  return { ...g, phase: 'verdict', flips: g.flips + 1, step: { ...g.step!, flip: side, winner: side } };
}

export const canUseJoker = (g: SoloGame<unknown>) => g.phase === 'verdict' && g.jokersLeft > 0 && !g.step?.jokerUsed;

/** Inverse le verdict (jamais de nouveau tirage). Un seul Joker par verdict, jamais renouvelé. */
export function spendJoker<D>(g: SoloGame<D>): SoloGame<D> {
  guard(g, 'verdict');
  if (g.step!.jokerUsed) throw new SoloError('JOKER_ALREADY_USED');
  if (g.jokersLeft <= 0) throw new SoloError('NO_JOKER');
  const winner: Side = g.step!.winner === 'pile' ? 'face' : 'pile';
  return { ...g, jokersLeft: g.jokersLeft - 1, step: { ...g.step!, winner, jokerUsed: true } };
}

/** Confirme le verdict (définitif): la case survivante rejoint la BD, la proposition perdante est supprimée de l'état. */
export function acceptVerdict<D>(g: SoloGame<D>, rng: Rng): SoloGame<D> {
  guard(g, 'verdict');
  const kept = g.step!.winner === 'pile' ? g.step!.pile! : g.step!.face!;
  return openCase({ ...g, survivors: [...g.survivors, kept], position: g.position + 1, step: null }, rng);
}

/** Abandon: la partie ne contient plus aucune donnée. */
export function abandonGame<D>(g: SoloGame<D>): SoloGame<D> {
  if (isOver(g)) throw new SoloError('GAME_OVER');
  return { ...g, theme: '', phase: 'abandoned', survivors: [], step: null, jokersLeft: 0, seen: [] };
}

/** La BD finale, dans l'ordre narratif. */
export function finalComic<D>(g: SoloGame<D>): readonly D[] {
  if (g.phase !== 'done') throw new SoloError('ILLEGAL_PHASE');
  return g.survivors;
}

/** Tous les dessins que l'état référence encore (pour les libérer en fin de partie). */
export function heldDrawings<D>(g: SoloGame<D>): D[] {
  const s = g.step;
  return [...g.survivors, ...(s ? [s.pile, s.face] : [])].filter((d): d is D => d !== null);
}

export const sideLabel = (s: Side) => (s === 'pile' ? 'Pile' : 'Face');
export const letterOf = (s: Side) => (s === 'pile' ? 'A' : 'B');

/** Paroles du Rédacteur en chef: courtes, directes, un peu autoritaires, jamais insultantes. */
export const CHIEF = {
  theme: 'Voilà ton thème. À toi de jouer !',
  constraints: 'Deux propositions. Deux idées différentes !',
  keepOne: 'Je n’en garderai qu’une.',
  flipped: 'La pièce a parlé !',
  kept: 'C’est celle-ci qui reste. Débrouille-toi avec ça.',
  jokered: 'Quoi ? Tu contestes mon verdict ? Soit… il est inversé, et définitif.',
  last: 'Dernière case. Trouve-moi une bonne fin !',
  /** Quand une contrainte déjà rencontrée revient. */
  again: ['Encore cette contrainte ? Renouvelle-toi !', 'Je me répète, mais pas toi, j’espère.', 'Trouve-moi une autre idée cette fois.', 'La pioche a parlé. Débrouille-toi !', 'Voyons ce que tu vas en faire cette fois-ci.'] as const,
  done: 'Voilà une BD. Pas mal, pour quelqu’un qui travaille seul.',
} as const;

/** Réplique de répétition: choisie d'après la case, sans toucher au générateur aléatoire. */
export const againLine = (position: number) => CHIEF.again[position % CHIEF.again.length]!;

import { soloFormat } from './config';

/** Hypothèses de l'estimation Solo (à ajuster d'après les retours de bêta-test); ce n'est jamais une limite de temps. */
export const SOLO_ESTIMATE = {
  /** Secondes par dessin, préparation comprise: de 2 à 3 minutes. */
  drawLowSeconds: 120,
  drawHighSeconds: 180,
  /** Secondes par sélection intermédiaire (pile ou face, éventuel Joker). */
  flipSeconds: 30,
} as const;

export interface SoloEstimate {
  cases: number;
  drawings: number;
  flips: number;
  jokers: number;
  lowSeconds: number;
  highSeconds: number;
}

/** BD de N cases: 2N − 2 dessins et N − 2 pile ou face; durée = dessins × (120 à 180 s) + pile ou face × 30 s. */
export function soloEstimate(cases: number): SoloEstimate {
  const f = soloFormat(cases);
  const { drawLowSeconds, drawHighSeconds, flipSeconds } = SOLO_ESTIMATE;
  return {
    cases: f.cases,
    drawings: f.drawings,
    flips: f.flips,
    jokers: f.jokers,
    lowSeconds: f.drawings * drawLowSeconds + f.flips * flipSeconds,
    highSeconds: f.drawings * drawHighSeconds + f.flips * flipSeconds,
  };
}

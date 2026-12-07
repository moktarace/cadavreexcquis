/** Hypothèses de l'estimation Multi (à ajuster d'après les retours de bêta-test). */
export const MULTI_ESTIMATE = {
  /** Révélation, échanges et sélection de la case survivante: de 1 à 2 minutes par case. */
  talkLowSeconds: 60,
  talkHighSeconds: 120,
} as const;

export interface MultiEstimateInput {
  totalCases: number;
  maxPlayers: number;
  drawSeconds: number;
  voteSeconds: number;
}

export interface MultiEstimate {
  lowSeconds: number;
  highSeconds: number;
  /** Trois dessinateurs ou plus: un vote par case (suppose assez de propositions). Deux: pile ou face, aucun temps de vote. */
  withVote: boolean;
}

/** N × (dessin + vote + échanges) à trois dessinateurs ou plus; N × (dessin + échanges) à deux. Hors pauses, attente et présentation des règles. */
export function multiEstimate(c: MultiEstimateInput): MultiEstimate {
  const withVote = c.maxPlayers >= 3;
  const base = c.drawSeconds + (withVote ? c.voteSeconds : 0);
  return { withVote, lowSeconds: c.totalCases * (base + MULTI_ESTIMATE.talkLowSeconds), highSeconds: c.totalCases * (base + MULTI_ESTIMATE.talkHighSeconds) };
}

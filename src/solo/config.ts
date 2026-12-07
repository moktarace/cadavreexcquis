/** Formats du mode Solo: seule source de vérité (aucun serveur, aucune règle distante). */
export interface SoloFormat {
  /** Cases de la BD finale. */
  cases: number;
  /** Dessins à réaliser en tout (première et dernière cases libres, deux propositions entre les deux). */
  drawings: number;
  /** Pile ou face: un par case intermédiaire. */
  flips: number;
  /** Jokers disponibles dès le début, jamais renouvelés. */
  jokers: number;
}

export const SOLO_FORMATS: readonly SoloFormat[] = [
  { cases: 4, drawings: 6, flips: 2, jokers: 0 },
  { cases: 6, drawings: 10, flips: 4, jokers: 1 },
  { cases: 8, drawings: 14, flips: 6, jokers: 1 },
  { cases: 16, drawings: 30, flips: 14, jokers: 2 },
  { cases: 32, drawings: 62, flips: 30, jokers: 4 },
  { cases: 64, drawings: 126, flips: 62, jokers: 8 },
];

export const DEFAULT_SOLO_CASES = 4;

export function soloFormat(cases: number | null | undefined): SoloFormat {
  return SOLO_FORMATS.find((f) => f.cases === cases) ?? SOLO_FORMATS[0]!;
}

export function describeFormat(f: SoloFormat): string {
  const jokers = f.jokers ? ` · ${f.jokers} Joker${f.jokers > 1 ? 's' : ''}` : '';
  return `${f.cases} cases · ${f.drawings} dessins · ${f.flips} pile ou face${jokers}`;
}

/** Colonnes de la progression: une seule rangée jusqu'à 8 cases, deux rangées de 8 pour 16. */
export const boardColumns = (total: number) => Math.min(8, Math.max(1, total));

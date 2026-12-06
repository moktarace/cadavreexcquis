import type { SoloGame, SoloPhase } from './engine';

/** Étapes de dessin qui s'ouvrent par un briefing (états de présentation: le moteur n'en sait rien). */
export type BriefingKind = 'intro' | 'pile' | 'face' | 'final';

const KINDS: Partial<Record<SoloPhase, BriefingKind>> = { draw_intro: 'intro', draw_a: 'pile', draw_b: 'face', draw_final: 'final' };

export const briefingKind = (g: Pick<SoloGame<unknown>, 'phase'>): BriefingKind | null => KINDS[g.phase] ?? null;

/**
 * Identifiant de l'étape de dessin en cours (type + case): la confirmation « Je suis prêt ! » ne vaut que pour lui, jamais pour une autre
 * proposition ni une autre case. Nul quand l'étape ne s'ouvre pas sur un éditeur.
 */
export function stepId(g: Pick<SoloGame<unknown>, 'phase' | 'position'>): string | null {
  const kind = briefingKind(g);
  return kind === null ? null : kind === 'intro' || kind === 'final' ? kind : `${kind}${g.position}`;
}

export const BRIEFING = {
  intro: {
    chief: 'Je t’ai trouvé un sujet. Voyons ce que tu vas en faire !',
    name: 'L’introduction',
    lines: ['Présente tes personnages et pose les bases de ton histoire.', 'Aucune contrainte : tu es libre !'],
  },
  pile: ['Voilà ta première direction.', 'Une idée, un trait, et on voit.'],
  /** Même histoire, nouvelle direction: variées d'après la case, sans toucher au générateur aléatoire. */
  face: ['Bien. Maintenant, propose-moi une autre version !', 'Même histoire, nouvelle direction !', 'Voyons ce que tu peux imaginer d’autre.'],
  final: {
    chief: 'Dernière case ! Cette fois, la pièce ne décidera pas à ta place. Trouve-moi une bonne fin !',
    title: 'À toi de conclure !',
    points: ['Une seule proposition', 'Aucune contrainte supplémentaire', 'Aucun pile ou face'],
  },
} as const;

export const pileLine = (position: number) => BRIEFING.pile[position % BRIEFING.pile.length]!;
export const faceLine = (position: number) => BRIEFING.face[position % BRIEFING.face.length]!;

export const caseOf = (g: Pick<SoloGame<unknown>, 'position' | 'format'>) => `Case ${g.position}/${g.format.cases}`;

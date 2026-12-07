import type { Mood } from '../../solo/art';
import { COMPACT_ABOVE, isLongFormat } from '../long';
import type { ImproView } from '../types';

/** Six cartons, de 0 à 5: l'état de présentation côté serveur (`impro_games.rules_card`). */
export const RULES_CARD_COUNT = 6;

export type RulesCardKey = 'welcome' | 'theme' | 'draw' | 'debate' | 'select' | 'repeat';

/** Ce que la présentation lit de la partie (réglages seulement: jamais le thème, jamais un dessin, jamais un résultat). */
export interface RulesConfig {
  totalCases: number;
  maxPlayers: number;
  drawSeconds: number;
  voteSeconds: number;
  themeSecret: boolean;
}

export const rulesConfig = (v: Pick<ImproView, 'total_cases' | 'max_players' | 'draw_seconds' | 'vote_seconds' | 'theme_secret'>): RulesConfig => ({
  totalCases: v.total_cases,
  maxPlayers: v.max_players,
  drawSeconds: v.draw_seconds,
  voteSeconds: v.vote_seconds,
  themeSecret: v.theme_secret,
});

/** Le carton à afficher d'après la vue du serveur, ou null quand aucune présentation n'est ouverte (ancien serveur compris). */
export const openCard = (v: Pick<ImproView, 'mode' | 'step'> & { rules_card?: number | null }): number | null =>
  v.mode === 'live' && v.step === 'lobby' && typeof v.rules_card === 'number' && v.rules_card >= 0 && v.rules_card < RULES_CARD_COUNT ? v.rules_card : null;

/** 180 → « 3 min », 90 → « 1 min 30 s », 45 → « 45 s », 3600 → « 1 h ». */
export function humanDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const parts = [Math.floor(s / 3600) && `${Math.floor(s / 3600)} h`, Math.floor((s % 3600) / 60) && `${Math.floor((s % 3600) / 60)} min`, s % 60 && `${s % 60} s`].filter(Boolean);
  return parts.length ? parts.join(' ') : '0 s';
}

/** Deux dessinateurs seulement: jamais de vote, la pièce décide. Sinon, le vote (la pièce ne servant que de départage). */
export const selectionKind = (maxPlayers: number): 'coin' | 'vote' => (maxPlayers <= 2 ? 'coin' : 'vote');

export interface RulesCard {
  index: number;
  key: RulesCardKey;
  /** Petit titre au-dessus. */
  kicker: string;
  title: string;
  /** Une ou deux instructions courtes. */
  lines: string[];
  /** Phrase de conclusion mise en avant sous l'illustration. */
  outro?: string;
  chief: Mood;
  /** Pastilles de réglages réels (carton 1) ou d'exemple. */
  chips: string[];
}

/** Les six cartons, textes adaptés aux réglages réels de la partie. */
export function rulesCards(c: RulesConfig): RulesCard[] {
  const coin = selectionKind(c.maxPlayers) === 'coin';
  return [
    {
      index: 0, key: 'welcome', kicker: 'Bienvenue dans Cases Impro !', title: 'Une seule BD. Plusieurs dessinateurs.',
      lines: ['Vous allez improviser une histoire ensemble, case après case.'], chief: 'pleased',
      chips: [c.maxPlayers === 2 ? 'Deux dessinateurs' : `Jusqu’à ${c.maxPlayers} dessinateurs`, `${c.totalCases} cases`, ...(isLongFormat(c.totalCases) ? ['Format longue durée'] : [])],
    },
    {
      index: 1, key: 'theme', kicker: 'Un thème commun', title: 'Tout commence par un thème.',
      lines: ['Tout le monde part du même thème. À vous d’imaginer le début de l’histoire !', ...(c.themeSecret ? ['Le vrai thème sera dévoilé au lancement de la partie.'] : [])],
      chief: 'neutral', chips: ['Exemple'],
    },
    {
      index: 2, key: 'draw', kicker: 'À vos crayons !', title: 'Chacun dessine sa proposition.',
      lines: [`Vous avez ${humanDuration(c.drawSeconds)} pour dessiner votre version de la case.`, 'Les dessins restent secrets jusqu’à leur révélation.'],
      chief: 'stern', chips: ['Même case, en même temps'],
    },
    {
      index: 3, key: 'debate', kicker: 'Découvrez et débattez !', title: 'Quelle direction va prendre l’histoire ?',
      lines: ['Les propositions sont révélées anonymement.', 'Découvrez-les ensemble et discutez des différentes suites possibles.'],
      chief: 'surprised', chips: [],
    },
    coin
      ? {
          index: 4, key: 'select', kicker: 'Une seule case survivra !', title: 'La pièce décide !',
          lines: ['Deux propositions : pas de vote. Un pile ou face désigne la case survivante.'],
          outro: 'La case survivante rejoint la BD.', chief: 'mocking', chips: [],
        }
      : {
          index: 4, key: 'select', kicker: 'Une seule case survivra !', title: 'Votez pour la suite !',
          lines: ['Votez pour la proposition que vous souhaitez voir rejoindre l’histoire.', 'Vous ne pouvez pas voter pour votre propre dessin.'],
          outro: 'La case survivante rejoint la BD.', chief: 'mocking', chips: [`Vote : ${humanDuration(c.voteSeconds)}`],
        },
    {
      index: 5, key: 'repeat', kicker: 'Et on recommence !', title: 'Tout le monde repart de la case survivante.',
      lines: ['Dessinez, découvrez, débattez et sélectionnez une nouvelle case.', 'Répétez jusqu’à obtenir votre BD complète.'],
      outro: 'Prêts à dessiner ?', chief: 'pleased', chips: [`${c.totalCases} cases`],
    },
  ];
}

/** Les règles de départage rappelées au carton du vote: elles dépendent des propositions REÇUES, pas des inscrits. */
export const COIN_RULES = [
  'Deux propositions reçues : pile ou face, sans vote.',
  'Égalité ou aucun vote : pile ou face entre les ex æquo.',
  'Une seule proposition : elle est retenue d’office.',
] as const;

/** Emplacements montrés dans la planche d'exemple: tous jusqu'à 16 cases; au-delà (32 et 64), un aperçu de huit emplacements dont le dernier est la dernière case. */
export const boardSlots = (total: number): number[] => (total <= COMPACT_ABOVE ? Array.from({ length: total }, (_, k) => k) : [0, 1, 2, 3, 4, 5, 6, total - 1]);

/** Disposition de la planche d'exemple: de 2 à 16 cases, jamais plus de 8 colonnes. */
export function boardColumns(total: number): number {
  return total <= 4 ? total : total <= 8 ? 4 : total <= COMPACT_ABOVE ? 8 : 4;
}

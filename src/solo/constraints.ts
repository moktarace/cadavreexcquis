/**
 * Banque des contraintes narratives du Rédacteur en chef (mode Solo).
 *
 * Provenance: ces 50 consignes sont ORIGINALES. L'ancienne banque de Survivor (src/survivor/constraints.ts, commit 46596b5) était la
 * traduction de la table « demandes déraisonnables de l'éditeur » de Manga Relay: ses formulations ne sont pas libres de droits
 * établis, elles n'ont donc pas été reprises. Seuls les principes d'improvisation narrative sont communs (un personnage, un objet,
 * un secret, un obstacle…). Aucune difficulté, aucune récompense, aucune vérification: le joueur respecte volontairement la règle.
 */
import type { Rng } from './random';
import { pick } from './random';

export type Family = 'personnage' | 'emotion' | 'evenement' | 'objet' | 'relation' | 'temporalite' | 'mise_en_scene' | 'rebondissement' | 'revelation';

export interface Constraint {
  id: string;
  family: Family;
  text: string;
  /** Progression minimale dans l'histoire (0 = case 1, 1 = dernière case) à partir de laquelle elle a du sens. */
  from?: number;
  /** Progression maximale: au-delà, elle compliquerait trop la conclusion. */
  to?: number;
}

const c = (id: string, family: Family, text: string, range: { from?: number; to?: number } = {}): Constraint => ({ id, family, text, ...range });

export const CONSTRAINTS: readonly Constraint[] = [
  c('introduis-personnage', 'personnage', 'Introduis un nouveau personnage.', { to: 0.7 }),
  c('change-apparence', 'personnage', 'Change l’apparence d’un personnage.'),
  c('retour-personnage', 'personnage', 'Fais revenir un personnage déjà vu, mais dans un état différent.', { from: 0.4 }),
  c('agit-autrement', 'personnage', 'Fais agir un personnage de façon inattendue pour lui.'),
  c('face-a-face', 'personnage', 'Mets un personnage face à quelqu’un qu’il voulait éviter.'),
  c('en-retard', 'personnage', 'Fais arriver quelqu’un en retard et tout essoufflé.', { to: 0.8 }),

  c('emotion-evolue', 'emotion', 'Fais évoluer l’émotion du personnage.'),
  c('fou-rire', 'emotion', 'Fais éclater de rire un personnage.'),
  c('mal-a-l-aise', 'emotion', 'Mets un personnage terriblement mal à l’aise.'),
  c('peur', 'emotion', 'Fais très peur à un personnage.'),
  c('moment-tendre', 'emotion', 'Fais naître un moment tendre.'),
  c('colere-cachee', 'emotion', 'Montre un personnage furieux qui essaie de le cacher.'),

  c('evenement-inattendu', 'evenement', 'Provoque un événement inattendu.'),
  c('casse', 'evenement', 'Fais tomber, renverser ou casser quelque chose.'),
  c('panne', 'evenement', 'Provoque une panne ou un accident qui change tout.'),
  c('meteo', 'evenement', 'Change brusquement la météo.'),
  c('on-frappe', 'evenement', 'Fais frapper quelqu’un à la porte.', { to: 0.8 }),
  c('poursuite', 'evenement', 'Lance une course-poursuite.'),

  c('objet-mysterieux', 'objet', 'Fais apparaître un objet mystérieux.'),
  c('objet-detourne', 'objet', 'Utilise un objet ordinaire pour un tout autre usage.'),
  c('objet-perdu', 'objet', 'Fais perdre un objet important.'),
  c('cadeau', 'objet', 'Fais trouver ou offrir un cadeau.'),
  c('objet-geant', 'objet', 'Introduis un objet beaucoup trop grand ou beaucoup trop petit.'),

  c('malentendu', 'relation', 'Introduis un malentendu.'),
  c('dispute', 'relation', 'Fais se disputer deux personnages.'),
  c('reconciliation', 'relation', 'Fais se réconcilier deux personnages.', { from: 0.4 }),
  c('demande-aide', 'relation', 'Fais demander de l’aide à un personnage.'),
  c('promesse', 'relation', 'Fais faire une promesse à un personnage.'),
  c('mensonge', 'relation', 'Fais mentir un personnage, et que ça se voie.'),

  c('temps-passe', 'temporalite', 'Fais passer beaucoup de temps.'),
  c('souvenir', 'temporalite', 'Montre un souvenir ou un retour en arrière.', { from: 0.4 }),
  c('derniere-minute', 'temporalite', 'Place la scène à la toute dernière minute.'),
  c('lendemain', 'temporalite', 'Saute au lendemain.'),
  c('compte-a-rebours', 'temporalite', 'Lance un compte à rebours.', { to: 0.8 }),

  c('point-de-vue', 'mise_en_scene', 'Change de point de vue.'),
  c('nouveau-lieu', 'mise_en_scene', 'Change complètement de lieu.'),
  c('nuit', 'mise_en_scene', 'Place la scène de nuit.'),
  c('sans-un-mot', 'mise_en_scene', 'Raconte la case sans un mot, par les seuls gestes.'),
  c('gros-plan', 'mise_en_scene', 'Cadre très serré sur un détail qui compte.'),
  c('vue-animal', 'mise_en_scene', 'Montre la scène du point de vue d’un animal ou d’un objet.'),

  c('obstacle', 'rebondissement', 'Introduis un obstacle.'),
  c('decision', 'rebondissement', 'Fais prendre une décision importante au personnage.'),
  c('renversement', 'rebondissement', 'Renverse la situation.', { from: 0.4 }),
  c('plan-rate', 'rebondissement', 'Fais échouer le plan prévu.'),
  c('mauvaise-idee', 'rebondissement', 'Mets en pratique une très mauvaise idée.'),

  c('secret', 'revelation', 'Révèle un secret.'),
  c('indice', 'revelation', 'Fais comprendre quelque chose grâce à un indice.'),
  c('derriere', 'revelation', 'Montre ce qui se cache derrière quelque chose.'),
  c('identite', 'revelation', 'Révèle que quelqu’un n’est pas celui qu’on croit.', { from: 0.4 }),
  c('message', 'revelation', 'Fais arriver un message mystérieux.'),
];

/** Paires de familles différentes mais trop proches pour figurer dans une même case. */
const CLASHES: ReadonlyArray<readonly [string, string]> = [
  ['objet-mysterieux', 'message'],
  ['obstacle', 'panne'],
  ['obstacle', 'plan-rate'],
  ['decision', 'mauvaise-idee'],
  ['secret', 'identite'],
  ['peur', 'poursuite'],
  ['renversement', 'plan-rate'],
];

export const clashes = (a: string, b: string) => CLASHES.some(([x, y]) => (x === a && y === b) || (x === b && y === a));

export interface DrawHistory {
  /** Identifiants déjà proposés dans cette partie. */
  used: readonly string[];
  /** Familles de la case précédente: on évite d'y revenir tout de suite. */
  lastFamilies: readonly Family[];
}

/** Progression narrative d'une case intermédiaire: 0 = première case, 1 = dernière. */
export const progressOf = (position: number, total: number) => (total <= 1 ? 0 : (position - 1) / (total - 1));

const fits = (k: Constraint, progress: number) => (k.from === undefined || progress >= k.from) && (k.to === undefined || progress <= k.to);

/**
 * Tire deux contraintes DISTINCTES pour la case `position` d'une BD de `total` cases, avant que le joueur ne dessine.
 * Priorité décroissante: jamais déjà proposées, familles différentes entre elles, familles différentes de la case précédente,
 * pas de contraintes proches. Si la banque ne le permet plus, les critères sont relâchés dans cet ordre (jamais l'identité des deux).
 */
export function drawConstraints(rng: Rng, position: number, total: number, history: DrawHistory): readonly [Constraint, Constraint] {
  const progress = progressOf(position, total);
  const eligible = CONSTRAINTS.filter((k) => fits(k, progress));
  const fresh = eligible.filter((k) => !history.used.includes(k.id));
  const pool = fresh.length >= 2 ? fresh : eligible;
  const newFamily = pool.filter((k) => !history.lastFamilies.includes(k.family));
  const first = pick(rng, newFamily.length ? newFamily : pool);
  const others = pool.filter((k) => k.id !== first.id);
  const ranked = [
    others.filter((k) => k.family !== first.family && !clashes(k.id, first.id) && !history.lastFamilies.includes(k.family)),
    others.filter((k) => k.family !== first.family && !clashes(k.id, first.id)),
    others.filter((k) => k.family !== first.family),
    others,
  ];
  const second = pick(rng, ranked.find((list) => list.length)!);
  return [first, second];
}

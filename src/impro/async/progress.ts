import { COIN_TEXTS, listSecondsLeft } from '../steps';
import type { ImproCase, ImproSummary, ImproView } from '../types';

/** Nombre de cases survivantes déjà désignées pour cette partie (d'après le résumé, sans rien télécharger). */
export function resolvedCount(g: Pick<ImproSummary, 'status' | 'position' | 'total_cases'>): number {
  if (g.status === 'finished') return g.total_cases;
  if (g.status === 'lobby') return 0;
  return Math.max(0, g.position - 1);
}

/** Un verdict que le joueur n'a pas encore découvert sur cet appareil (repère local: identifiants et nombres seulement). */
export const hasNewResult = (g: Pick<ImproSummary, 'mode' | 'status' | 'position' | 'total_cases'>, seen: number) =>
  g.mode === 'async' && g.status !== 'expired' && resolvedCount(g) > seen;

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** « 2 j 4 h », « 5 h 07 », « 12 min »: durée avant une suppression, lisible d'un coup d'œil. */
export function durationText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 86_400) return `${Math.floor(s / 86_400)} j ${Math.floor((s % 86_400) / 3600)} h`;
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.max(1, Math.ceil(s / 60))} min`;
}

/** Date d'expiration calculée par le serveur: « dans 47 h 12 », ou null si aucune. */
export function deletionIn(expiresAt: string | null, now = Date.now()): { soon: boolean; text: string } | null {
  if (!expiresAt) return null;
  const left = (Date.parse(expiresAt) - now) / 1000;
  if (left <= 0) return { soon: true, text: 'Les dessins vont être supprimés.' };
  return { soon: left < 6 * 3600, text: `Les dessins seront supprimés dans ${durationText(left)}.` };
}

export type CardTone = 'mine' | 'waiting' | 'done';

export interface CardInfo {
  tone: CardTone;
  /** Bouton d'action (parties où c'est à moi de jouer); nul sinon. */
  action: string | null;
  /** Ce qui se passe, en une phrase. */
  line: string;
  /** Temps restant avant l'échéance (secondes), seulement s'il existe une vraie échéance. */
  left: number | null;
}

/** Ce que dit la carte d'une partie asynchrone dans « Mes parties »: toujours l'état réel, jamais un compte à rebours inventé. */
export function cardInfo(g: ImproSummary): CardInfo {
  const left = listSecondsLeft(g);
  if (g.status === 'finished') return { tone: 'done', action: null, line: 'Votre BD est née !', left: null };
  if (g.status === 'abandoned') return { tone: 'done', action: null, line: 'Partie interrompue.', left: null };
  if (g.status === 'expired') return { tone: 'done', action: null, line: 'Les dessins ont été supprimés.', left: null };
  if (g.my_action === 'draw') return { tone: 'mine', action: g.position > 1 ? 'Dessiner la suite' : 'Dessiner ma case', line: `Case ${g.position} sur ${g.total_cases} à dessiner.`, left };
  if (g.my_action === 'vote') return { tone: 'mine', action: 'Voter', line: 'Les propositions sont arrivées !', left };
  if (g.status === 'lobby') return { tone: 'waiting', action: null, line: `En attente de joueurs (${g.players}/${g.max_players}).`, left };
  if (g.status === 'voting') return { tone: 'waiting', action: null, line: 'Ton vote est enregistré. En attente des autres votes.', left };
  const missing = Math.max(0, g.max_players - g.players);
  if (g.recruiting && missing > 0) return { tone: 'waiting', action: null, line: `Ton dessin est envoyé. ${missing > 1 ? `Encore ${missing} dessinateurs attendus.` : 'Encore un dessinateur attendu.'}`, left };
  return { tone: 'waiting', action: null, line: 'Ton dessin est envoyé. En attente des autres dessins.', left };
}

/** Du plus urgent au moins urgent; sans échéance, les plus récentes d'abord. */
export function byUrgency(a: ImproSummary, b: ImproSummary): number {
  return (listSecondsLeft(a) ?? Infinity) - (listSecondsLeft(b) ?? Infinity) || b.created_at.localeCompare(a.created_at);
}

export const newestFirst = (a: ImproSummary, b: ImproSummary) => b.created_at.localeCompare(a.created_at);

/** Les parties asynchrones rangées en trois sections; les parties Live ne passent jamais par ici. */
export function asyncSections(list: readonly ImproSummary[]): Record<CardTone, ImproSummary[]> {
  const out: Record<CardTone, ImproSummary[]> = { mine: [], waiting: [], done: [] };
  for (const g of list) if (g.mode === 'async') out[cardInfo(g).tone].push(g);
  out.mine.sort(byUrgency);
  out.waiting.sort(byUrgency);
  out.done.sort(newestFirst);
  return out;
}

export interface Seat {
  name: string | null;
  state: 'sent' | 'drawing' | 'empty';
}

/** Les places de la table pendant la phase de dessin: dessin envoyé, en cours, ou encore à pourvoir (recrutement). */
export function seatsOf(view: Pick<ImproView, 'players' | 'max_players' | 'recruiting'>): Seat[] {
  const active = view.players.filter((p) => p.status === 'active');
  const seats: Seat[] = active.map((p) => ({ name: p.nickname, state: p.done ? 'sent' : 'drawing' }));
  if (view.recruiting) while (seats.length < view.max_players) seats.push({ name: null, state: 'empty' });
  return seats;
}

/** « 2 dessins sur 3 envoyés »: l'avancement des autres sans rien dévoiler de leurs dessins. */
export function sentLine(view: Pick<ImproView, 'counts' | 'max_players' | 'recruiting'>): string {
  const total = view.recruiting ? Math.max(view.max_players, view.counts.players) : view.counts.players;
  return `${plural(view.counts.submitted, 'dessin', 'dessins')} sur ${total} envoyé${view.counts.submitted > 1 ? 's' : ''}`;
}

/** Ce qui peut encore arriver dans une partie en recrutement, dit avec les faits (jamais d'engagement que le serveur ne tient pas). */
export function recruitingHint(v: Pick<ImproView, 'counts' | 'max_players' | 'deadline_at'>): string {
  const need = v.counts.submitted < 2 ? 'Dès deux dessins, la pièce désigne la case survivante (à partir de trois, on vote) ; avec un seul, la partie reste ouverte aux nouveaux dessinateurs.' : '';
  const open = v.counts.players >= v.max_players ? 'La table est complète.' : v.deadline_at ? 'D’autres peuvent encore rejoindre avant la fin du délai.' : '';
  return [open, need].filter(Boolean).join(' ');
}

/** Où en est la partie une fois mon dessin envoyé. */
export function waitingHeadline(view: Pick<ImproView, 'recruiting' | 'counts' | 'max_players'>): string {
  if (view.recruiting && view.counts.players < view.max_players) return 'Recherche de dessinateurs';
  return 'En attente des autres propositions';
}

export interface Discovery {
  /** Mise en avant du pile ou face, quand c'est lui qui a décidé. */
  kicker: string | null;
  title: string;
  cta: string;
  /** Plusieurs cases désignées pendant l'absence: résumé plutôt que plusieurs animations. */
  several: string | null;
  fresh: ImproCase[];
  /** Le joueur doit proposer la fin de la BD collective. */
  finalCase: boolean;
}

/** Le dernier verdict à découvrir au retour dans une partie, d'après les événements réellement survenus. */
export function discovery(view: Pick<ImproView, 'cases' | 'proposals' | 'my_action' | 'position' | 'total_cases'>, seen: number): Discovery | null {
  const fresh = view.cases.filter((c) => c.position > seen);
  const latest = view.cases.at(-1);
  if (!latest || !fresh.length) return null;
  const mine = view.proposals.some((p) => p.id === latest.proposal_id && p.mine);
  const finalCase = view.my_action === 'draw' && view.position >= view.total_cases;
  return {
    kicker: latest.coin ? COIN_TEXTS.spoke : null,
    title: mine ? 'Ta case a survécu !' : 'Découvre la suite de votre histoire !',
    cta: view.my_action === 'vote' ? 'Découvrir les nouvelles propositions' : finalCase ? 'Dessiner la fin' : 'Dessiner la suite',
    several: fresh.length > 1 ? `Pendant ton absence, ${fresh.length} cases ont été désignées.` : null,
    fresh,
    finalCase,
  };
}

export type DrawBriefKind = 'first' | 'next' | 'final';

export interface DrawBrief {
  kind: DrawBriefKind;
  eyebrow: string;
  title: string;
  lines: string[];
  /** Vraies informations de recrutement (première case d'une partie ouverte), jamais de participants inventés. */
  recruit: string | null;
}

/** Briefing avant d'ouvrir l'éditeur: première case, case suivante déjà découverte, ou conclusion de la BD collective. */
export function drawBrief(view: Pick<ImproView, 'position' | 'total_cases' | 'cases' | 'recruiting' | 'counts' | 'max_players' | 'deadline_at'>): DrawBrief {
  const eyebrow = `MULTI ASYNCHRONE — CASE ${view.position}/${view.total_cases}`;
  if (view.cases.length === 0 && view.position === 1) {
    const { players } = view.counts;
    const places = Math.max(0, view.max_players - players);
    const recruit = view.recruiting
      ? `${players <= 1 ? 'Tu es le premier dessinateur de cette partie.' : `${players} dessinateurs sont déjà dans la partie.`} ${places > 0 ? `Il reste ${places} place${places > 1 ? 's' : ''} : d’autres peuvent rejoindre${view.deadline_at ? ' avant la fin du délai' : ''}.` : 'La table est complète.'} Tu peux commencer sans les attendre.`
      : null;
    return {
      kind: 'first', eyebrow, title: 'Dessine la première case', recruit,
      lines: ['Dessine la première case de votre histoire. Les autres dessinateurs proposeront leur propre version.', 'Une seule proposition deviendra la case survivante.'],
    };
  }
  if (view.position >= view.total_cases) {
    return {
      kind: 'final', eyebrow, title: 'À toi de proposer une fin !', recruit: null,
      lines: ['Dernière case de la BD : plusieurs dessinateurs peuvent proposer leur conclusion.', 'La case finale est choisie comme pour les autres cases.'],
    };
  }
  return {
    kind: 'next', eyebrow, title: `Case ${view.position} sur ${view.total_cases} à dessiner`, recruit: null,
    lines: ['Repars de la dernière case survivante et dessine la suite de l’histoire.', 'Les autres dessinateurs proposent leur version : une seule deviendra la case survivante.'],
  };
}

/** « Lou, Max et Zoé ». */
export function namesLine(names: readonly string[]): string {
  const list = [...new Set(names)];
  if (list.length <= 1) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} et ${list.at(-1)}`;
}

import { ASYNC_ENABLED } from '../app/features';
import { go, hrefOf } from '../app/router';
import { PageFrame } from '../ui/Page';
import { ToyButton, ToyCard } from '../ui';
import { SoloFallback, useAgain } from './async/actions';
import { GameCard } from './async/GameCards';
import { asyncSections } from './async/progress';
import { useSeenAll } from './async/seen';
import { ACTION_TEXTS, KIND_ORDER, KIND_TITLES, clock, deletionNotice, groupByKind, listSecondsLeft, phaseSummary, type GameKind } from './steps';
import type { ImproSummary } from './types';
import { useGames } from './useGames';

export const gameHref = (g: Pick<ImproSummary, 'id' | 'is_host' | 'mode'>) => hrefOf({ name: g.is_host && g.mode === 'live' ? 'host' : 'game', id: g.id });

/** Une ligne de partie: thème, mode, étape, ce qu'on attend de moi et le temps restant. */
export function GameRow({ g, bucket }: { g: ImproSummary; bucket: GameKind | 'mine' | 'waiting' | 'done' }) {
  const left = listSecondsLeft(g);
  return (
    <li>
      <a href={gameHref(g)}>
        <strong>{g.theme}</strong>
        <span>{g.mode === 'live' ? 'Multi' : g.recruiting && g.status === 'drawing' ? 'Multi asynchrone · en recrutement' : 'Multi asynchrone'} · {phaseSummary({ step: g.step, position: g.position, total_cases: g.total_cases })}{g.is_host && g.mode === 'live' ? ' · animateur' : ''}</span>
        <span className="hint">
          {bucket === 'done' ? deletionNotice(g.expires_at) : ACTION_TEXTS[g.my_action]}
          {bucket !== 'done' && left !== null && g.mode === 'async' ? ` · ${g.status === 'lobby' ? 'départ automatique dans' : 'fin du tour dans'} ${clock(left)}` : ''}
        </span>
      </a>
    </li>
  );
}

const SECTIONS = [
  { tone: 'mine', title: 'À toi de jouer' },
  { tone: 'waiting', title: 'En attente' },
  { tone: 'done', title: 'BD terminées' },
] as const;

/** Mes parties: les parties asynchrones en cartes (à moi, en attente, terminées), puis les parties Live comme avant. */
export function GamesScreen() {
  const { games, error, refresh } = useGames();
  const seen = useSeenAll();
  const { busy, error: againError, again } = useAgain();
  const asyncGames = games?.filter((g) => g.mode === 'async') ?? [];
  const live = games?.filter((g) => g.mode === 'live') ?? [];
  const sections = asyncSections(asyncGames);
  const grouped = groupByKind(live);
  const nothingToDo = asyncGames.length > 0 && sections.mine.length === 0 && live.length === 0;
  return (
    <PageFrame title="Mes parties" subtitle="Ce qui t’attend, ce qui est en cours" tone="lavender">
      {!games && !error && <p className="hint" role="status">Chargement de tes parties…</p>}
      {error && <SoloFallback message={games ? `${error} La liste affichée peut dater de quelques instants.` : `Tes parties ne se chargent pas : ${error}`} onRetry={refresh} />}
      {games && games.length === 0 && (
        <ToyCard tone="plain" title="Aucune partie pour l’instant" icon="pencil">
          <p className="plain-text">Lance une partie : elle apparaîtra ici, avec les dessins des autres à découvrir quand ils arriveront.</p>
          <div className="row-buttons">
            {ASYNC_ENABLED && <ToyButton variant="primary" icon="pencil" disabled={busy} onClick={() => void again()}>{busy ? 'Recherche…' : 'Jouer en Multi asynchrone'}</ToyButton>}
            <ToyButton variant={ASYNC_ENABLED ? 'soft' : 'primary'} icon="play" onClick={() => go({ name: 'solo', cases: 4 })}>Jouer en Solo</ToyButton>
          </div>
          {againError && <p className="imp-notice imp-notice--error" role="alert">{againError}</p>}
        </ToyCard>
      )}
      {nothingToDo && (
        <p className="imp-notice" role="status">Rien à faire pour l’instant : tes parties attendent les autres. Un petit Solo en attendant ?{' '}
          <ToyButton variant="soft" size="s" icon="play" onClick={() => go({ name: 'solo', cases: 4 })}>Jouer en Solo</ToyButton>
        </p>
      )}
      {SECTIONS.filter((s) => sections[s.tone].length).map((s) => (
        <section key={s.tone} className="gc-section" aria-label={s.title}>
          <h2 className="gc-section__title">{s.title} <span className="gc-section__count">{sections[s.tone].length}</span></h2>
          <ul className="gc-list">{sections[s.tone].map((g) => <GameCard key={g.id} g={g} href={gameHref(g)} seen={seen[g.id] ?? 0} />)}</ul>
        </section>
      ))}
      {KIND_ORDER.filter((b) => grouped[b].length).map((b) => (
        <ToyCard key={b} tone={b === 'draw' || b === 'vote' || b === 'host' ? 'yellow' : 'plain'} title={`${KIND_TITLES[b]} (${grouped[b].length})`} icon={b === 'draw' ? 'pencil' : b === 'done' ? 'archive' : b === 'vote' || b === 'host' ? 'check' : 'clock'}>
          <ul className="imp-games">{grouped[b].map((g) => <GameRow key={g.id} g={g} bucket={b} />)}</ul>
        </ToyCard>
      ))}
    </PageFrame>
  );
}

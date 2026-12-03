import { hrefOf } from '../app/router';
import { PageFrame } from '../ui/Page';
import { ToyCard } from '../ui';
import { ACTION_TEXTS, BUCKET_TITLES, clock, deletionNotice, groupGames, listSecondsLeft, phaseSummary, type GameBucket } from './steps';
import type { ImproSummary } from './types';
import { useGames } from './useGames';

export const gameHref = (g: Pick<ImproSummary, 'id' | 'is_host' | 'mode'>) => hrefOf({ name: g.is_host && g.mode === 'live' ? 'host' : 'game', id: g.id });

/** Une ligne de partie: thème, mode, étape, ce qu'on attend de moi et le temps restant. */
export function GameRow({ g, bucket }: { g: ImproSummary; bucket: GameBucket }) {
  const left = listSecondsLeft(g);
  return (
    <li>
      <a href={gameHref(g)}>
        <strong>{g.theme}</strong>
        <span>{g.mode === 'live' ? 'En direct' : 'Asynchrone'} · {phaseSummary({ step: g.step, position: g.position, total_cases: g.total_cases })}{g.is_host && g.mode === 'live' ? ' · animateur' : ''}</span>
        <span className="hint">
          {bucket === 'done' ? deletionNotice(g.expires_at) : ACTION_TEXTS[g.my_action]}
          {bucket !== 'done' && left !== null && g.mode === 'async' ? ` · ${g.status === 'lobby' ? 'départ automatique dans' : 'fin du tour dans'} ${clock(left)}` : ''}
        </span>
      </a>
    </li>
  );
}

/** Mes parties: à moi de jouer, en attente des autres, terminées (dessins supprimés 48 h après la fin). */
export function GamesScreen() {
  const { games, error } = useGames();
  const grouped = games ? groupGames(games) : null;
  return (
    <PageFrame title="Mes parties" subtitle="Ce qui t’attend, ce qui est en cours" tone="lavender">
      {!games && !error && <p className="hint" role="status">Chargement de tes parties…</p>}
      {games && games.length === 0 && (
        <ToyCard tone="plain" title="Aucune partie pour l’instant" icon="pencil">
          <p className="plain-text">Lance ou rejoins une partie depuis l’écran « Jouer » : elle apparaîtra ici.</p>
        </ToyCard>
      )}
      {grouped && (['mine', 'waiting', 'done'] as GameBucket[]).filter((b) => grouped[b].length).map((b) => (
        <ToyCard key={b} tone={b === 'mine' ? 'yellow' : 'plain'} title={`${BUCKET_TITLES[b]} (${grouped[b].length})`} icon={b === 'mine' ? 'pencil' : b === 'waiting' ? 'clock' : 'archive'}>
          <ul className="imp-games">{grouped[b].map((g) => <GameRow key={g.id} g={g} bucket={b} />)}</ul>
        </ToyCard>
      ))}
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </PageFrame>
  );
}

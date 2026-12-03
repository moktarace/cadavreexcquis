import { useEffect, useState } from 'react';
import { go, hrefOf } from '../app/router';
import { PageFrame } from '../ui/Page';
import { ToyButton, ToyCard } from '../ui';
import { createGame, fetchRules, matchmake } from './api';
import { AsyncOptions, ConfigForm, defaultAsyncConfig, defaultLiveConfig, errorText, toPatch, tokenFromInput, type AsyncConfig, type LiveConfig } from './forms';
import { GameRow } from './Games';
import { groupGames } from './steps';
import type { ImproResult, ImproRules } from './types';
import { useGames } from './useGames';

/**
 * Accueil de Cases Impro. Une application, un jeu, deux façons d'y jouer: chacun à son rythme (asynchrone) ou tous
 * ensemble, animé par l'un d'entre nous, sur Discord ou devant un écran (live). Les actions rapides viennent d'abord:
 * ce qui m'attend, puis trouver une partie, créer une partie privée, ouvrir une salle live, rejoindre des amis.
 */
export function PlayScreen() {
  const [rules, setRules] = useState<ImproRules | null>(null);
  const { games } = useGames();
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const [asyncCfg, setAsyncCfg] = useState<AsyncConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asyncBusy, setAsyncBusy] = useState<'find' | 'private' | null>(null);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchRules().then((r) => { setRules(r); setConfig(defaultLiveConfig(r)); setAsyncCfg(defaultAsyncConfig(r)); }, (e) => setError(errorText(e)));
  }, []);

  const createLive = async () => {
    if (!config) return;
    setBusy(true);
    setError(null);
    try {
      const r = await createGame({ mode: 'live', visibility: 'invite', ...toPatch(config) });
      go({ name: 'host', id: r.game.id });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const startAsync = async (kind: 'find' | 'private') => {
    if (!asyncCfg) return;
    setAsyncBusy(kind);
    setError(null);
    try {
      const r: ImproResult = kind === 'find'
        ? await matchmake(asyncCfg.totalCases, asyncCfg.maxPlayers, asyncCfg.hours)
        : await createGame({ mode: 'async', visibility: 'invite', totalCases: asyncCfg.totalCases, maxPlayers: asyncCfg.maxPlayers, drawSeconds: asyncCfg.hours * 3600, voteSeconds: asyncCfg.hours * 3600 });
      go({ name: 'game', id: r.game.id });
    } catch (e) {
      setError(errorText(e));
      setAsyncBusy(null);
    }
  };

  const grouped = games ? groupGames(games) : null;
  const waiting = grouped?.waiting.length ?? 0;
  const token = tokenFromInput(link);

  return (
    <PageFrame title="Cases Impro" subtitle="Dessiner. Voter. Recommencer." tone="lavender">
      <p className="imp-lead">Une application. Un jeu. Deux façons d’y jouer.</p>

      {grouped && grouped.mine.length > 0 && (
        <ToyCard tone="yellow" title="À toi de jouer" icon="pencil">
          <ul className="imp-games">{grouped.mine.slice(0, 3).map((g) => <GameRow key={g.id} g={g} bucket="mine" />)}</ul>
          {(grouped.mine.length > 3 || waiting > 0) && <p className="hint"><a href={hrefOf({ name: 'games' })}>Voir toutes mes parties{waiting > 0 ? ` (${waiting} en attente des autres)` : ''}</a></p>}
        </ToyCard>
      )}
      {grouped && grouped.mine.length === 0 && waiting > 0 && (
        <p className="imp-notice" role="status">Rien à faire pour l’instant : {waiting} partie{waiting > 1 ? 's' : ''} en attente des autres. <a href={hrefOf({ name: 'games' })}>Mes parties</a></p>
      )}

      <ToyCard tone="plain" title="Asynchrone : à ton rythme" icon="clock">
        <p className="plain-text">Chaque tour dure 12 à 48 h : dessine quand tu as un moment, ferme l’application, reviens plus tard. On te prévient quand c’est à toi.</p>
        {rules && asyncCfg && <AsyncOptions rules={rules} value={asyncCfg} onChange={setAsyncCfg} disabled={!!asyncBusy} />}
        <div className="row-buttons">
          <ToyButton variant="primary" icon="play" disabled={!asyncCfg || !!asyncBusy} onClick={() => void startAsync('find')}>{asyncBusy === 'find' ? 'Recherche…' : 'Trouver une partie'}</ToyButton>
          <ToyButton variant="soft" icon="share" disabled={!asyncCfg || !!asyncBusy} onClick={() => void startAsync('private')}>{asyncBusy === 'private' ? 'Création…' : 'Partie privée entre amis'}</ToyButton>
        </div>
      </ToyCard>

      <ToyCard tone="plain" title="Discord / Live : tous ensemble" icon="pencil">
        <p className="plain-text">Tout le monde dessine la même case en même temps, on découvre les dessins, on vote, et la BD continue. Idéal pour une jam sur Discord ou devant un vidéoprojecteur.</p>
        {creating && rules && config ? (
          <>
            <ConfigForm rules={rules} value={config} onChange={setConfig} disabled={busy} />
            <div className="row-buttons">
              <ToyButton variant="primary" icon="check" disabled={busy} onClick={() => void createLive()}>{busy ? 'Création…' : 'Créer la salle'}</ToyButton>
              <ToyButton variant="ghost" disabled={busy} onClick={() => setCreating(false)}>Annuler</ToyButton>
            </div>
          </>
        ) : (
          <div className="row-buttons">
            <ToyButton variant="primary" icon="plus" disabled={!rules} onClick={() => setCreating(true)}>Ouvrir une salle live</ToyButton>
          </div>
        )}
      </ToyCard>

      <ToyCard tone="plain" title="Rejoindre des amis" icon="share">
        <div className="imp-inline">
          <input type="text" aria-label="Lien d’invitation" placeholder="Colle le lien d’invitation" value={link} onChange={(e) => setLink(e.target.value)} />
          <ToyButton variant="primary" size="s" icon="play" disabled={!token} onClick={() => token && go({ name: 'join', token })}>Rejoindre</ToyButton>
        </div>
        <p className="hint">Tu peux aussi simplement ouvrir le lien reçu ou scanner le QR code de la salle.</p>
      </ToyCard>
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </PageFrame>
  );
}

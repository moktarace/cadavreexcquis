import { useEffect, useState } from 'react';
import { go, hrefOf } from '../app/router';
import { PageFrame } from '../ui/Page';
import { ToyButton, ToyCard } from '../ui';
import { DEFAULT_SOLO_CASES, SOLO_FORMATS, describeFormat } from '../solo/config';
import { createGame, fetchRules, matchmake } from './api';
import { AsyncOptions, ConfigForm, defaultAsyncConfig, defaultLiveConfig, errorText, toPatch, tokenFromInput, type AsyncConfig, type LiveConfig } from './forms';
import { GameRow } from './Games';
import { groupGames } from './steps';
import type { ImproResult, ImproRules } from './types';
import { useGames } from './useGames';

/**
 * Accueil de Cases Impro. Une application, un jeu, trois façons d'y jouer: seul face au Rédacteur en chef (Solo, sans compte ni
 * serveur), avec les autres chacun à son rythme (Multi asynchrone), ou tous ensemble sur Discord ou devant un écran (Live).
 * Les actions rapides viennent d'abord: ce qui m'attend, puis les trois modes, puis rejoindre des amis.
 */
export function PlayScreen() {
  const [rules, setRules] = useState<ImproRules | null>(null);
  const { games } = useGames();
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const [asyncCfg, setAsyncCfg] = useState<AsyncConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asyncBusy, setAsyncBusy] = useState<'find' | 'private' | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [soloOptions, setSoloOptions] = useState(false);
  const [soloCases, setSoloCases] = useState(DEFAULT_SOLO_CASES);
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
  // « Jouer en Multi asynchrone » n'a pas besoin de réglages: le serveur choisit la partie, le thème et les durées par défaut.
  // Les options avancées ne sont envoyées que si le joueur les a ouvertes.
  const startAsync = async (kind: 'find' | 'private') => {
    if (!asyncCfg) return;
    setAsyncBusy(kind);
    setError(null);
    try {
      const r: ImproResult = kind === 'find'
        ? await matchmake(advanced ? { totalCases: asyncCfg.totalCases, maxPlayers: asyncCfg.maxPlayers, hours: asyncCfg.hours } : {})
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
      <p className="imp-lead">Une application. Un jeu. Trois façons d’y jouer.</p>

      {grouped && grouped.mine.length > 0 && (
        <ToyCard tone="yellow" title="À toi de jouer" icon="pencil">
          <ul className="imp-games">{grouped.mine.slice(0, 3).map((g) => <GameRow key={g.id} g={g} bucket="mine" />)}</ul>
          {(grouped.mine.length > 3 || waiting > 0) && <p className="hint"><a href={hrefOf({ name: 'games' })}>Voir toutes mes parties{waiting > 0 ? ` (${waiting} en attente des autres)` : ''}</a></p>}
        </ToyCard>
      )}
      {grouped && grouped.mine.length === 0 && waiting > 0 && (
        <p className="imp-notice" role="status">Rien à faire pour l’instant : {waiting} partie{waiting > 1 ? 's' : ''} en attente des autres. <a href={hrefOf({ name: 'games' })}>Mes parties</a></p>
      )}

      <ToyCard tone="yellow" title="Solo : affronte le Rédacteur en chef" icon="pencil">
        <p className="plain-text">Deux idées à dessiner, une pièce qui tranche, une seule case survivante. Sans compte, sans connexion, sans chronomètre : rien n’est conservé quand tu quittes.</p>
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="pencil" onClick={() => go({ name: 'solo', cases: soloOptions ? soloCases : DEFAULT_SOLO_CASES })}>Jouer en Solo</ToyButton>
        </div>
        <div className="row-buttons">
          <ToyButton variant="ghost" size="s" aria-expanded={soloOptions} onClick={() => setSoloOptions((o) => !o)}>{soloOptions ? 'Masquer les options avancées du Solo' : 'Options avancées du Solo'}</ToyButton>
        </div>
        {soloOptions && (
          <label className="imp-field">
            <span>Format de la BD</span>
            <select value={soloCases} onChange={(e) => setSoloCases(Number(e.target.value))}>
              {SOLO_FORMATS.map((f) => <option key={f.cases} value={f.cases}>{describeFormat(f)}</option>)}
            </select>
          </label>
        )}
      </ToyCard>

      <ToyCard tone="plain" title="Multi asynchrone : à ton rythme" icon="clock">
        <p className="plain-text">Dessine avec les autres, chacun à son rythme : le jeu s’occupe de trouver les autres dessinateurs. Ferme l’application quand tu veux, on te prévient quand la partie avance.</p>
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="pencil" disabled={!!asyncBusy} onClick={() => void startAsync('find')}>{asyncBusy === 'find' ? 'Ouverture…' : 'Jouer en Multi asynchrone'}</ToyButton>
        </div>
        <div className="row-buttons">
          <ToyButton variant="ghost" size="s" disabled={!!asyncBusy} aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}>{advanced ? 'Masquer les options avancées' : 'Options avancées'}</ToyButton>
        </div>
        {advanced && rules && asyncCfg && (
          <>
            <AsyncOptions rules={rules} value={asyncCfg} onChange={setAsyncCfg} disabled={!!asyncBusy} />
            <p className="hint">Ces réglages valent pour « Jouer en Multi asynchrone » comme pour une partie privée. Seules les parties aux réglages identiques sont réunies.</p>
          </>
        )}
        <div className="row-buttons">
          <ToyButton variant="soft" size="s" icon="share" disabled={!asyncCfg || !!asyncBusy} onClick={() => void startAsync('private')}>{asyncBusy === 'private' ? 'Création…' : 'Partie privée entre amis'}</ToyButton>
        </div>
      </ToyCard>

      <ToyCard tone="plain" title="Discord / Live : tous ensemble" icon="pencil">
        <p className="plain-text">Joue ensemble en temps réel : tout le monde dessine la même case en même temps, on découvre les dessins, on vote, et la BD continue. Idéal pour une jam sur Discord ou devant un vidéoprojecteur.</p>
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

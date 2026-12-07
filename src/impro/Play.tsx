import { useEffect, useState } from 'react';
import { ASYNC_ENABLED } from '../app/features';
import { go, hrefOf } from '../app/router';
import { PixelIcon, ScreenHeader, ToyButton } from '../ui';
import { ChiefPortrait, SceneArt } from '../solo/art';
import { SoloEstimate } from '../solo/SoloEstimate';
import { DEFAULT_SOLO_CASES, SOLO_FORMATS, describeFormat } from '../solo/config';
import { createGame, fetchRules, matchmake } from './api';
import { AsyncOptions, ConfigForm, defaultAsyncConfig, defaultLiveConfig, errorText, toPatch, tokenFromInput, type AsyncConfig, type LiveConfig } from './forms';
import { GameRow } from './Games';
import { groupGames } from './steps';
import type { ImproResult, ImproRules } from './types';
import { useGames } from './useGames';
import './home.css';

/**
 * Accueil de Cases Impro: un menu de jeu. Solo et Multi (asynchrone, tant qu'il est affiché) sont deux grandes cartes qui lancent la partie tout de suite
 * (aucun écran de réglage); les réglages se cachent derrière une roue dentée. Le Multi (identifiant interne `live`) garde son entrée et son parcours.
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
  const [joinOpen, setJoinOpen] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  useEffect(() => {
    fetchRules().then((r) => { setRules(r); setConfig(defaultLiveConfig(r)); setAsyncCfg(defaultAsyncConfig(r)); }, (e) => setError(errorText(e)));
  }, []);

  const createLive = async () => {
    if (!config) return;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const r = await createGame({ mode: 'live', visibility: 'invite', ...toPatch(config) });
      go({ name: 'host', id: r.game.id });
    } catch (e) {
      setError(errorText(e));
      setErrorCode((e as { code?: string }).code ?? null);
      setBusy(false);
    }
  };
  // « Multi asynchrone » n'a besoin d'aucun réglage: le serveur choisit la partie, le thème et les durées par défaut.
  // Les options avancées ne sont envoyées que si le joueur les a ouvertes.
  const startAsync = async (kind: 'find' | 'private') => {
    if (kind === 'private' && !asyncCfg) return;
    setAsyncBusy(kind);
    setError(null);
    setErrorCode(null);
    try {
      const r: ImproResult = kind === 'find'
        ? await matchmake(advanced && asyncCfg ? { totalCases: asyncCfg.totalCases, maxPlayers: asyncCfg.maxPlayers, hours: asyncCfg.hours } : {})
        : await createGame({ mode: 'async', visibility: 'invite', totalCases: asyncCfg!.totalCases, maxPlayers: asyncCfg!.maxPlayers, drawSeconds: asyncCfg!.hours * 3600, voteSeconds: asyncCfg!.hours * 3600 });
      go({ name: 'game', id: r.game.id });
    } catch (e) {
      setError(errorText(e));
      setErrorCode((e as { code?: string }).code ?? null);
      setAsyncBusy(null);
    }
  };

  const grouped = games ? groupGames(games) : null;
  const waiting = grouped?.waiting.length ?? 0;
  const token = tokenFromInput(link);
  const startSolo = () => go({ name: 'solo', cases: soloOptions ? soloCases : DEFAULT_SOLO_CASES });

  return (
    <>
      <ScreenHeader title="CASES IMPRO" subtitle="Dessine. Improvise. Recommence." tone="lavender" />
      <div className="screen hm">
        {grouped && grouped.mine.length > 0 && (
          <section className="hm-todo" aria-label="À toi de jouer">
            <h2 className="hm-todo__title"><PixelIcon name="pencil" size={20} /> À toi de jouer</h2>
            <ul className="imp-games">{grouped.mine.slice(0, 2).map((g) => <GameRow key={g.id} g={g} bucket="mine" />)}</ul>
            {(grouped.mine.length > 2 || waiting > 0) && <p className="hint"><a href={hrefOf({ name: 'games' })}>Toutes mes parties{waiting > 0 ? ` (${waiting} en attente)` : ''}</a></p>}
          </section>
        )}

        <div className="hm-card hm-card--solo">
          <button type="button" className="hm-card__main" aria-label="Jouer en Solo" onClick={startSolo}>
            <ChiefPortrait mood="stern" size={92} />
            <span className="hm-card__text">
              <strong className="hm-card__title">Solo</strong>
              <span className="hm-card__tag">Toi contre la pièce.</span>
              <span className="hm-card__faces" aria-hidden="true"><span className="hm-face hm-face--pile">Pile</span><span className="hm-face hm-face--face">Face</span></span>
            </span>
            <span className="hm-go" aria-hidden="true"><PixelIcon name="play" size={20} /> Jouer</span>
          </button>
          <button type="button" className="hm-gear" aria-expanded={soloOptions} aria-label={soloOptions ? 'Masquer les options avancées du Solo' : 'Options avancées du Solo'} onClick={() => setSoloOptions((o) => !o)}>
            <PixelIcon name="gear" size={22} />
          </button>
          {soloOptions && (
            <div className="hm-card__panel">
              <label className="imp-field">
                <span>Format de la BD</span>
                <select value={soloCases} onChange={(e) => setSoloCases(Number(e.target.value))}>
                  {SOLO_FORMATS.map((f) => <option key={f.cases} value={f.cases}>{describeFormat(f)}</option>)}
                </select>
              </label>
              <SoloEstimate cases={soloCases} />
            </div>
          )}
        </div>

        {ASYNC_ENABLED && (
          <div className="hm-card hm-card--async">
            <button type="button" className="hm-card__main" aria-label="Jouer en Multi asynchrone" disabled={!!asyncBusy} onClick={() => void startAsync('find')}>
              <span className="hm-scenes" aria-hidden="true"><SceneArt scene="house" size={56} /><SceneArt scene="sun" size={56} /><SceneArt scene="moon" size={56} /></span>
              <span className="hm-card__text">
                <strong className="hm-card__title">Multi asynchrone</strong>
                <span className="hm-card__tag">Ensemble, chacun à son rythme.</span>
              </span>
              <span className="hm-go" aria-hidden="true">{asyncBusy === 'find' ? 'Ouverture…' : <><PixelIcon name="play" size={20} /> Jouer</>}</span>
            </button>
            <button type="button" className="hm-gear" disabled={!!asyncBusy || !rules} aria-expanded={advanced} aria-label={advanced ? 'Masquer les options avancées' : 'Options avancées'} onClick={() => setAdvanced((a) => !a)}>
              <PixelIcon name="gear" size={22} />
            </button>
            {advanced && rules && asyncCfg && (
              <div className="hm-card__panel">
                <AsyncOptions rules={rules} value={asyncCfg} onChange={setAsyncCfg} disabled={!!asyncBusy} />
                <p className="hint">Ces réglages valent pour la recherche de partie comme pour une partie privée. Seules les parties aux réglages identiques sont réunies.</p>
              </div>
            )}
          </div>
        )}

        <section className="hm-live" aria-label="Multi">
          <div className="hm-live__head">
            <PixelIcon name="share" size={24} />
            <div>
              <h2>Multi</h2>
              <p>Ensemble, case après case.</p>
            </div>
          </div>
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
              <ToyButton variant="soft" icon="plus" disabled={!rules} onClick={() => setCreating(true)}>Ouvrir une salle Multi</ToyButton>
            </div>
          )}
        </section>

        <div className="hm-more">
          <ToyButton variant="ghost" size="s" icon="share" aria-expanded={joinOpen} onClick={() => setJoinOpen((o) => !o)}>Rejoindre des amis</ToyButton>
          {ASYNC_ENABLED && <ToyButton variant="ghost" size="s" icon="pages" disabled={!asyncCfg || !!asyncBusy} onClick={() => void startAsync('private')}>{asyncBusy === 'private' ? 'Création…' : 'Partie privée entre amis'}</ToyButton>}
        </div>
        {joinOpen && (
          <div className="imp-inline hm-join">
            <input type="text" aria-label="Lien d’invitation" placeholder="Colle le lien d’invitation" value={link} onChange={(e) => setLink(e.target.value)} />
            <ToyButton variant="primary" size="s" icon="play" disabled={!token} onClick={() => token && go({ name: 'join', token })}>Rejoindre</ToyButton>
          </div>
        )}

        {error && (
          <div className="imp-notice imp-notice--error hm-error" role="alert">
            <span>{error}</span>
            {errorCode === 'ASYNC_LIMIT'
              ? <ToyButton variant="soft" size="s" icon="archive" onClick={() => go({ name: 'games' })}>Voir mes parties</ToyButton>
              : <ToyButton variant="soft" size="s" icon="pencil" onClick={() => go({ name: 'solo', cases: DEFAULT_SOLO_CASES })}>Jouer en Solo en attendant</ToyButton>}
          </div>
        )}
      </div>
    </>
  );
}

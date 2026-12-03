import { useEffect, useState } from 'react';
import { ensureSession, getNickname, setNickname } from '../backend/api';
import { go, hrefOf } from '../app/router';
import { PageFrame } from '../pages/shared';
import { ToyButton, ToyCard, ToyToggle } from '../ui';
import { createGame, fetchRules, myGames } from './api';
import { ACTION_TEXTS, deletionNotice, phaseSummary } from './steps';
import type { ConfigPatch, ImproRules, ImproSummary } from './types';

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Erreur inconnue.');

/** Durée lisible: 45 s, 3 min, 1 min 30. */
export function fmtSeconds(s: number): string {
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60}` : `${m} min`;
}

export interface LiveConfig {
  theme: string;
  totalCases: number;
  maxPlayers: number;
  drawSeconds: number;
  voteSeconds: number;
  hostPlays: boolean;
  themeSecret: boolean;
}

export const defaultLiveConfig = (r: ImproRules): LiveConfig => ({
  theme: '',
  totalCases: r.total_cases.default,
  maxPlayers: r.players.live_default,
  drawSeconds: r.live.draw_seconds,
  voteSeconds: r.live.vote_seconds,
  hostPlays: true,
  themeSecret: false,
});

const DRAW_CHOICES = [60, 120, 180, 240, 300, 420, 600];
const VOTE_CHOICES = [30, 45, 60, 90, 120, 180];
const withCurrent = (choices: number[], current: number, min: number, max: number) => [...new Set([...choices.filter((c) => c >= min && c <= max), current])].sort((a, b) => a - b);

/** Réglages d'une salle live (création et lobby de la régie): les bornes viennent du serveur. */
export function ConfigForm({ rules, value, onChange, disabled }: { rules: ImproRules; value: LiveConfig; onChange: (v: LiveConfig) => void; disabled?: boolean }) {
  const set = <K extends keyof LiveConfig>(k: K, v: LiveConfig[K]) => onChange({ ...value, [k]: v });
  const sizes = Array.from({ length: rules.players.live_max - rules.players.live_min + 1 }, (_, i) => rules.players.live_min + i);
  return (
    <div className="imp-form">
      <label className="imp-field">
        <span>Thème de la BD</span>
        <input type="text" maxLength={120} value={value.theme} disabled={disabled} placeholder="Laisse vide pour un thème au hasard" onChange={(e) => set('theme', e.target.value)} />
      </label>
      <div className="imp-form__row">
        <label className="imp-field">
          <span>Nombre de cases</span>
          <select value={value.totalCases} disabled={disabled} onChange={(e) => set('totalCases', Number(e.target.value))}>
            {[...new Set([...rules.total_cases.options, value.totalCases])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} cases</option>)}
          </select>
        </label>
        <label className="imp-field">
          <span>Dessinateurs au plus</span>
          <select value={value.maxPlayers} disabled={disabled} onChange={(e) => set('maxPlayers', Number(e.target.value))}>
            {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <div className="imp-form__row">
        <label className="imp-field">
          <span>Dessin, par case</span>
          <select value={value.drawSeconds} disabled={disabled} onChange={(e) => set('drawSeconds', Number(e.target.value))}>
            {withCurrent(DRAW_CHOICES, value.drawSeconds, rules.live.draw_min, rules.live.draw_max).map((n) => <option key={n} value={n}>{fmtSeconds(n)}</option>)}
          </select>
        </label>
        <label className="imp-field">
          <span>Vote, par case</span>
          <select value={value.voteSeconds} disabled={disabled} onChange={(e) => set('voteSeconds', Number(e.target.value))}>
            {withCurrent(VOTE_CHOICES, value.voteSeconds, rules.live.vote_min, rules.live.vote_max).map((n) => <option key={n} value={n}>{fmtSeconds(n)}</option>)}
          </select>
        </label>
      </div>
      <ToyToggle checked={value.hostPlays} disabled={disabled} onChange={(v) => set('hostPlays', v)} hint="Sans voix en plus des autres.">Je dessine aussi</ToyToggle>
      <ToyToggle checked={value.themeSecret} disabled={disabled} onChange={(v) => set('themeSecret', v)} hint="Les joueurs le découvrent au lancement.">Garder le thème secret jusqu’au départ</ToyToggle>
    </div>
  );
}

export const toPatch = (c: LiveConfig): ConfigPatch => ({ theme: c.theme.trim() || null, totalCases: c.totalCases, maxPlayers: c.maxPlayers, drawSeconds: c.drawSeconds, voteSeconds: c.voteSeconds, hostPlays: c.hostPlays, themeSecret: c.themeSecret });

/** Le pseudonyme est ce que les autres joueurs voient: il se règle avant de rejoindre ou de créer. */
export function NicknameCard() {
  const [name, setName] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ensureSession().then((me) => getNickname(me.userId)).then((n) => { setName(n); setSaved(n); }, (e) => setError(errorText(e)));
  }, []);
  const save = async () => {
    try {
      const me = await ensureSession();
      await setNickname(me.userId, name);
      setSaved(name.trim());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <ToyCard tone="yellow" title="Ton pseudonyme" icon="star">
      <div className="imp-inline">
        <input type="text" maxLength={24} aria-label="Pseudonyme" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
        <ToyButton variant="primary" size="s" icon="check" disabled={!name.trim() || name.trim() === saved} onClick={() => void save()}>{name.trim() === saved ? 'Enregistré' : 'Enregistrer'}</ToyButton>
      </div>
      {error && <p className="sv-notice sv-notice--error" role="alert">{error}</p>}
    </ToyCard>
  );
}

/** Extrait le jeton d'invitation d'un lien collé (ou d'un jeton seul). */
export function tokenFromInput(text: string): string | null {
  const m = text.trim().match(/(?:join\/)?([A-Za-z0-9_-]{16,64})\s*$/);
  return m ? m[1]! : null;
}

export function HomeScreen() {
  const [rules, setRules] = useState<ImproRules | null>(null);
  const [games, setGames] = useState<ImproSummary[] | null>(null);
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([fetchRules(), myGames()]).then(
      ([r, g]) => { setRules(r); setConfig(defaultLiveConfig(r)); setGames(g); },
      (e) => setError(errorText(e)),
    );
  }, []);

  const create = async () => {
    if (!config) return;
    setBusy(true);
    try {
      const r = await createGame({ mode: 'live', visibility: 'invite', ...toPatch(config) });
      go({ name: 'impro', screen: 'host', arg: r.game.id });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const token = tokenFromInput(link);
  return (
    <PageFrame title="Cases Impro" subtitle="Dessiner. Voter. Recommencer." tone="lavender" backHref={hrefOf({ name: 'home' })}>
      <NicknameCard />
      <ToyCard tone="plain" title="Animer une partie en direct" icon="pencil">
        <p className="plain-text">Tout le monde dessine la même case en même temps, on découvre les dessins, on vote, et la BD continue. Idéal pour une jam sur Discord ou devant un vidéoprojecteur.</p>
        {creating && rules && config ? (
          <>
            <ConfigForm rules={rules} value={config} onChange={setConfig} disabled={busy} />
            <div className="row-buttons">
              <ToyButton variant="primary" icon="check" disabled={busy} onClick={() => void create()}>{busy ? 'Création…' : 'Créer la salle'}</ToyButton>
              <ToyButton variant="ghost" disabled={busy} onClick={() => setCreating(false)}>Annuler</ToyButton>
            </div>
          </>
        ) : (
          <div className="row-buttons">
            <ToyButton variant="primary" icon="plus" disabled={!rules} onClick={() => setCreating(true)}>Créer une salle</ToyButton>
          </div>
        )}
      </ToyCard>
      <ToyCard tone="plain" title="Rejoindre une partie" icon="share">
        <div className="imp-inline">
          <input type="text" aria-label="Lien d’invitation" placeholder="Colle le lien d’invitation" value={link} onChange={(e) => setLink(e.target.value)} />
          <ToyButton variant="primary" size="s" icon="play" disabled={!token} onClick={() => token && go({ name: 'impro', screen: 'join', arg: token })}>Rejoindre</ToyButton>
        </div>
        <p className="hint">Tu peux aussi simplement ouvrir le lien reçu ou scanner le QR code de la salle.</p>
      </ToyCard>
      {games && games.length > 0 && (
        <ToyCard tone="plain" title="Mes parties" icon="pages">
          <ul className="imp-games">
            {games.map((g) => (
              <li key={g.id}>
                <a href={hrefOf({ name: 'impro', screen: g.is_host ? 'host' : 'game', arg: g.id })}>
                  <strong>{g.theme}</strong>
                  <span>{g.mode === 'live' ? 'En direct' : 'Asynchrone'} · {phaseSummary({ step: g.step, position: g.position, total_cases: g.total_cases })}{g.is_host ? ' · animateur' : ''}</span>
                  <span className="hint">{g.status === 'finished' || g.status === 'abandoned' ? deletionNotice(g.expires_at) : ACTION_TEXTS[g.my_action]}</span>
                </a>
              </li>
            ))}
          </ul>
        </ToyCard>
      )}
      {error && <p className="sv-notice sv-notice--error" role="alert">{error}</p>}
    </PageFrame>
  );
}

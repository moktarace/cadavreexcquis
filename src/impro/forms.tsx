import { useEffect, useState } from 'react';
import { ensureSession, getNickname, setNickname } from '../backend/api';
import { ToyButton, ToyCard, ToyToggle } from '../ui';
import { DurationEstimate } from '../ui/DurationEstimate';
import { multiEstimate, MULTI_ESTIMATE } from './estimate';
import { isLongFormat } from './long';
import type { ConfigPatch, ImproRules } from './types';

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
      <MultiEstimate value={value} />
    </div>
  );
}

/** Durée estimée d'une partie Multi d'après les réglages affichés (création de la salle et lobby de la régie). */
export function MultiEstimate({ value }: { value: Pick<LiveConfig, 'totalCases' | 'maxPlayers' | 'drawSeconds' | 'voteSeconds'> }) {
  const e = multiEstimate(value);
  const talk = `${MULTI_ESTIMATE.talkLowSeconds / 60} à ${MULTI_ESTIMATE.talkHighSeconds / 60} min`;
  const note = e.withVote
    ? `Par case : dessin (${fmtSeconds(value.drawSeconds)}) + vote (${fmtSeconds(value.voteSeconds)}) + ${talk} d’échanges. Suppose assez de propositions pour voter à chaque case. Hors pauses, attente et présentation des règles ; la durée réelle peut varier.`
    : `Par case : dessin (${fmtSeconds(value.drawSeconds)}) + ${talk} d’échanges, sans vote (la pièce décide). Hors pauses, attente et présentation des règles ; la durée réelle peut varier.`;
  return <DurationEstimate lowSeconds={e.lowSeconds} highSeconds={e.highSeconds} long={isLongFormat(value.totalCases)} note={note} />;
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
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </ToyCard>
  );
}

/** Extrait le jeton d'invitation d'un lien collé (ou d'un jeton seul). */
export function tokenFromInput(text: string): string | null {
  const m = text.trim().match(/(?:join\/)?([A-Za-z0-9_-]{16,64})\s*$/);
  return m ? m[1]! : null;
}


export interface AsyncConfig {
  totalCases: number;
  maxPlayers: number;
  hours: number;
}

export const defaultAsyncConfig = (r: ImproRules): AsyncConfig => ({ totalCases: r.total_cases.default, maxPlayers: r.players.async_default, hours: r.async.draw_hours });

/** Réglages d'une partie asynchrone: cases, joueurs, délai de chaque tour (le même pour dessiner et voter). */
export function AsyncOptions({ rules, value, onChange, disabled }: { rules: ImproRules; value: AsyncConfig; onChange: (v: AsyncConfig) => void; disabled?: boolean }) {
  const sizes = Array.from({ length: rules.players.async_max - rules.players.async_min + 1 }, (_, i) => rules.players.async_min + i);
  return (
    <div className="imp-form__row">
      <label className="imp-field">
        <span>Cases</span>
        <select value={value.totalCases} disabled={disabled} onChange={(e) => onChange({ ...value, totalCases: Number(e.target.value) })}>
          {rules.total_cases.options.map((n) => <option key={n} value={n}>{n} cases</option>)}
        </select>
      </label>
      <label className="imp-field">
        <span>Dessinateurs</span>
        <select value={value.maxPlayers} disabled={disabled} onChange={(e) => onChange({ ...value, maxPlayers: Number(e.target.value) })}>
          {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="imp-field">
        <span>Délai par tour</span>
        <select value={value.hours} disabled={disabled} onChange={(e) => onChange({ ...value, hours: Number(e.target.value) })}>
          {rules.async.hours_options.map((n) => <option key={n} value={n}>{n} h</option>)}
        </select>
      </label>
    </div>
  );
}

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ChiefPortrait, PixelArt } from '../../solo/art';
import { Coin } from '../../ui/Coin';
import { PixelIcon } from '../../ui/PixelIcon';
import { COIN_RULES, RULES_CARD_COUNT, boardColumns, boardSlots, humanDuration, rulesCards, selectionKind, type RulesCard, type RulesConfig } from './cards';
import { ARROW_ROWS, ARTIST_COLORS, CLOCK_ROWS, SCENE_LABELS, SCENE_PALETTE, artistRows, sceneRows, type SceneName } from './scenes';
import './rules.css';

/** `display`: écran de diffusion 16:9; `player`: téléphone ou tablette (portrait ou paysage); `preview`: aperçu compact de la régie. */
export type DeckVariant = 'display' | 'player' | 'preview';

const idx = (i: number) => ({ ['--i' as string]: i }) as CSSProperties;
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Un téléphone tenu en paysage (ou une tablette) affiche la disposition large; en portrait, la disposition en colonne. */
function useWide(variant: DeckVariant): boolean {
  const query = '(orientation: landscape) and (min-width: 560px)';
  const [wide, setWide] = useState(() => variant !== 'player' || (typeof window !== 'undefined' && !!window.matchMedia?.(query).matches));
  useEffect(() => {
    if (variant !== 'player' || !window.matchMedia) return;
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [variant]);
  return variant !== 'player' || wide;
}

function Art({ name, label }: { name: SceneName; label?: string }) {
  const rows = useMemo(() => sceneRows(name), [name]);
  return <PixelArt rows={rows} palette={SCENE_PALETTE} size={160} className="rd-scene" label={label} />;
}

function Tile({ scene, letter, state, i = 0, caption, children }: { scene: SceneName; letter?: string; state?: 'win' | 'dim'; i?: number; caption?: string; children?: React.ReactNode }) {
  return (
    <figure className={`rd-tile ${state ? `is-${state}` : ''}`} style={idx(i)} role="img" aria-label={`${letter ? `Proposition ${letter} (exemple) : ` : 'Exemple : '}${SCENE_LABELS[scene]}`}>
      <Art name={scene} />
      {letter && <span className="rd-letter" aria-hidden="true">{letter}</span>}
      {caption && <figcaption className="rd-tile__cap" aria-hidden="true">{caption}</figcaption>}
      {state === 'win' && <span className="rd-star" aria-hidden="true"><PixelIcon name="star" size={24} /></span>}
      {children}
    </figure>
  );
}

function Artist({ color }: { color: string }) {
  return <PixelArt rows={artistRows(color)} palette={SCENE_PALETTE} size={54} className="rd-artist" />;
}

/** Une équipe de dessinateurs (sept au plus à l'écran, le reste résumé en « +n »). */
function Crew({ n }: { n: number }) {
  const shown = Math.min(n, 6);
  return (
    <div className="rd-crew" role="img" aria-label={`${n} dessinateurs`}>
      {Array.from({ length: shown }, (_, k) => <span key={k} className="rd-crew__one" style={idx(k)}><Artist color={ARTIST_COLORS[k % ARTIST_COLORS.length]!} /></span>)}
      {n > shown && <span className="rd-crew__more">+{n - shown}</span>}
    </div>
  );
}

/** La planche de la BD: autant de cases que la partie en compte; les premières remplies, les autres à venir. */
const BOARD_SEQ: readonly SceneName[] = ['start', 'sabotage', 'duel', 'spy', 'loaf'];
const boardScene = (k: number, total: number): SceneName => (k === total - 1 ? 'peace' : BOARD_SEQ[k % BOARD_SEQ.length]!);
function Board({ total, filled }: { total: number; filled: number }) {
  const slots = boardSlots(total);
  return (
    <ol className="rd-board" style={{ ['--cols' as string]: boardColumns(slots.length) } as CSSProperties} aria-label={`Une planche de ${total} cases${slots.length < total ? ' (aperçu)' : ''}`}>
      {slots.map((k, n) => (
        <li key={k} className={`rd-slot ${k < filled || (slots.length < total && n >= slots.length - 1 && filled >= total) ? 'is-filled' : ''}`} style={idx(n)}>
          {k < filled || (slots.length < total && k === total - 1 && filled >= total) ? <Art name={boardScene(k, total)} /> : <span className="rd-slot__q" aria-hidden="true">?</span>}
          <span className="rd-slot__no" aria-hidden="true">{k + 1}</span>
        </li>
      ))}
    </ol>
  );
}

const PROPOSALS: readonly SceneName[] = ['spy', 'loaf', 'sabotage', 'duel'];
const LETTERS = ['A', 'B', 'C', 'D'] as const;

function Illustration({ card, cfg }: { card: RulesCard; cfg: RulesConfig }) {
  const two = selectionKind(cfg.maxPlayers) === 'coin';
  // La pièce de l'illustration tourne une fois à l'ouverture du carton, puis s'arrête sur Pile; elle ne tire rien.
  const [flipping, setFlipping] = useState(() => card.key === 'select' && two && !reducedMotion());
  useEffect(() => {
    if (!flipping) return;
    const t = setTimeout(() => setFlipping(false), 1500);
    return () => clearTimeout(t);
  }, [flipping]);

  switch (card.key) {
    case 'welcome':
      return (
        <div className="rd-art rd-art--welcome">
          <Crew n={cfg.maxPlayers} />
          <Board total={cfg.totalCases} filled={Math.min(2, cfg.totalCases - 1)} />
        </div>
      );
    case 'theme':
      return (
        <div className="rd-art rd-art--theme">
          <div className="rd-theme" style={idx(0)}>
            <span className="rd-theme__label">Exemple de thème</span>
            <strong>Un boulanger jaloux</strong>
          </div>
          <Tile scene="start" i={1} />
        </div>
      );
    case 'draw': {
      const n = Math.min(3, cfg.maxPlayers);
      return (
        <div className="rd-art rd-art--draw">
          <div className="rd-clock" style={idx(0)} role="img" aria-label={`Exemple de chronomètre : ${humanDuration(cfg.drawSeconds)}`}>
            <PixelArt rows={CLOCK_ROWS} palette={SCENE_PALETTE} size={40} className="rd-clock__icon" />
            <strong>{humanDuration(cfg.drawSeconds)}</strong>
          </div>
          <div className="rd-easels" style={{ ['--n' as string]: n } as CSSProperties}>
            {PROPOSALS.slice(0, 3).slice(0, n).map((scene, k) => (
              <div key={scene} className="rd-easel" style={idx(k + 1)}>
                <Artist color={ARTIST_COLORS[k]!} />
                <Tile scene={scene} i={k + 1}><span className="rd-lock" aria-hidden="true"><PixelIcon name="lock" size={24} /></span></Tile>
              </div>
            ))}
          </div>
        </div>
      );
    }
    case 'debate': {
      const n = two ? 2 : 4;
      return (
        <div className="rd-art rd-art--debate">
          <div className="rd-tiles" data-n={n}>
            {PROPOSALS.slice(0, n).map((scene, k) => <Tile key={scene} scene={scene} letter={LETTERS[k]} i={k} />)}
          </div>
          <div className="rd-chat" aria-hidden="true">
            {(['?', '!', '…'] as const).map((m, k) => (
              <span key={m} className="rd-chat__one" style={idx(k + n)}><Artist color={ARTIST_COLORS[k + 2]!} /><span className="rd-chat__bubble">{m}</span></span>
            ))}
          </div>
        </div>
      );
    }
    case 'select':
      return two ? (
        <div className="rd-art rd-art--coin">
          <div className="rd-versus">
            <Tile scene="spy" letter="A" i={0} state={flipping ? undefined : 'win'} caption="Pile" />
            <div className={`rd-coin ${flipping ? 'is-spinning' : ''}`}><Coin side="pile" flipping={flipping} /></div>
            <Tile scene="loaf" letter="B" i={1} state={flipping ? undefined : 'dim'} caption="Face" />
          </div>
        </div>
      ) : (
        <div className="rd-art rd-art--vote">
          <div className="rd-tiles" data-n="4">
            {PROPOSALS.map((scene, k) => (
              <Tile key={scene} scene={scene} letter={LETTERS[k]} i={k} state={k === 2 ? 'win' : 'dim'}>
                <span className="rd-votes" aria-hidden="true">{Array.from({ length: k === 2 ? 3 : 1 }, (_, v) => <i key={v} style={{ background: SCENE_PALETTE[ARTIST_COLORS[(k + v) % ARTIST_COLORS.length]!] }} />)}</span>
              </Tile>
            ))}
          </div>
          <aside className="rd-coinrules" style={idx(5)}>
            <div className="rd-coinrules__coin"><Coin side="pile" small /></div>
            <ul>{COIN_RULES.map((r) => <li key={r}>{r}</li>)}</ul>
          </aside>
        </div>
      );
    case 'repeat':
      return (
        <div className="rd-art rd-art--repeat">
          <div className="rd-flow">
            <div className="rd-flow__step" style={idx(0)}><Tile scene="start" state="win" /><span>Case 1</span></div>
            <span className="rd-arrow" aria-hidden="true"><PixelArt rows={ARROW_ROWS} palette={SCENE_PALETTE} size={20} /></span>
            <div className="rd-flow__step rd-flow__step--four" style={idx(1)}>
              <div className="rd-tiles rd-tiles--mini" data-n="4">
                {PROPOSALS.map((scene, k) => <Tile key={scene} scene={scene} letter={LETTERS[k]} state={k === 2 ? 'win' : 'dim'} />)}
              </div>
              <span>Case 2</span>
            </div>
            <span className="rd-arrow" aria-hidden="true"><PixelArt rows={ARROW_ROWS} palette={SCENE_PALETTE} size={20} /></span>
            <div className="rd-flow__step" style={idx(2)}><Tile scene="sabotage" state="win" /><span>Nouvelle survivante</span></div>
          </div>
          <Board total={cfg.totalCases} filled={cfg.totalCases} />
        </div>
      );
  }
}

/** Les six cartons de présentation des règles: pur affichage (jamais d'appel serveur, de chronomètre, de proposition ni de vote). */
export function RulesDeck({ card, cfg, variant }: { card: number; cfg: RulesConfig; variant: DeckVariant }) {
  const { totalCases, maxPlayers, drawSeconds, voteSeconds, themeSecret } = cfg;
  const cards = useMemo(() => rulesCards({ totalCases, maxPlayers, drawSeconds, voteSeconds, themeSecret }), [totalCases, maxPlayers, drawSeconds, voteSeconds, themeSecret]);
  const c = cards[Math.min(Math.max(card, 0), RULES_CARD_COUNT - 1)]!;
  const wide = useWide(variant);
  return (
    <div className={`rd-wrap rd-wrap--${variant} rd-wrap--${wide ? 'wide' : 'tall'}`} aria-live={variant === 'preview' ? 'off' : 'polite'}>
      <article key={c.index} className={`rd rd--${wide ? 'wide' : 'tall'} rd--${variant} rd--${c.key}`} data-card={c.index} data-testid="rules-deck" aria-label={`Règles du jeu, carton ${c.index + 1} sur ${RULES_CARD_COUNT} : ${c.title}`}>
        <header className="rd-head">
          <span className="rd-kicker">{c.kicker}</span>
          <span className="rd-progress" aria-hidden="true">
            <b data-testid="rules-progress">{c.index + 1}/{RULES_CARD_COUNT}</b>
            <span className="rd-pips">{Array.from({ length: RULES_CARD_COUNT }, (_, k) => <i key={k} className={k === c.index ? 'is-now' : k < c.index ? 'is-done' : ''} />)}</span>
          </span>
        </header>
        <h2 className="rd-title">{c.title}</h2>
        <div className="rd-main">
          <Illustration card={c} cfg={cfg} />
          {c.chips.length > 0 && <ul className="rd-chips">{c.chips.map((t) => <li key={t}>{t}</li>)}</ul>}
        </div>
        <div className="rd-say">
          <ChiefPortrait mood={c.chief} size={84} className="rd-chief" />
          <ul className="rd-bubble">{c.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
        {c.outro && <p className="rd-outro">{c.outro}</p>}
      </article>
    </div>
  );
}

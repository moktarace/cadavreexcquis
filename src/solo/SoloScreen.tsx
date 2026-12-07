import { useEffect, useRef, useState, type ReactNode } from 'react';
import { go } from '../app/router';
import { previewPng } from '../editor/export';
import { EditorSession } from '../editor/session';
import { EditorWorkspace } from '../editor/ui/EditorWorkspace';
import { SHEET_FOOTER_SOLO, sheetFiles, type SheetFile } from '../impro/exports';
import { SheetFiles, useSheetFiles } from '../impro/SheetFiles';
import { Briefing, BriefingRecap, Coin, PixelIcon, ScreenHeader, ToyButton, ToyDialog } from '../ui';
import { ChiefSays, FamilyIcon, type Mood } from './art';
import { BRIEFING, caseOf, faceLine, pileLine, stepId } from './briefings';
import { isCompact, pageSlice, tailIndexes } from '../impro/long';
import { LongProgress, PageNav } from '../ui/LongProgress';
import { boardColumns } from './config';
import { SoloDrawing } from './drawing';
import {
  CHIEF, SoloError, againLine, abandonGame, acceptVerdict, beginDrawing, canUseJoker, flipCoin, heldDrawings, isOver, letterOf, newSoloGame, sideLabel, spendJoker, submitDrawing,
  type Side, type SoloGame,
} from './engine';
import { systemRng } from './random';
import './solo.css';

type G = SoloGame<SoloDrawing>;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Quitter la partie en cours demande confirmation; rechargement et fermeture passent par la protection du navigateur. */
function useLeaveGuard(active: boolean, onAttempt: () => void, off: { current: boolean }) {
  const attempt = useRef(onAttempt);
  attempt.current = onAttempt;
  useEffect(() => {
    if (!active) return;
    const before = (e: BeforeUnloadEvent) => {
      if (off.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // Une entrée d'historique « sentinelle »: le bouton Retour du navigateur la consomme, on la remet et on demande confirmation.
    history.pushState(null, '', window.location.href);
    const pop = () => {
      if (off.current) return;
      history.pushState(null, '', window.location.href);
      attempt.current();
    };
    window.addEventListener('beforeunload', before);
    window.addEventListener('popstate', pop);
    return () => {
      window.removeEventListener('beforeunload', before);
      window.removeEventListener('popstate', pop);
    };
  }, [active, off]);
}

/** Planche complète des formats longs, par groupes de 16 cases: seules les cases de la page affichée sont montées. */
function SoloPages({ list, total, current }: { list: readonly SoloDrawing[]; total: number; current: number }) {
  const [page, setPage] = useState(() => Math.floor((Math.max(Math.min(list.length, total), 1) - 1) / 16));
  const { from, to } = pageSlice(page, total);
  return (
    <div className="solo-pages">
      <PageNav page={page} total={total} onPage={setPage} />
      <ol className="imp-strip" style={{ ['--cols' as string]: 4 }} aria-label="La BD jusqu’ici">
        {Array.from({ length: to - from }, (_, k) => {
          const i = from + k;
          const d = list[i];
          return (
            <li key={i} className={`imp-strip__slot ${d ? 'is-filled' : ''} ${current === i + 1 ? 'is-next' : ''}`}>
              {d ? <img className="imp-thumb" src={d.url} alt={`Case ${i + 1}`} /> : <span className="imp-strip__empty" aria-hidden="true">{i + 1}</span>}
              <span className="imp-strip__no">{i + 1}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Strip({ list, total, next }: { list: readonly SoloDrawing[]; total: number; next?: number }) {
  if (isCompact(total)) return <SoloPages list={list} total={total} current={next ?? list.length} />;
  return (
    <ol className="imp-strip" aria-label="La BD jusqu’ici">
      {Array.from({ length: total }, (_, i) => {
        const d = list[i];
        return (
          <li key={i} className={`imp-strip__slot ${d ? 'is-filled' : ''} ${next === i + 1 ? 'is-next' : ''}`}>
            {d ? <img className="imp-thumb" src={d.url} alt={`Case ${i + 1}`} /> : <span className="imp-strip__empty" aria-hidden="true">{i + 1}</span>}
            <span className="imp-strip__no">{i + 1}</span>
          </li>
        );
      })}
    </ol>
  );
}

const progressLine = (g: G) => `Case ${g.position}/${g.format.cases} · dessin ${g.drawings + 1}/${g.format.drawings}`;

/** Éditeur partagé, vierge à chaque étape: validé, le dessin est définitif et l'éditeur ne se rouvre jamais. */
function DrawStep({ game, label, side, rule, line, onValidate, onQuit }: {
  game: G; label: string; side?: Side; rule?: string; line: string; onValidate: (png: Uint8Array) => void; onQuit: () => void;
}) {
  const [session] = useState(() => new EditorSession());
  const [confirm, setConfirm] = useState(false);
  const [peek, setPeek] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const locked = useRef(false);

  const validate = async () => {
    setConfirm(false);
    if (locked.current) return;
    locked.current = true;
    setSending(true);
    try {
      onValidate(await previewPng(session.project));
    } catch {
      locked.current = false;
      setSending(false);
      setNotice('Ton dessin n’a pas pu être validé: réessaie, il est toujours là.');
    }
  };

  return (
    <EditorWorkspace
      session={session}
      leading={<ToyButton className="ed-collapse" variant="soft" size="s" icon="back" onClick={onQuit} aria-label="Quitter la partie (la BD sera perdue)">Quitter</ToyButton>}
      trailing={(settle) => (
        <ToyButton
          variant="primary"
          size="s"
          icon="check"
          disabled={sending}
          onClick={() => {
            settle();
            if (session.project.pixels.every((v) => v === 0)) setNotice('Dessine au moins un trait avant de valider.');
            else setConfirm(true);
          }}
        >
          {sending ? 'Validation…' : side ? `Valider ${sideLabel(side)}` : 'Valider ma case'}
        </ToyButton>
      )}
      brief={
        <div className="imp-brief solo-brief" data-solo-phase={game.phase}>
          <strong className="imp-brief__theme">{game.theme}</strong>
          <span className="imp-brief__case">{progressLine(game)} · {label}</span>
          {side && <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)}</span>}
          {rule && <span className="solo-brief__rule">{rule}</span>}
          {game.format.jokers > 0 && <span className="imp-brief__case">Jokers : {game.jokersLeft}</span>}
          {game.survivors.length > 0 && <ToyButton variant="soft" size="s" icon="eye" onClick={() => setPeek(true)}>La BD jusqu’ici</ToyButton>}
          <span className="imp-brief__case solo-brief__line">« {line} »</span>
          {notice && <p className="imp-notice" role="status">{notice}</p>}
        </div>
      }
    >
      <ToyDialog open={peek} title="La BD jusqu’ici" onClose={() => setPeek(false)} actions={<ToyButton variant="primary" onClick={() => setPeek(false)}>Retour au dessin</ToyButton>}>
        <p className="hint">Ton dessin en cours reste là, intact.</p>
        <Strip list={game.survivors} total={game.format.cases} next={game.position} />
      </ToyDialog>
      <ToyDialog
        open={confirm}
        title={side ? `Valider la proposition ${sideLabel(side)} ?` : 'Valider cette case ?'}
        onClose={() => setConfirm(false)}
        actions={
          <>
            <ToyButton variant="ghost" onClick={() => setConfirm(false)}>Continuer à dessiner</ToyButton>
            <ToyButton variant="primary" icon="check" onClick={() => void validate()}>Valider</ToyButton>
          </>
        }
      >
        <p className="plain-text">Une fois validée, elle est définitive: tu ne pourras plus la modifier ni la remplacer.</p>
      </ToyDialog>
    </EditorWorkspace>
  );
}

function Frame({ title, subtitle, onQuit, children }: { title: string; subtitle?: string; onQuit?: () => void; children: ReactNode }) {
  return (
    <>
      <ScreenHeader title={title} subtitle={subtitle} tone="lavender" right={onQuit ? <ToyButton variant="soft" size="s" iconOnly icon="close" aria-label="Quitter la partie" onClick={onQuit} /> : undefined} />
      <div className="screen">{children}</div>
    </>
  );
}

/** Consultation agrandie des cases survivantes: ouvrir une case ne change jamais l'état de la partie. */
function Zoom({ list, total, index, onIndex, onClose }: { list: readonly SoloDrawing[]; total: number; index: number | null; onIndex: (i: number) => void; onClose: () => void }) {
  const d = index === null ? null : list[index];
  return (
    <ToyDialog
      open={!!d}
      title={`Case ${(index ?? 0) + 1} sur ${total}`}
      onClose={onClose}
      actions={
        <>
          <ToyButton variant="ghost" size="s" disabled={index === null || index <= 0} onClick={() => onIndex((index ?? 1) - 1)}>Précédente</ToyButton>
          <ToyButton variant="ghost" size="s" disabled={index === null || index >= list.length - 1} onClick={() => onIndex((index ?? 0) + 1)}>Suivante</ToyButton>
          <ToyButton variant="primary" size="s" onClick={onClose}>Fermer</ToyButton>
        </>
      }
    >
      {d && <img className="solo-zoom" src={d.url} alt={`Case ${(index ?? 0) + 1}`} />}
    </ToyDialog>
  );
}

/** Progression de la BD: cases survivantes en miniatures, case en cours mise en évidence, cases à venir vides. */
function SoloBoard({ survivors, total, current, celebrate = false }: { survivors: readonly SoloDrawing[]; total: number; current: number; celebrate?: boolean }) {
  const [zoom, setZoom] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  if (isCompact(total)) {
    // Formats longs: compteur, barre, dernières cases survivantes et accès à la planche complète (jamais 64 miniatures d'un coup).
    const tail = tailIndexes(survivors.length).map((i) => ({
      index: i,
      node: <button type="button" aria-label={`Revoir la case ${i + 1}`} onClick={() => setZoom(i)}><img src={survivors[i]!.url} alt="" /></button>,
    }));
    return (
      <div className="solo-board solo-board--long">
        <LongProgress total={total} current={current} done={survivors.length} tail={tail} onOpen={() => setAll(true)} />
        <Zoom list={survivors} total={total} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} />
        <ToyDialog open={all} title="La BD jusqu’ici" onClose={() => setAll(false)} actions={<ToyButton variant="primary" onClick={() => setAll(false)}>Fermer</ToyButton>}>
          {all && <SoloPages list={survivors} total={total} current={current} />}
        </ToyDialog>
      </div>
    );
  }
  return (
    <div className="solo-board">
      <p className="solo-board__label">Case {current} sur {total}</p>
      <ol className="solo-board__slots" style={{ ['--cols' as string]: boardColumns(total) }} aria-label="Progression de la BD">
        {Array.from({ length: total }, (_, i) => {
          const d = survivors[i];
          const isNew = celebrate && d && i === survivors.length - 1;
          return (
            <li key={i} className={`solo-board__slot ${d ? 'is-done' : i + 1 === current ? 'is-current' : 'is-todo'} ${isNew ? 'is-new' : ''}`}>
              {d ? (
                <button type="button" className="solo-board__thumb" aria-label={`Revoir la case ${i + 1}`} onClick={() => setZoom(i)}>
                  <img src={d.url} alt="" />
                </button>
              ) : (
                <span className="solo-board__empty" aria-label={i + 1 === current ? `Case ${i + 1}, en cours` : `Case ${i + 1}, à venir`}>{i + 1}</span>
              )}
            </li>
          );
        })}
      </ol>
      <Zoom list={survivors} total={total} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} />
    </div>
  );
}

function Constraints({ game, onBegin, onQuit }: { game: G; onBegin: () => void; onQuit: () => void }) {
  const [pile, face] = game.step!.constraints;
  const last = game.position === game.format.cases - 1;
  const repeated = game.step!.repeated.length > 0;
  return (
    <Frame title={game.theme} onQuit={onQuit}>
      <SoloBoard survivors={game.survivors} total={game.format.cases} current={game.position} celebrate />
      <ChiefSays mood={repeated ? 'mocking' : 'stern'} line={repeated ? againLine(game.position) : CHIEF.constraints} />
      <div className="solo-versus solo-versus--cards">
        {([['pile', pile], ['face', face]] as const).map(([side, k]) => (
          <section key={side} className={`solo-card solo-card--${side}`} data-side={side} aria-label={`${sideLabel(side)}, proposition ${letterOf(side)}`}>
            <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)}</span>
            <FamilyIcon family={k.family} size={60} />
            <p className="solo-card__rule">{k.text}</p>
          </section>
        ))}
      </div>
      <div className="solo-cta">
        <ToyButton variant="primary" size="xl" icon="pencil" block onClick={onBegin}>Commencer par {sideLabel('pile')}</ToyButton>
        <p className="hint">Tu dessineras les deux, {sideLabel('pile')} puis {sideLabel('face')}.{last ? ' Ensuite: la dernière case.' : ''}</p>
      </div>
    </Frame>
  );
}

/** Lancement de la partie: le thème réellement tiré, la première case libre. Aucun nouveau tirage à la confirmation. */
function LaunchBriefing({ game, onReady, onQuit }: { game: G; onReady: () => void; onQuit: () => void }) {
  return (
    <Frame title="Solo" subtitle={`${game.format.cases} cases`} onQuit={onQuit}>
      <Briefing
        theme={game.theme}
        step={`${caseOf(game)} — ${BRIEFING.intro.name}`}
        lead={<ChiefSays mood="neutral" line={BRIEFING.intro.chief} />}
        onReady={onReady}
      >
        <SoloBoard survivors={game.survivors} total={game.format.cases} current={game.position} />
        <ul className="bf-lines">{BRIEFING.intro.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </Briefing>
    </Frame>
  );
}

/** Briefing d'une proposition: Pile (1/2) puis Face (2/2) repartent de la MÊME dernière case survivante. */
function SideBriefing({ game, side, onReady, onQuit }: { game: G; side: Side; onReady: () => void; onQuit: () => void }) {
  const k = game.step!.constraints[side === 'pile' ? 0 : 1];
  const last = game.survivors.length;
  const survivor = game.survivors[last - 1]!;
  const pile = side === 'pile';
  return (
    <Frame title={game.theme} onQuit={onQuit}>
      <Briefing
        eyebrow="Solo"
        step={`${caseOf(game)} — Proposition ${sideLabel(side)} (${pile ? 1 : 2}/2)`}
        onReady={onReady}
        lead={pile ? undefined : (
          <p className="bf-locked" role="status"><PixelIcon name="lock" size={22} /><span><strong>Proposition {sideLabel('pile')} validée !</strong> Elle est verrouillée.</span></p>
        )}
      >
        <ChiefSays mood={pile ? 'stern' : 'neutral'} line={pile ? pileLine(game.position) : faceLine(game.position)} />
        <BriefingRecap caption={`Dernière case survivante : case ${last}`}>
          <img src={survivor.url} alt={`Dernière case survivante, case ${last}`} />
        </BriefingRecap>
        <h3 className="bf-label">Ta contrainte</h3>
        <section className={`solo-card solo-card--${side} bf-constraint`} data-side={side} aria-label={`${sideLabel(side)}, proposition ${letterOf(side)}`}>
          <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)}</span>
          <FamilyIcon family={k.family} size={60} />
          <p className="solo-card__rule">{k.text}</p>
        </section>
        <p className="hint">{pile ? `Tu dessineras ${sideLabel('face')} juste après.` : 'Repars de la dernière case survivante et imagine une autre suite.'}</p>
      </Briefing>
    </Frame>
  );
}

/** Dernière case: une seule proposition, aucune contrainte, aucune pièce. */
function FinalBriefing({ game, onReady, onQuit }: { game: G; onReady: () => void; onQuit: () => void }) {
  const last = game.survivors.length;
  const survivor = game.survivors[last - 1]!;
  return (
    <Frame title={game.theme} onQuit={onQuit}>
      <Briefing eyebrow="Solo" step={BRIEFING.final.title} onReady={onReady} lead={<ChiefSays mood="stern" line={BRIEFING.final.chief} />}>
        <SoloBoard survivors={game.survivors} total={game.format.cases} current={game.position} />
        <BriefingRecap caption={`Dernière case survivante : case ${last}`}>
          <img src={survivor.url} alt={`Dernière case survivante, case ${last}`} />
        </BriefingRecap>
        <ul className="bf-lines bf-lines--points">{BRIEFING.final.points.map((p) => <li key={p}><PixelIcon name="check" size={18} />{p}</li>)}</ul>
      </Briefing>
    </Frame>
  );
}

function JokerCard({ left, used, onUse }: { left: number; used: boolean; onUse: () => void }) {
  const live = !used && left > 0;
  return (
    <div className={`solo-joker ${used ? 'is-used' : ''} ${left === 0 && !used ? 'is-empty' : ''}`} data-testid="joker-card">
      <button type="button" className="solo-joker__card" disabled={!live} aria-label="Utiliser un Joker" onClick={onUse}>
        <PixelIcon name="swap" size={36} />
        <strong>JOKER</strong>
      </button>
      <p className="solo-joker__count" data-testid="jokers">{used ? `Joker utilisé · Jokers restants : ${left}` : `Jokers restants : ${left}`}</p>
    </div>
  );
}

function Flip({ game, jokerSeen, onFlip, onJoker, onAccept, onQuit }: {
  game: G; jokerSeen: { current: boolean }; onFlip: () => void; onJoker: () => void; onAccept: () => void; onQuit: () => void;
}) {
  const step = game.step!;
  // Le Joker est expliqué une seule fois, à la première occasion de l'utiliser.
  const [explainJoker] = useState(() => !jokerSeen.current && game.jokersLeft > 0);
  useEffect(() => {
    if (game.jokersLeft > 0) jokerSeen.current = true;
  }, [game.jokersLeft, jokerSeen]);
  const [coining, setCoining] = useState(false);
  const clicked = useRef(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const toss = () => {
    if (clicked.current) return;
    clicked.current = true;
    onFlip();
    if (reducedMotion()) return;
    setCoining(true);
    timer.current = window.setTimeout(() => setCoining(false), 1300);
  };

  const flipped = game.phase === 'verdict';
  const revealed = flipped && !coining;
  const winner = step.winner;
  const nextIsLast = game.position + 1 >= game.format.cases;
  const mood: Mood = !revealed ? 'neutral' : step.jokerUsed ? 'surprised' : 'pleased';
  const line = !revealed ? CHIEF.keepOne : step.jokerUsed ? CHIEF.jokered : `${CHIEF.flipped} ${CHIEF.kept}`;
  const hasJokers = game.format.jokers > 0;

  return (
    <Frame title={game.theme} onQuit={onQuit}>
      <SoloBoard survivors={game.survivors} total={game.format.cases} current={game.position} />
      <ChiefSays mood={mood} line={line} />
      <div className="solo-versus solo-versus--arena" data-winner={revealed ? winner ?? '' : ''} data-joker-used={step.jokerUsed ? 'oui' : 'non'}>
        {([['pile', step.pile!, step.constraints[0]], ['face', step.face!, step.constraints[1]]] as const).map(([side, d, k]) => (
          <figure key={side} className={`solo-card solo-card--${side} solo-card--${side}-slot ${revealed ? (winner === side ? 'is-winner' : 'is-loser') : ''}`} data-side={side}>
            <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)} · {letterOf(side)}</span>
            <img className="solo-card__img" src={d.url} alt={`Proposition ${sideLabel(side)}`} />
            <figcaption>{k.text}</figcaption>
            {revealed && <strong className="solo-card__verdict">{winner === side ? 'Case survivante' : 'Éliminée'}</strong>}
          </figure>
        ))}
        <div className="solo-coin" data-state={flipped ? (coining ? 'flipping' : 'done') : 'idle'}>
          <Coin side={step.flip ?? 'pile'} flipping={coining} mystery={!flipped} />
          {game.phase === 'flip' && <ToyButton variant="primary" size="l" icon="play" onClick={toss}>Lancer la pièce</ToyButton>}
          {revealed && step.flip && (
            <p className={`solo-coin__result solo-coin__result--${step.flip}`} role="status">
              {step.jokerUsed ? `La pièce avait désigné ${sideLabel(step.flip)}.` : `${sideLabel(step.flip)} !`}
            </p>
          )}
        </div>
      </div>
      {revealed && (
        <div className="solo-actions">
          {hasJokers && <JokerCard left={game.jokersLeft} used={step.jokerUsed} onUse={onJoker} />}
          {canUseJoker(game) && explainJoker && <p className="imp-notice" role="status">Un Joker inverse ce verdict (sans nouveau tirage), une seule fois par case. Il ne revient jamais.</p>}
          <div className="row-buttons">
            {canUseJoker(game) ? (
              <ToyButton variant="primary" size="l" icon="check" onClick={onAccept}>Accepter le verdict</ToyButton>
            ) : (
              <ToyButton variant="primary" size="l" icon="check" onClick={onAccept}>{nextIsLast ? 'Dernière case' : 'Case suivante'}</ToyButton>
            )}
          </div>
        </div>
      )}
    </Frame>
  );
}

/** La planche finale: les cases se révèlent l'une après l'autre (« Tout afficher » passe l'animation), chacune s'agrandit au toucher. */
function Sheet({ list, total }: { list: readonly SoloDrawing[]; total: number }) {
  const compact = isCompact(total);
  // Formats longs: pas de révélation case par case (64 × 0,4 s), planche par groupes de 16.
  const [shown, setShown] = useState(() => (reducedMotion() || compact ? list.length : 0));
  const [zoom, setZoom] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const { from, to } = compact ? pageSlice(page, total) : { from: 0, to: list.length };
  useEffect(() => {
    if (shown >= list.length) return;
    const t = window.setTimeout(() => setShown((n) => n + 1), 420);
    return () => window.clearTimeout(t);
  }, [shown, list.length]);
  const cols = total === 4 ? 2 : total <= 8 ? 3 : 4;
  return (
    <div className="solo-sheet-wrap">
      <ol className="solo-sheet" style={{ ['--cols' as string]: cols }} aria-label="La BD finale" data-total={total}>
        {list.slice(from, to).map((d, k) => {
          const i = from + k;
          return (
            <li key={i} className={`solo-sheet__cell ${i < shown ? 'is-shown' : ''}`}>
              {i < shown ? (
                <button type="button" aria-label={`Agrandir la case ${i + 1}`} onClick={() => setZoom(i)}>
                  <img src={d.url} alt={`Case ${i + 1}`} />
                  <span className="solo-sheet__no">{i + 1}</span>
                </button>
              ) : (
                <span className="solo-sheet__back" aria-hidden="true">?</span>
              )}
            </li>
          );
        })}
      </ol>
      {compact && <PageNav page={page} total={total} onPage={setPage} />}
      {shown < list.length && <ToyButton variant="ghost" size="s" onClick={() => setShown(list.length)}>Tout afficher</ToyButton>}
      <Zoom list={list.slice(0, shown)} total={total} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} />
    </div>
  );
}

function Final({ game, exported, busy, error, files, onExport, onReplay, onHome }: {
  game: G; exported: boolean; busy: boolean; error: string | null; files: SheetFile[] | null; onExport: () => void; onReplay: () => void; onHome: () => void;
}) {
  return (
    <>
      <ScreenHeader title="C’est dans la boîte !" subtitle={game.theme} tone="lavender" />
      <div className="screen solo-final">
        <ChiefSays mood="pleased" line={CHIEF.done} />
        <p className="solo-final__count" data-testid="final-count">{plural(game.survivors.length, 'case', 'cases')}</p>
        <Sheet list={game.survivors} total={game.survivors.length} />
        <div className="solo-final__keep">
          <ToyButton variant="primary" size="xl" icon="download" block disabled={busy} onClick={onExport}>{busy ? 'Préparation…' : 'Garder ma BD'}</ToyButton>
          <p className="hint">{exported ? 'BD exportée ✓ Tu peux la garder une autre fois si tu veux.' : 'Cette BD disparaît quand tu quittes cet écran : garde-la en image (PNG).'}</p>
        </div>
        {files && <SheetFiles files={files} />}
        <div className="row-buttons">
          <ToyButton variant="soft" icon="rotate" onClick={onReplay}>Rejouer</ToyButton>
          <ToyButton variant="ghost" icon="home" onClick={onHome}>Retour à l’accueil</ToyButton>
        </div>
        {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      </div>
    </>
  );
}

function SoloPlay({ cases, onReplay }: { cases: number; onReplay: () => void }) {
  const [game, setGame] = useState<G>(() => newSoloGame<SoloDrawing>(cases, systemRng));
  const ref = useRef(game);
  // `leaving`: ce que le joueur tentait de faire quand on lui demande confirmation.
  const [leaving, setLeaving] = useState<null | 'quit' | 'home' | 'replay'>(null);
  const [exported, setExported] = useState(false);
  const sheet = useSheetFiles();
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const guardOff = useRef(false);
  const toRelease = useRef<SoloDrawing[]>([]);
  const jokerSeen = useRef(false);
  // Étape de dessin dont le briefing est confirmé (état de présentation, jamais enregistré).
  const [ready, setReady] = useState<string | null>(null);

  // Une action illégale (double clic, rejeu) est ignorée: l'état reste celui du moteur.
  const act = (fn: (g: G) => G) => {
    try {
      const next = fn(ref.current);
      ref.current = next;
      setGame(next);
    } catch (e) {
      if (!(e instanceof SoloError)) throw e;
    }
  };

  // Les dessins que l'état ne référence plus (proposition perdante) sont libérés après le rendu qui ne les affiche plus.
  useEffect(() => {
    for (const d of toRelease.current.splice(0)) d.release();
  }, [game]);
  useEffect(() => () => {
    for (const d of heldDrawings(ref.current)) d.release();
    for (const d of toRelease.current.splice(0)) d.release();
  }, []);

  // En cours de partie, ou BD terminée mais pas encore gardée: quitter demande confirmation.
  const unsaved = game.phase === 'done' && !exported;
  useLeaveGuard(!isOver(game) || unsaved, () => setLeaving(game.phase === 'done' ? 'home' : 'quit'), guardOff);

  const abandon = () => {
    guardOff.current = true;
    const dropped = heldDrawings(ref.current);
    const next = abandonGame(ref.current);
    ref.current = next;
    setGame(next);
    toRelease.current.push(...dropped);
    setLeaving(null);
    go({ name: 'home' });
  };
  const home = () => {
    guardOff.current = true;
    setLeaving(null);
    go({ name: 'home' });
  };
  const replay = () => {
    guardOff.current = true;
    setLeaving(null);
    onReplay();
  };
  const askHome = () => (unsaved ? setLeaving('home') : home());
  const askReplay = () => (unsaved ? setLeaving('replay') : replay());

  const exportSheet = async () => {
    setExportBusy(true);
    setExportError(null);
    try {
      const g = ref.current;
      const images = await Promise.all(g.survivors.map((d) => createImageBitmap(new Blob([d.png as BlobPart], { type: 'image/png' }))));
      try {
        sheet.deliver(await sheetFiles(images, g.theme, [], SHEET_FOOTER_SOLO));
      } finally {
        for (const i of images) i.close();
      }
      setExported(true);
    } catch {
      setExportError('L’export n’a pas pu être préparé: réessaie.');
    } finally {
      setExportBusy(false);
    }
  };

  const validate = (png: Uint8Array) => act((g) => submitDrawing(g, new SoloDrawing(png), systemRng));
  const accept = () => {
    const step = ref.current.step;
    if (step && ref.current.phase === 'verdict') toRelease.current.push((step.winner === 'pile' ? step.face : step.pile)!);
    act((g) => acceptVerdict(g, systemRng));
  };
  const quit = () => setLeaving('quit');
  // Le briefing précède chaque éditeur; une fois confirmé pour CETTE étape, l'éditeur reste monté jusqu'à la validation.
  const id = stepId(game);
  const briefed = id !== null && ready === id;
  const confirm = () => setReady(id);

  let screen: ReactNode;
  switch (game.phase) {
    case 'draw_intro':
      screen = briefed
        ? <DrawStep key="intro" game={game} label="introduction libre" line={CHIEF.theme} onValidate={validate} onQuit={quit} />
        : <LaunchBriefing key="b-intro" game={game} onReady={confirm} onQuit={quit} />;
      break;
    case 'constraints':
      screen = <Constraints key={`c${game.position}`} game={game} onBegin={() => act(beginDrawing)} onQuit={quit} />;
      break;
    case 'draw_a':
    case 'draw_b': {
      const side: Side = game.phase === 'draw_a' ? 'pile' : 'face';
      const rule = game.step!.constraints[side === 'pile' ? 0 : 1].text;
      screen = !briefed ? <SideBriefing key={`b-${id}`} game={game} side={side} onReady={confirm} onQuit={quit} /> : <DrawStep key={`${game.position}${side}`} game={game} label={`proposition ${letterOf(side)}`} side={side} rule={rule} line={game.phase === 'draw_a' ? CHIEF.constraints : CHIEF.keepOne} onValidate={validate} onQuit={quit} />;
      break;
    }
    case 'flip':
    case 'verdict':
      screen = (
        <Flip
          key={`f${game.position}`}
          game={game}
          jokerSeen={jokerSeen}
          onFlip={() => act((g) => flipCoin(g, systemRng))}
          onJoker={() => act(spendJoker)}
          onAccept={accept}
          onQuit={quit}
        />
      );
      break;
    case 'draw_final':
      screen = briefed
        ? <DrawStep key="final" game={game} label="conclusion libre" line={CHIEF.last} onValidate={validate} onQuit={quit} />
        : <FinalBriefing key="b-final" game={game} onReady={confirm} onQuit={quit} />;
      break;
    case 'done':
      screen = <Final game={game} exported={exported} busy={exportBusy} error={exportError} files={sheet.files} onExport={() => void exportSheet()} onReplay={askReplay} onHome={askHome} />;
      break;
    default:
      screen = null;
  }

  const finished = game.phase === 'done';
  return (
    <>
      {screen}
      <ToyDialog
        open={leaving !== null}
        title={finished ? 'Quitter sans garder ta BD ?' : 'Quitter la partie ?'}
        tone="error"
        onClose={() => setLeaving(null)}
        actions={
          finished ? (
            <>
              <ToyButton variant="primary" icon="download" disabled={exportBusy} onClick={() => void exportSheet().then(() => setLeaving(null))}>Garder ma BD</ToyButton>
              <ToyButton variant="danger" onClick={leaving === 'replay' ? replay : home}>{leaving === 'replay' ? 'Recommencer quand même' : 'Quitter quand même'}</ToyButton>
            </>
          ) : (
            <>
              <ToyButton variant="primary" onClick={() => setLeaving(null)}>Continuer à jouer</ToyButton>
              <ToyButton variant="danger" onClick={abandon}>Abandonner la partie</ToyButton>
            </>
          )
        }
      >
        <p className="plain-text">{finished ? 'Ta BD n’est pas enregistrée : elle disparaît pour de bon dès que tu quittes cet écran.' : 'Si tu quittes cette partie, ta BD sera définitivement perdue.'}</p>
      </ToyDialog>
    </>
  );
}

/** Route `#/solo[/cases]`: aucun compte, aucun serveur, aucune donnée conservée. */
export default function SoloRoute({ cases }: { cases: number }) {
  const [run, setRun] = useState(0);
  useEffect(() => {
    const before = document.title;
    document.title = 'Cases Impro · Solo';
    return () => {
      document.title = before;
    };
  }, []);
  return (
    <div className="app-shell imp-shell solo">
      <main>
        <SoloPlay key={run} cases={cases} onReplay={() => setRun((n) => n + 1)} />
      </main>
    </div>
  );
}

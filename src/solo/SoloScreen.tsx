import { useEffect, useRef, useState, type ReactNode } from 'react';
import { go } from '../app/router';
import { previewPng } from '../editor/export';
import { EditorSession } from '../editor/session';
import { EditorWorkspace } from '../editor/ui/EditorWorkspace';
import { download, safeName, sheetPng } from '../impro/exports';
import { ScreenHeader, ToyButton, ToyCard, ToyDialog } from '../ui';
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

/** Parole du Rédacteur en chef: une réplique courte, jamais un dialogue. */
function Chief({ line }: { line: string }) {
  return (
    <ToyCard tone="yellow" className="solo-chief" title="Le Rédacteur en chef" icon="book">
      <p className="solo-chief__line" role="status">« {line} »</p>
    </ToyCard>
  );
}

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

function Strip({ list, total, next }: { list: readonly SoloDrawing[]; total: number; next?: number }) {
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

function Frame({ title, subtitle, onQuit, children }: { title: string; subtitle: string; onQuit: () => void; children: ReactNode }) {
  return (
    <>
      <ScreenHeader title={title} subtitle={subtitle} tone="lavender" right={<ToyButton variant="soft" size="s" iconOnly icon="close" aria-label="Quitter la partie" onClick={onQuit} />} />
      <div className="screen">{children}</div>
    </>
  );
}

function Constraints({ game, onBegin, onQuit }: { game: G; onBegin: () => void; onQuit: () => void }) {
  const [pile, face] = game.step!.constraints;
  const last = game.position === game.format.cases - 1;
  return (
    <Frame title="Solo" subtitle={`Case ${game.position}/${game.format.cases} · ${game.theme}`} onQuit={onQuit}>
      <Chief line={game.step!.repeated.length ? againLine(game.position) : CHIEF.constraints} />
      <div className="solo-versus">
        {([['pile', pile], ['face', face]] as const).map(([side, k]) => (
          <section key={side} className={`solo-card solo-card--${side}`} data-side={side}>
            <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)} · proposition {letterOf(side)}</span>
            <p className="solo-card__rule">{k.text}</p>
          </section>
        ))}
      </div>
      <p className="hint">Tu vas dessiner les deux propositions, l’une après l’autre, à partir de la même histoire. Je n’en garderai qu’une.{last ? ' Ensuite: la dernière case.' : ''}</p>
      <div className="row-buttons">
        <ToyButton variant="primary" size="l" icon="pencil" onClick={onBegin}>Dessiner {sideLabel('pile')}</ToyButton>
      </div>
      {game.survivors.length > 0 && (
        <>
          <h2 className="imp-title">La BD jusqu’ici</h2>
          <Strip list={game.survivors} total={game.format.cases} next={game.position} />
        </>
      )}
    </Frame>
  );
}

/** Pièce virtuelle: un mouvement court (aucun mouvement si l'utilisateur le demande), jamais bloquant. */
function Coin({ side, flipping }: { side: Side; flipping: boolean }) {
  return (
    <div className={`solo-coin ${flipping ? 'is-flipping' : ''}`} data-side={side} role="img" aria-label={flipping ? 'La pièce tourne' : `La pièce montre ${sideLabel(side)}`}>
      <div className="solo-coin__disc">
        <span className="solo-coin__face">PILE</span>
        <span className="solo-coin__face solo-coin__face--face">FACE</span>
      </div>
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
  const line = !revealed ? CHIEF.keepOne : step.jokerUsed ? CHIEF.jokered : `${CHIEF.flipped} ${CHIEF.kept}`;

  return (
    <Frame title="Solo" subtitle={`Case ${game.position}/${game.format.cases} · ${game.theme}`} onQuit={onQuit}>
      <Chief line={line} />
      <div className="solo-versus" data-winner={revealed ? winner ?? '' : ''} data-joker-used={step.jokerUsed ? 'oui' : 'non'}>
        {([['pile', step.pile!, step.constraints[0]], ['face', step.face!, step.constraints[1]]] as const).map(([side, d, k]) => (
          <figure key={side} className={`solo-card solo-card--${side} ${revealed ? (winner === side ? 'is-winner' : 'is-loser') : ''}`} data-side={side}>
            <span className={`solo-badge solo-badge--${side}`}>{sideLabel(side)} · {letterOf(side)}</span>
            <img className="imp-thumb" src={d.url} alt={`Proposition ${sideLabel(side)}`} />
            <figcaption>{k.text}</figcaption>
            {revealed && <strong className="solo-card__verdict">{winner === side ? 'Elle reste' : 'Éliminée'}</strong>}
          </figure>
        ))}
      </div>
      {game.phase === 'flip' && (
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="play" onClick={toss}>Lancer la pièce</ToyButton>
        </div>
      )}
      {flipped && step.flip && <Coin side={step.flip} flipping={coining} />}
      {revealed && (
        <>
          {game.format.jokers > 0 && <p className="hint" data-testid="jokers">Jokers restants : {game.jokersLeft}</p>}
          {canUseJoker(game) && explainJoker && <p className="imp-notice" role="status">Un Joker inverse ce verdict (sans nouveau tirage), une seule fois par case. Il ne revient jamais.</p>}
          <div className="row-buttons">
            {canUseJoker(game) ? (
              <>
                <ToyButton variant="primary" icon="check" onClick={onAccept}>Accepter le verdict</ToyButton>
                <ToyButton variant="soft" icon="swap" onClick={onJoker}>Utiliser un Joker</ToyButton>
              </>
            ) : (
              <ToyButton variant="primary" icon="check" onClick={onAccept}>{nextIsLast ? 'Dernière case' : 'Case suivante'}</ToyButton>
            )}
          </div>
        </>
      )}
    </Frame>
  );
}

function Final({ game, onReplay, onHome }: { game: G; onReplay: () => void; onHome: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exportSheet = async () => {
    setBusy(true);
    setError(null);
    try {
      const images = await Promise.all(game.survivors.map((d) => createImageBitmap(new Blob([d.png as BlobPart], { type: 'image/png' }))));
      download(await sheetPng(images, game.theme, [], 'Une BD Cases Impro dessinée en solo.'), `cases-impro-solo-${safeName(game.theme)}.png`);
    } catch {
      setError('L’export n’a pas pu être préparé: réessaie.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ScreenHeader title="Ta BD" subtitle={game.theme} tone="lavender" />
      <div className="screen">
        <Chief line={CHIEF.done} />
        <ToyCard tone="green" title={game.theme} icon="star">
          <p className="plain-text" data-testid="final-count">{plural(game.survivors.length, 'case', 'cases')}</p>
        </ToyCard>
        <ol className="imp-strip imp-strip--final" aria-label="La BD finale">
          {game.survivors.map((d, i) => (
            <li key={i} className="imp-strip__slot is-filled">
              <img className="imp-thumb" src={d.url} alt={`Case ${i + 1}`} />
              <span className="imp-strip__no">{i + 1}</span>
            </li>
          ))}
        </ol>
        <div className="row-buttons">
          <ToyButton variant="primary" icon="download" disabled={busy} onClick={() => void exportSheet()}>{busy ? 'Préparation…' : 'Exporter ma BD'}</ToyButton>
          <ToyButton variant="soft" icon="rotate" onClick={onReplay}>Rejouer</ToyButton>
          <ToyButton variant="ghost" icon="home" onClick={onHome}>Retour à l’accueil</ToyButton>
        </div>
        <p className="hint">Cette BD n’existe que sur cet écran: elle disparaît quand tu le quittes. Exporte-la si tu veux la garder.</p>
        {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      </div>
    </>
  );
}

function SoloPlay({ cases, onReplay }: { cases: number; onReplay: () => void }) {
  const [game, setGame] = useState<G>(() => newSoloGame<SoloDrawing>(cases, systemRng));
  const ref = useRef(game);
  const [leaving, setLeaving] = useState(false);
  const guardOff = useRef(false);
  const toRelease = useRef<SoloDrawing[]>([]);
  const jokerSeen = useRef(false);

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

  useLeaveGuard(!isOver(game), () => setLeaving(true), guardOff);

  const abandon = () => {
    guardOff.current = true;
    const dropped = heldDrawings(ref.current);
    const next = abandonGame(ref.current);
    ref.current = next;
    setGame(next);
    toRelease.current.push(...dropped);
    setLeaving(false);
    go({ name: 'home' });
  };
  const home = () => {
    guardOff.current = true;
    go({ name: 'home' });
  };
  const validate = (png: Uint8Array) => act((g) => submitDrawing(g, new SoloDrawing(png), systemRng));
  const accept = () => {
    const step = ref.current.step;
    if (step && ref.current.phase === 'verdict') toRelease.current.push((step.winner === 'pile' ? step.face : step.pile)!);
    act((g) => acceptVerdict(g, systemRng));
  };
  const quit = () => setLeaving(true);

  let screen: ReactNode;
  switch (game.phase) {
    case 'draw_intro':
      screen = <DrawStep key="intro" game={game} label="introduction libre" line={CHIEF.theme} onValidate={validate} onQuit={quit} />;
      break;
    case 'constraints':
      screen = <Constraints key={`c${game.position}`} game={game} onBegin={() => act(beginDrawing)} onQuit={quit} />;
      break;
    case 'draw_a':
    case 'draw_b': {
      const side: Side = game.phase === 'draw_a' ? 'pile' : 'face';
      const rule = game.step!.constraints[side === 'pile' ? 0 : 1].text;
      screen = <DrawStep key={`${game.position}${side}`} game={game} label={`proposition ${letterOf(side)}`} side={side} rule={rule} line={game.phase === 'draw_a' ? CHIEF.constraints : CHIEF.keepOne} onValidate={validate} onQuit={quit} />;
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
      screen = <DrawStep key="final" game={game} label="conclusion libre" line={CHIEF.last} onValidate={validate} onQuit={quit} />;
      break;
    case 'done':
      screen = <Final game={game} onReplay={onReplay} onHome={home} />;
      break;
    default:
      screen = null;
  }

  return (
    <>
      {screen}
      <ToyDialog
        open={leaving}
        title="Quitter la partie ?"
        tone="error"
        onClose={() => setLeaving(false)}
        actions={
          <>
            <ToyButton variant="primary" onClick={() => setLeaving(false)}>Continuer à jouer</ToyButton>
            <ToyButton variant="danger" onClick={abandon}>Abandonner la partie</ToyButton>
          </>
        }
      >
        <p className="plain-text">Si tu quittes cette partie, ta BD sera définitivement perdue.</p>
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

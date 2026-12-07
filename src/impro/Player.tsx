import { useEffect, useRef, useState } from 'react';
import { go } from '../app/router';
import { previewPng } from '../editor/export';
import { EditorSession } from '../editor/session';
import { EditorWorkspace } from '../editor/ui/EditorWorkspace';
import { PageFrame } from '../ui/Page';
import { voteEnabled, IMAGE_HINTS, type ImgStatus } from './images';
import { ToyButton, ToyCard, ToyDialog } from '../ui';
import { cancelGame, castVote, leaveGame, startGame, submitProposal, uploadProposal } from './api';
import { ExportPanel } from './ExportPanel';
import { errorText } from './forms';
import { CoinGate, CoinReplay } from './CoinVerdict';
import { isCompact } from './long';
import { CasesPager, PlayerChips, ProposalCard, Strip, Timer, basePath, CopyButton, useImproImages, viewImagePaths } from './parts';
import { ACTION_TEXTS, COIN_TEXTS, STEP_TITLES, improLink, methodNote, phaseSummary } from './steps';
import type { ImproView } from './types';
import { RoundsButton } from './Rounds';
import { useImproGame } from './useGame';
import { AsyncBody } from './async/Screens';
import type { Ctx } from './async/ctx';
import { discovery } from './async/progress';
import { markSeen, useSeenCount } from './async/seen';
import { openCard, rulesConfig } from './rules/cards';
import { RulesDeck } from './rules/RulesDeck';

const nonWhite = (pixels: Uint8Array) => pixels.reduce((n, v) => n + (v ? 1 : 0), 0);
const home = () => go({ name: 'games' });

export function PlayerScreen({ id }: { id: string }) {
  const { view, error, offset, refresh, apply } = useImproGame(id);
  const images = useImproImages(view ? viewImagePaths(view) : []);
  // Le dessin en cours n'est jamais retiré brutalement: si la phase se termine pendant qu'on dessine, l'éditeur reste avec un message.
  const [editing, setEditing] = useState<number | null>(null);
  const [declined, setDeclined] = useState<number | null>(null);
  const action = view?.my_action;
  // Multi asynchrone: au retour dans une partie, le verdict pas encore découvert passe avant l'éditeur ou le vote.
  const seen = useSeenCount(view?.mode === 'async' ? view.id : null);
  const isAsync = !!view && view.mode === 'async' && view.is_player;
  const found = view && isAsync && view.status !== 'lobby' && (action === 'draw' || action === 'vote') ? discovery(view, seen) : null;
  // Briefing « Je suis prêt ! » confirmé pour CETTE case de CETTE partie (état de présentation, jamais enregistré, aucun appel serveur).
  const briefKey = view ? `${view.id}:${view.position}` : null;
  const [briefed, setBriefed] = useState<string | null>(null);
  const needsBrief = !!view && isAsync && !found && action === 'draw' && view.status === 'drawing' && briefed !== briefKey && declined !== view.position;
  useEffect(() => {
    if (view && !found && !needsBrief && action === 'draw' && view.status === 'drawing' && editing === null && declined !== view.position) setEditing(view.position);
  }, [view, found, needsBrief, action, editing, declined]);
  // Les verdicts affichés sans question (attente, fin) comptent comme découverts.
  useEffect(() => {
    if (view && isAsync && !found && editing === null) markSeen(view.id, view.cases.length);
  }, [view, isAsync, found, editing]);

  if (!view) {
    return (
      <PageFrame title="Cases Impro" subtitle="Connexion à la partie…" tone="lavender" backHref="#/games">
        <p className="hint" role="status">{error ?? 'Chargement…'}</p>
        {error && <ToyButton variant="soft" icon="rotate" onClick={() => void refresh()}>Réessayer</ToyButton>}
      </PageFrame>
    );
  }
  const ctx: Ctx = { view, offset, images, apply };
  const late = editing !== null && (action !== 'draw' || view.position !== editing);
  if (editing !== null && view.my_proposal?.position !== editing) {
    return <DrawView {...ctx} late={late} onLeave={() => { setDeclined(editing); setEditing(null); }} onSent={(v) => { apply(v); setEditing(null); }} />;
  }
  return (
    <PageFrame
      title={view.theme ?? 'Cases Impro'}
      subtitle={view.mode === 'async' ? undefined : phaseSummary(view)}
      tone="lavender"
      right={<ToyButton variant="soft" size="s" iconOnly icon="home" aria-label="Mes parties" onClick={home} />}
    >
      {error && <p className="imp-notice" role="status">Connexion instable: {error} Ce que tu vois peut avoir quelques secondes de retard.</p>}
      {view.mode === 'async' ? (
        <>
          {view.step === 'lobby' && <Header {...ctx} />}
          <AsyncBody ctx={ctx} found={found} brief={needsBrief ? () => setBriefed(briefKey) : null} onContinue={() => { markSeen(view.id, view.cases.length); setBriefed(briefKey); }} onResume={() => setDeclined(null)} lobby={<Lobby {...ctx} />} />
        </>
      ) : (
        <>
          {openCard(view) === null && <Header {...ctx} />}
          <Step {...ctx} onResume={() => setDeclined(null)} />
        </>
      )}
    </PageFrame>
  );
}

/** Thème, phase, chronomètre et prochaine action: toujours évidents. */
function Header({ view, offset }: Ctx) {
  const playing = view.status === 'drawing' || view.status === 'voting';
  const published = view.recruiting && view.status === 'drawing' && view.my_action === 'wait' && view.is_player;
  return (
    <ToyCard tone="yellow" className="imp-header">
      <p className="imp-header__step">{published ? 'Ton dessin est envoyé' : STEP_TITLES[view.step]}</p>
      {playing && view.mode === 'async' && view.deadline_at && <p className="hint">{published ? 'Fin du délai de dessin dans' : 'Fin du tour dans'}</p>}
      {playing && <Timer view={view} offset={offset} className="imp-header__timer" />}
      <p className="hint">{playing && (view.my_action === 'wait' || view.my_action === 'watch') ? ACTION_TEXTS[view.my_action] : null}</p>
    </ToyCard>
  );
}

function Step(ctx: Ctx & { onResume: () => void }) {
  const { view } = ctx;
  switch (view.step) {
    case 'lobby': {
      // Présentation des règles: l'animateur seul choisit le carton; ici, lecture seule.
      const card = openCard(view);
      return card !== null ? <RulesPresentation view={view} card={card} /> : <Lobby {...ctx} />;
    }
    case 'drawing':
      return <DrawWait {...ctx} onResume={ctx.onResume} />;
    case 'reveal':
      return <Reveal {...ctx} />;
    case 'voting':
      return <Vote {...ctx} />;
    case 'result_hidden':
      return <Suspense {...ctx} />;
    case 'result':
      return <Result {...ctx} />;
    default:
      return <Ended {...ctx} />;
  }
}

/** Présentation des règles diffusée par l'animateur: lecture seule, un participant arrivé en cours de route voit le carton réellement affiché. */
function RulesPresentation({ view, card }: { view: ImproView; card: number }) {
  return (
    <section className="imp-rules-player" aria-label="Présentation des règles du jeu">
      <p className="hint imp-rules-player__lead">{view.host} présente les règles du jeu. La partie n’a pas encore commencé.</p>
      <RulesDeck variant="player" card={card} cfg={rulesConfig(view)} />
    </section>
  );
}

function Lobby({ view, offset, apply }: Ctx) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = improLink(basePath(), 'join', view.invite_token);
  const isAsync = view.mode === 'async';
  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const enough = view.counts.players >= view.min_players;
  return (
    <ToyCard tone="plain" title={`${view.counts.players}/${view.max_players} dessinateurs`} icon="pages">
      <PlayerChips players={view.players} />
      {isAsync ? (
        <>
          <p className="plain-text">La partie démarre dès que les {view.max_players} places sont prises{view.deadline_at ? <>, ou automatiquement dans <Timer view={view} offset={offset} /> s’ils sont au moins {view.min_players}</> : null}.</p>
          <p className="hint">Tu peux fermer l’application: on te prévient quand la partie démarre. {view.visibility === 'open' ? 'Recherche en cours d’autres dessinateurs…' : 'Invite tes amis avec le lien.'}</p>
        </>
      ) : (
        <p className="plain-text">{view.host} lancera la partie quand tout le monde sera là.</p>
      )}
      {view.theme ? <p className="plain-text">Thème : <strong>{view.theme}</strong></p> : <p className="plain-text">Le thème sera dévoilé au lancement.</p>}
      <div className="row-buttons">
        {(view.visibility === 'invite' || !isAsync) && <CopyButton text={url}>Copier le lien d’invitation</CopyButton>}
        {isAsync && view.is_host && (
          <ToyButton variant="primary" size="s" icon="play" disabled={busy || !enough} onClick={() => void run(() => startGame(view.id).then((r) => apply(r.game)))}>Lancer maintenant</ToyButton>
        )}
        {isAsync && view.is_host
          ? <ToyButton variant="danger" size="s" disabled={busy} onClick={() => void run(() => cancelGame(view.id), home)}>Annuler la partie</ToyButton>
          : <ToyButton variant="ghost" size="s" disabled={busy} onClick={() => void run(() => leaveGame(view.id), home)}>Quitter</ToyButton>}
      </div>
      {isAsync && view.is_host && !enough && <p className="hint">Il faut au moins {view.min_players} dessinateurs pour lancer la partie.</p>}
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </ToyCard>
  );
}

/** Dessin envoyé (ou partie suivie): on attend les autres, la BD jusqu'ici reste sous les yeux. */
function DrawWait({ view, images, onResume }: Ctx & { onResume: () => void }) {
  const mine = view.my_proposal && view.my_proposal.position === view.position ? view.proposals.find((p) => p.id === view.my_proposal!.id) : null;
  const last = view.cases.at(-1);
  const lastProposal = last ? view.proposals.find((p) => p.id === last.proposal_id) : null;
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = async () => {
    try {
      await leaveGame(view.id);
      home();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <ToyCard tone={mine ? 'green' : 'plain'} title={mine ? 'Dessin envoyé !' : STEP_TITLES.drawing} icon={mine ? 'check' : 'eye'}>
        <p className="plain-text">{mine ? 'Il est définitif et reste secret jusqu’à la révélation.' : view.my_action === 'watch' ? 'Tu regardes cette partie.' : 'Dessin en cours…'}</p>
        <p className="hint">{view.counts.submitted}/{view.counts.players} dessins terminés{view.mode === 'async' && mine ? ' · tu peux fermer l’application, on te prévient pour la suite' : ''}</p>
        {mine && <div className="imp-mine"><ProposalCard p={mine} images={images} state={{ note: 'Ton dessin' }} /></div>}
        {view.my_action === 'draw' && <div className="row-buttons"><ToyButton variant="primary" icon="pencil" onClick={onResume}>Dessiner ma case</ToyButton></div>}
        <PlayerChips players={view.players} showDone />
      </ToyCard>
      {last && lastProposal && (
        <ToyCard tone="green" title={last.coin ? `${COIN_TEXTS.spoke} Case survivante n°${last.position}` : `Case survivante n°${last.position}`} icon="star">
          <div className="imp-mine"><ProposalCard p={lastProposal} images={images} /></div>
          <p className="hint">Par {last.author}{methodNote(last)}</p>
          {last.coin && <CoinReplay coin={last.coin} winner={last.label} />}
        </ToyCard>
      )}
      <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />
      <div className="row-buttons">
        <RoundsButton view={view} images={images} />
        {view.my_action !== 'watch' && view.is_player && <ToyButton variant="ghost" size="s" onClick={() => setLeaving(true)}>Quitter la partie</ToyButton>}
      </div>
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      <ToyDialog open={leaving} title="Quitter la partie ?" tone="error" onClose={() => setLeaving(false)} actions={<><ToyButton variant="ghost" onClick={() => setLeaving(false)}>Rester</ToyButton><ToyButton variant="danger" onClick={() => void leave()}>Quitter</ToyButton></>}>
        <p className="plain-text">Les autres continueront sans toi. {view.mode === 'async' ? 'Tu ne pourras pas revenir dans cette partie.' : 'Tu pourras la rejoindre à nouveau avec le lien tant qu’il reste de la place.'}</p>
      </ToyDialog>
    </>
  );
}

function Reveal({ view, images }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  return (
    <>
      <p className="imp-lead">{props.length === 2 ? `Découvre les deux propositions. Pas de vote : ${view.host} va lancer la pièce (A = Pile, B = Face).` : `Découvre les propositions. ${view.host} ouvrira bientôt les votes.`}</p>
      <div className="imp-grid">{props.map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
      <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />
    </>
  );
}

function Vote({ view, images, apply }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  const [sel, setSel] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, ImgStatus>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = view.my_vote;
  const canVote = view.my_action === 'vote';
  const send = async () => {
    if (!sel) return;
    setBusy(true);
    setError(null);
    try {
      apply((await castVote(view.id, view.position, sel)).game);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const broken = props.some((p) => !p.mine && status[p.image_path] === 'error');
  return (
    <>
      <p className="imp-lead">{voted ? 'Vote enregistré ✓ En attente du résultat.' : canVote ? 'Touche la proposition que tu préfères, puis confirme. Tu ne peux pas voter pour ton propre dessin.' : 'Les votes sont ouverts.'}</p>
      <div className="imp-grid">
        {props.map((p) => (
          <ProposalCard
            key={p.id}
            p={p}
            images={images}
            interactive
            onStatus={(path, s) => setStatus((m) => (m[path] === s ? m : { ...m, [path]: s }))}
            onPick={canVote && !p.mine && voteEnabled(status[p.image_path]) ? () => setSel(p.id) : undefined}
            state={{ selected: sel === p.id || voted === p.id, note: p.mine ? 'Ton dessin' : voted === p.id ? 'Ton vote' : null }}
          />
        ))}
      </div>
      {broken && <p className="imp-notice" role="status">{IMAGE_HINTS.error}</p>}
      {canVote && (
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="check" disabled={!sel || busy} onClick={() => void send()}>
            {busy ? 'Envoi…' : sel ? `Voter pour ${props.find((p) => p.id === sel)?.label ?? ''}` : 'Choisis une proposition'}
          </ToyButton>
        </div>
      )}
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />
    </>
  );
}

function Suspense({ view, images }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  return (
    <>
      <p className="imp-lead">{view.coin_pending ? `${COIN_TEXTS.tie} ${view.host} va lancer la pièce.` : `Le vote est clos. ${view.host} va dévoiler la case survivante…`}</p>
      <div className="imp-grid imp-grid--dim">{props.map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
    </>
  );
}

function Result({ view, images, offset }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  const winner = props.find((p) => p.selected);
  const current = view.cases.find((c) => c.position === view.position);
  return (
    <CoinGate key={`${view.position}-${view.phase_at}`} coin={current?.coin ?? null} winner={current?.label ?? ''} phaseAt={view.phase_at} offset={offset}>
      {winner && (
        <ToyCard tone="green" title={`Case survivante : ${winner.label}`} icon="star">
          <ProposalCard p={winner} images={images} big />
          <p className="plain-text">{current?.coin ? `${COIN_TEXTS.survivor} ` : ''}Dessinée par <strong>{winner.author}</strong>{current ? methodNote(current) : ''}.</p>
        </ToyCard>
      )}
      <h2 className="imp-title">Les autres propositions</h2>
      <div className="imp-grid">{props.filter((p) => !p.selected).map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
      <Strip cases={view.cases} total={view.total_cases} next={view.position < view.total_cases ? view.position + 1 : null} images={images} />
    </CoinGate>
  );
}

function Ended({ view, images }: Ctx) {
  const done = view.status === 'finished';
  return (
    <>
      <ToyCard tone={done ? 'green' : 'yellow'} title={done ? 'Bravo à tous les dessinateurs !' : view.status === 'expired' ? 'Dessins supprimés' : 'Partie interrompue'} icon={done ? 'star' : 'alert'}>
        {view.cases.length > 0 && <p className="plain-text">{view.cases.length} cases par {[...new Set(view.cases.map((c) => c.author))].join(', ')}.</p>}
        {view.status === 'expired' && <p className="hint">Les dessins de cette partie ont été supprimés du serveur, comme annoncé.</p>}
      </ToyCard>
      <Strip cases={view.cases} total={view.total_cases} images={images} className="imp-strip--final" />
      <ExportPanel view={view} />
      <div className="row-buttons">
        <RoundsButton view={view} images={images} />
        <ToyButton variant="soft" icon="home" onClick={home}>Mes parties</ToyButton>
      </div>
    </>
  );
}

// ───────────── Éditeur ─────────────

function DrawView({ view, offset, images, late, onSent, onLeave }: Ctx & { late: boolean; onSent: (v: ImproView) => void; onLeave: () => void }) {
  const [session] = useState(() => new EditorSession());
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [quit, setQuit] = useState(false);
  const [peek, setPeek] = useState(false);
  const [sending, setSending] = useState(false);
  // Même identifiant d'envoi tant que le dessin ne change pas: une relance ne crée jamais une seconde proposition.
  const attempt = useRef<{ sub: string; version: number } | null>(null);

  const send = async () => {
    setConfirm(false);
    const v = session.getVersion();
    if (!attempt.current || attempt.current.version !== v) attempt.current = { sub: crypto.randomUUID(), version: v };
    setSending(true);
    setNotice(null);
    try {
      const png = await previewPng(session.project);
      const path = await uploadProposal(view.id, attempt.current.sub, png);
      onSent((await submitProposal(view.id, view.position, attempt.current.sub, path)).game);
    } catch (e) {
      setNotice(`${errorText(e)} Ton dessin est conservé tant que cet écran reste ouvert.`);
    } finally {
      setSending(false);
    }
  };

  return (
    <EditorWorkspace
      session={session}
      leading={<ToyButton className="ed-collapse" variant="soft" size="s" icon="back" onClick={() => setQuit(true)} aria-label="Quitter l’éditeur (le dessin en cours est perdu)">Quitter</ToyButton>}
      trailing={(settle) => (
        <ToyButton
          variant="primary"
          size="s"
          icon="check"
          disabled={sending || late}
          onClick={() => {
            settle();
            if (nonWhite(session.project.pixels) === 0) setNotice('Dessine au moins un trait avant d’envoyer.');
            else setConfirm(true);
          }}
        >
          {sending ? 'Envoi…' : 'Envoyer ma case'}
        </ToyButton>
      )}
      brief={
        <div className="imp-brief">
          <strong className="imp-brief__theme">{view.theme}</strong>
          <span className="imp-brief__case">Case {view.position}/{view.total_cases}</span>
          {view.mode === 'async' && view.deadline_at && <span className="imp-brief__case">Fin du tour dans</span>}
          <Timer view={view} offset={offset} />
          <ToyButton variant="soft" size="s" icon="eye" onClick={() => setPeek(true)}>La BD jusqu’ici</ToyButton>
          {late && (
            <p className="imp-notice imp-notice--error" role="alert">
              Le temps est écoulé: ton dessin n’a pas pu être envoyé.{' '}
              <ToyButton variant="soft" size="s" onClick={onLeave}>Voir la suite</ToyButton>
            </p>
          )}
          {view.recruiting && !view.deadline_at && !notice && !late && <p className="imp-brief__case">Pas de chronomètre: prends ton temps, la partie t’attend.</p>}
          {view.mode === 'async' && !notice && !late && <p className="imp-brief__case">Ton dessin n’est enregistré qu’une fois envoyé: reste sur cette page jusqu’à l’envoi.</p>}
          {notice && <p className="imp-notice" role="status">{notice}</p>}
        </div>
      }
    >
      <ToyDialog open={peek} title="La BD jusqu’ici" onClose={() => setPeek(false)} actions={<ToyButton variant="primary" onClick={() => setPeek(false)}>Retour au dessin</ToyButton>}>
        <p className="hint">Ton dessin en cours reste là, intact.</p>
        {view.cases.length ? (isCompact(view.total_cases) ? <CasesPager cases={view.cases} total={view.total_cases} /> : <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />) : <p className="plain-text">Aucune case retenue pour l’instant: tu dessines la première.</p>}
      </ToyDialog>
      <ToyDialog
        open={confirm}
        title="Envoyer cette case ?"
        onClose={() => setConfirm(false)}
        actions={
          <>
            <ToyButton variant="ghost" onClick={() => setConfirm(false)}>Continuer à dessiner</ToyButton>
            <ToyButton variant="primary" icon="check" onClick={() => void send()}>Envoyer</ToyButton>
          </>
        }
      >
        <p className="plain-text">Une fois envoyé, ton dessin est définitif. Les autres le découvriront à la révélation.</p>
      </ToyDialog>
      <ToyDialog
        open={quit}
        title="Quitter l’éditeur ?"
        onClose={() => setQuit(false)}
        actions={
          <>
            <ToyButton variant="ghost" onClick={() => setQuit(false)}>Rester</ToyButton>
            <ToyButton variant="danger" onClick={onLeave}>Quitter sans envoyer</ToyButton>
          </>
        }
      >
        <p className="plain-text">Le dessin en cours n’est pas enregistré: il sera perdu.</p>
      </ToyDialog>
    </EditorWorkspace>
  );
}

import { useEffect, useRef, useState } from 'react';
import { go } from '../app/router';
import { previewPng } from '../editor/export';
import { EditorSession } from '../editor/session';
import { EditorWorkspace } from '../editor/ui/EditorWorkspace';
import { PageFrame } from '../pages/shared';
import { voteEnabled, IMAGE_HINTS, type ImgStatus, type SignedImages } from '../survivor/multi/images';
import { ToyButton, ToyCard, ToyDialog } from '../ui';
import { castVote, leaveGame, submitProposal, uploadProposal } from './api';
import { ExportPanel } from './ExportPanel';
import { errorText } from './Home';
import { PlayerChips, ProposalCard, Strip, Timer, basePath, CopyButton, useImproImages } from './parts';
import { ACTION_TEXTS, STEP_TITLES, improLink, phaseSummary } from './steps';
import type { ImproView } from './types';
import { useImproGame } from './useGame';

const nonWhite = (pixels: Uint8Array) => pixels.reduce((n, v) => n + (v ? 1 : 0), 0);
const home = () => go({ name: 'impro', screen: 'home' });

interface Ctx {
  view: ImproView;
  offset: number;
  images: SignedImages;
  apply: (v: ImproView) => void;
}

export function PlayerScreen({ id }: { id: string }) {
  const { view, error, offset, refresh, apply } = useImproGame(id);
  const images = useImproImages(view ? [...new Set([...view.proposals.map((p) => p.image_path), ...view.cases.map((c) => c.image_path)])] : []);
  // Le dessin en cours n'est jamais retiré brutalement: si la phase se termine pendant qu'on dessine, l'éditeur reste avec un message.
  const [editing, setEditing] = useState<number | null>(null);
  const [declined, setDeclined] = useState<number | null>(null);
  const action = view?.my_action;
  useEffect(() => {
    if (view && action === 'draw' && view.status === 'drawing' && editing === null && declined !== view.position) setEditing(view.position);
  }, [view, action, editing, declined]);

  if (!view) {
    return (
      <PageFrame title="Cases Impro" subtitle="Connexion à la partie…" tone="lavender" backHref="#/lab/cases-impro">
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
      subtitle={phaseSummary(view)}
      tone="lavender"
      right={<ToyButton variant="soft" size="s" iconOnly icon="home" aria-label="Mes parties" onClick={home} />}
    >
      {error && <p className="sv-notice" role="status">Connexion instable: {error} Ce que tu vois peut avoir quelques secondes de retard.</p>}
      <Header {...ctx} />
      <Step {...ctx} onResume={() => setDeclined(null)} />
    </PageFrame>
  );
}

/** Thème, phase, chronomètre et prochaine action: toujours évidents. */
function Header({ view, offset }: Ctx) {
  const playing = view.status === 'drawing' || view.status === 'voting';
  return (
    <ToyCard tone="yellow" className="imp-header">
      <p className="imp-header__step">{STEP_TITLES[view.step]}</p>
      {playing && <Timer view={view} offset={offset} className="imp-header__timer" />}
      <p className="hint">{playing && (view.my_action === 'wait' || view.my_action === 'watch') ? ACTION_TEXTS[view.my_action] : null}</p>
    </ToyCard>
  );
}

function Step(ctx: Ctx & { onResume: () => void }) {
  const { view } = ctx;
  switch (view.step) {
    case 'lobby':
      return <Lobby {...ctx} />;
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

function Lobby({ view }: Ctx) {
  const [error, setError] = useState<string | null>(null);
  const url = improLink(basePath(), 'join', view.invite_token);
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
      <ToyCard tone="plain" title={`${view.counts.players}/${view.max_players} dessinateurs`} icon="pages">
        <PlayerChips players={view.players} />
        <p className="plain-text">{view.mode === 'live' ? `${view.host} lancera la partie quand tout le monde sera là.` : 'La partie démarre dès que tout le monde est arrivé.'}</p>
        {view.theme ? <p className="plain-text">Thème : <strong>{view.theme}</strong></p> : <p className="plain-text">Le thème sera dévoilé au lancement.</p>}
        <div className="row-buttons">
          <CopyButton text={url}>Copier le lien d’invitation</CopyButton>
          <ToyButton variant="ghost" size="s" onClick={() => void leave()}>Quitter</ToyButton>
        </div>
        {error && <p className="sv-notice sv-notice--error" role="alert">{error}</p>}
      </ToyCard>
    </>
  );
}

/** Dessin envoyé (ou partie suivie): on attend les autres, la BD jusqu'ici reste sous les yeux. */
function DrawWait({ view, images, onResume }: Ctx & { onResume: () => void }) {
  const mine = view.my_proposal && view.my_proposal.position === view.position ? view.proposals.find((p) => p.id === view.my_proposal!.id) : null;
  return (
    <>
      <ToyCard tone={mine ? 'green' : 'plain'} title={mine ? 'Dessin envoyé !' : STEP_TITLES.drawing} icon={mine ? 'check' : 'eye'}>
        <p className="plain-text">{mine ? 'Il est définitif et reste secret jusqu’à la révélation.' : view.my_action === 'watch' ? 'Tu regardes cette partie.' : 'Dessin en cours…'}</p>
        <p className="hint">{view.counts.submitted}/{view.counts.players} dessins terminés</p>
        {mine && <div className="imp-mine"><ProposalCard p={mine} images={images} state={{ note: 'Ton dessin' }} /></div>}
        {view.my_action === 'draw' && <div className="row-buttons"><ToyButton variant="primary" icon="pencil" onClick={onResume}>Dessiner ma case</ToyButton></div>}
        <PlayerChips players={view.players} showDone />
      </ToyCard>
      <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />
    </>
  );
}

function Reveal({ view, images }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  return (
    <>
      <p className="sv-lead">Découvre les propositions. {view.host} ouvrira bientôt les votes.</p>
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
      <p className="sv-lead">{voted ? 'Vote enregistré ✓ En attente du résultat.' : canVote ? 'Touche la proposition que tu préfères, puis confirme. Tu ne peux pas voter pour ton propre dessin.' : 'Les votes sont ouverts.'}</p>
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
      {broken && <p className="sv-notice" role="status">{IMAGE_HINTS.error}</p>}
      {canVote && (
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="check" disabled={!sel || busy} onClick={() => void send()}>
            {busy ? 'Envoi…' : sel ? `Voter pour ${props.find((p) => p.id === sel)?.label ?? ''}` : 'Choisis une proposition'}
          </ToyButton>
        </div>
      )}
      {error && <p className="sv-notice sv-notice--error" role="alert">{error}</p>}
      <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} />
    </>
  );
}

function Suspense({ view, images }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  return (
    <>
      <p className="sv-lead">Le vote est clos. {view.host} va dévoiler la case survivante…</p>
      <div className="imp-grid imp-grid--dim">{props.map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
    </>
  );
}

function Result({ view, images }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  const winner = props.find((p) => p.selected);
  return (
    <>
      {winner && (
        <ToyCard tone="green" title={`Case survivante : ${winner.label}`} icon="star">
          <ProposalCard p={winner} images={images} big />
          <p className="plain-text">Dessinée par <strong>{winner.author}</strong> · {winner.votes} voix.</p>
        </ToyCard>
      )}
      <h2 className="sv-lab-title">Les autres propositions</h2>
      <div className="imp-grid">{props.filter((p) => !p.selected).map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
      <Strip cases={view.cases} total={view.total_cases} next={view.position < view.total_cases ? view.position + 1 : null} images={images} />
    </>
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
      <div className="row-buttons"><ToyButton variant="soft" icon="home" onClick={home}>Mes parties</ToyButton></div>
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
          <Timer view={view} offset={offset} />
          <ToyButton variant="soft" size="s" icon="eye" onClick={() => setPeek(true)}>La BD jusqu’ici</ToyButton>
          {late && (
            <p className="sv-notice sv-notice--error" role="alert">
              Le temps est écoulé: ton dessin n’a pas pu être envoyé.{' '}
              <ToyButton variant="soft" size="s" onClick={onLeave}>Voir la suite</ToyButton>
            </p>
          )}
          {notice && <p className="sv-notice" role="status">{notice}</p>}
        </div>
      }
    >
      <ToyDialog open={peek} title="La BD jusqu’ici" onClose={() => setPeek(false)} actions={<ToyButton variant="primary" onClick={() => setPeek(false)}>Retour au dessin</ToyButton>}>
        <p className="hint">Ton dessin en cours reste là, intact.</p>
        {view.cases.length ? <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} /> : <p className="plain-text">Aucune case retenue pour l’instant: tu dessines la première.</p>}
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

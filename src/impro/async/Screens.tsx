import { useEffect, useState, type ReactNode } from 'react';
import { go } from '../../app/router';
import { ensureSession } from '../../backend/api';
import { getStatus } from '../../push/client';
import { Briefing, BriefingRecap, PixelIcon, ToyButton, ToyDialog } from '../../ui';
import { castVote, leaveGame } from '../api';
import { CoinReplay } from '../CoinVerdict';
import { ExportPanel, composeSheet } from '../ExportPanel';
import { SheetFiles, useSheetFiles } from '../SheetFiles';
import { isCompact } from '../long';
import { errorText } from '../forms';
import { IMAGE_HINTS, voteEnabled, type ImgStatus } from '../images';
import { CasesPager, Timer } from '../parts';
import { RoundsButton } from '../Rounds';
import { followUpText, methodNote, type NotifState } from '../steps';
import { SoloFallback, useAgain } from './actions';
import { AsyncBoard, ImageZoom, ZoomableImage } from './Board';
import type { Ctx } from './ctx';
import { deletionIn, drawBrief, namesLine, recruitingHint, seatsOf, sentLine, waitingHeadline, type Discovery } from './progress';
import './async.css';

const toGames = () => go({ name: 'games' });

/** Les notifications sont-elles réellement actives sur cet appareil? On ne promet une alerte que si oui. */
function useNotifState(): NotifState {
  const [state, setState] = useState<NotifState>(null);
  useEffect(() => {
    let alive = true;
    ensureSession()
      .then((me) => getStatus(me.userId))
      .then((s) => alive && setState(s.subscribed ? 'on' : s.support.ok && s.configured ? 'off' : 'unavailable'), () => alive && setState('unavailable'));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

function Seats({ view }: Pick<Ctx, 'view'>) {
  const seats = seatsOf(view);
  return (
    <ul className="as-seats" aria-label="Avancement des dessinateurs">
      {seats.map((s, i) => (
        <li key={i} className={`as-seat is-${s.state}`}>
          <span className="as-seat__mark" aria-hidden="true">{s.state === 'sent' ? '✓' : s.state === 'drawing' ? '…' : '?'}</span>
          <span>{s.name ?? 'En recherche'}</span>
          <span className="sr-only">{s.state === 'sent' ? ' : dessin envoyé' : s.state === 'drawing' ? ' : en train de dessiner' : ' : place libre'}</span>
        </li>
      ))}
    </ul>
  );
}

function LeaveButton({ view }: Pick<Ctx, 'view'>) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (view.my_action === 'watch' || !view.is_player) return null;
  const leave = async () => {
    try {
      await leaveGame(view.id);
      toGames();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <ToyButton variant="ghost" size="s" onClick={() => setOpen(true)}>Quitter la partie</ToyButton>
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      <ToyDialog open={open} title="Quitter la partie ?" tone="error" onClose={() => setOpen(false)} actions={<><ToyButton variant="ghost" onClick={() => setOpen(false)}>Rester</ToyButton><ToyButton variant="danger" onClick={() => void leave()}>Quitter</ToyButton></>}>
        <p className="plain-text">Les autres continueront sans toi. Tu ne pourras pas revenir dans cette partie.</p>
      </ToyDialog>
    </>
  );
}

// ───────────── Retour dans une partie: découvrir le dernier verdict ─────────────

/** Retour dans une partie existante: le dernier verdict d'abord (jamais pendant un dessin), puis l'action attendue. */
function Discover({ view, images, offset, d, onContinue }: Ctx & { d: Discovery; onContinue: () => void }) {
  const latest = view.cases.at(-1)!;
  const [hero, setHero] = useState(false);
  return (
    <div className="as-screen as-discover">
      {d.kicker && <p className="as-kicker">{d.kicker}</p>}
      <h2 className="as-title">{d.title}</h2>
      <p className="as-sub">{view.theme} · case {latest.position} sur {view.total_cases}</p>
      <figure className="as-hero">
        <ZoomableImage path={latest.image_path} images={images} alt={`Case survivante n°${latest.position}`} label="Agrandir la case survivante" onOpen={() => setHero(true)} />
        <figcaption>Dessinée par <strong>{latest.author}</strong>{latest.coin ? '' : methodNote(latest)}</figcaption>
      </figure>
      {latest.coin && <CoinReplay coin={latest.coin} winner={latest.label} />}
      {d.several && <p className="imp-notice" role="status">{d.several}</p>}
      <AsyncBoard cases={view.cases} total={view.total_cases} current={view.position} images={images} highlight={d.fresh.map((c) => c.position)} />
      {d.finalCase && (
        <section className="as-final" aria-label="Dernière case">
          <h3 className="as-final__title">À toi de proposer une fin !</h3>
          <p>Plusieurs dessinateurs peuvent proposer leur conclusion : la case finale est choisie comme pour les autres cases.</p>
        </section>
      )}
      <div className="as-cta">
        <ToyButton variant="primary" size="xl" icon={view.my_action === 'vote' ? 'eye' : 'pencil'} block onClick={onContinue}>{d.cta}</ToyButton>
        {view.deadline_at && <p className="hint as-cta__time">Fin du tour dans <Timer view={view} offset={offset} /></p>}
        <RoundsButton view={view} images={images} />
      </div>
      <ImageZoom open={hero} title={`Case ${latest.position} sur ${view.total_cases}`} path={latest.image_path} images={images} alt={`Case ${latest.position}`} caption={`Dessinée par ${latest.author}`} onClose={() => setHero(false)} />
    </div>
  );
}

// ───────────── Briefing avant l'éditeur ─────────────

/** Avant le premier dessin (ou une case dont le verdict est déjà connu): contexte et rôle du joueur, puis « Je suis prêt ! ». Aucun appel serveur. */
function DrawBriefing({ view, images, offset, onReady }: Ctx & { onReady: () => void }) {
  const b = drawBrief(view);
  const last = view.cases.at(-1);
  const [zoom, setZoom] = useState(false);
  const first = b.kind === 'first';
  return (
    <div className="as-screen as-brief">
      <Briefing eyebrow={b.eyebrow} theme={first ? view.theme ?? undefined : undefined} step={b.title} onReady={onReady}>
        {first ? (
          <>
            <ul className="bf-lines">{b.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            {b.recruit && <p className="hint">{b.recruit}</p>}
          </>
        ) : (
          <>
            <p className="as-sub">{view.theme}</p>
            <AsyncBoard cases={view.cases} total={view.total_cases} current={view.position} images={images} />
            {last && (
              <BriefingRecap caption={`Dernière case survivante : case ${last.position}, par ${last.author}`}>
                <ZoomableImage path={last.image_path} images={images} alt={`Dernière case survivante, case ${last.position}`} label="Agrandir la dernière case survivante" onOpen={() => setZoom(true)} />
              </BriefingRecap>
            )}
            <ul className="bf-lines">{b.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        )}
        {view.deadline_at ? <p className="hint">Fin du tour dans <Timer view={view} offset={offset} /></p> : view.recruiting ? <p className="hint">Pas de chronomètre : prends ton temps, la partie t’attend.</p> : null}
      </Briefing>
      {last && <ImageZoom open={zoom} title={`Case ${last.position} sur ${view.total_cases}`} path={last.image_path} images={images} alt={`Case ${last.position}`} caption={`Dessinée par ${last.author}`} onClose={() => setZoom(false)} />}
    </div>
  );
}

// ───────────── Après l'envoi du dessin ─────────────

/** Dessin envoyé: l'état réel de la partie, l'avancement des autres sans rien dévoiler, puis deux actions. */
function Published({ view, images, offset }: Ctx) {
  const notif = useNotifState();
  const { busy, error, again } = useAgain();
  const mine = view.proposals.find((p) => p.id === view.my_proposal?.id);
  const [zoom, setZoom] = useState(false);
  return (
    <div className="as-screen as-published">
      <h2 className="as-title">Ta proposition est envoyée !</h2>
      {mine && (
        <figure className="as-hero as-hero--mine">
          <ZoomableImage path={mine.image_path} images={images} alt="Ton dessin" label="Agrandir ton dessin" onOpen={() => setZoom(true)} />
          <figcaption>Ton dessin</figcaption>
        </figure>
      )}
      <section className="as-state" aria-label="Où en est la partie">
        <h3 className="as-state__title">{waitingHeadline(view)}</h3>
        <p className="as-state__sent">{sentLine(view)}</p>
        <Seats view={view} />
        <p className="hint">{view.recruiting ? recruitingHint(view) : 'Les dessins restent secrets jusqu’à la révélation.'}</p>
        {view.deadline_at && <p className="hint">Fin du délai de dessin dans <Timer view={view} offset={offset} /></p>}
        <p className="hint">{followUpText(notif)}</p>
      </section>
      <div className="as-cta">
        <ToyButton variant="primary" size="xl" icon="pencil" block disabled={busy} onClick={() => void again()}>{busy ? 'Recherche…' : 'Dessiner encore'}</ToyButton>
        <ToyButton variant="soft" icon="home" onClick={toGames}>Mes parties</ToyButton>
        {error && <SoloFallback message={error} />}
      </div>
      {view.cases.length > 0 && <AsyncBoard cases={view.cases} total={view.total_cases} current={view.position} images={images} />}
      <div className="row-buttons"><RoundsButton view={view} images={images} /><LeaveButton view={view} /></div>
      <ImageZoom open={zoom} title="Ton dessin" path={mine?.image_path ?? null} images={images} alt="Ton dessin" onClose={() => setZoom(false)} />
    </div>
  );
}

/** Phase de dessin, sans dessin envoyé: à moi de dessiner (éditeur refermé) ou simple suivi de la partie. */
function DrawWait({ view, images, offset, onResume }: Ctx & { onResume: () => void }) {
  const watching = view.my_action === 'watch';
  return (
    <div className="as-screen">
      <h2 className="as-title">{watching ? 'Tu regardes cette partie' : 'À toi de dessiner !'}</h2>
      <p className="as-sub">{view.theme} · case {view.position} sur {view.total_cases}</p>
      <AsyncBoard cases={view.cases} total={view.total_cases} current={view.position} images={images} />
      {view.my_action === 'draw' && (
        <div className="as-cta">
          <ToyButton variant="primary" size="xl" icon="pencil" block onClick={onResume}>Dessiner ma case</ToyButton>
          {view.deadline_at && <p className="hint as-cta__time">Fin du tour dans <Timer view={view} offset={offset} /></p>}
        </div>
      )}
      {watching && <p className="plain-text">Tu n’es plus dans cette partie : les autres continuent sans toi.</p>}
      <div className="row-buttons"><RoundsButton view={view} images={images} /><LeaveButton view={view} /></div>
    </div>
  );
}

// ───────────── Vote ─────────────

/** « Quelle case doit survivre ? »: de grands dessins, un agrandissement qui ne vote jamais, un vote confirmé à part. */
function Vote({ view, images, offset, apply }: Ctx) {
  const props = view.proposals.filter((p) => p.position === view.position);
  const [sel, setSel] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, ImgStatus>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = view.my_vote;
  const canVote = view.my_action === 'vote';
  const label = (id: string | null) => props.find((p) => p.id === id)?.label ?? '';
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
  const choosable = (p: (typeof props)[number]) => canVote && !p.mine && voteEnabled(status[p.image_path]);
  const zoomed = props.find((p) => p.id === zoom) ?? null;
  return (
    <div className="as-screen as-vote">
      {!voted && canVote && <p className="as-kicker">Les propositions sont arrivées !</p>}
      <h2 className="as-title">Quelle case doit survivre ?</h2>
      <p className="as-sub">{view.theme} · case {view.position} sur {view.total_cases}{view.deadline_at && <> · fin du vote dans <Timer view={view} offset={offset} /></>}</p>
      {view.cases.length > 0 && <AsyncBoard cases={view.cases} total={view.total_cases} current={view.position} images={images} />}
      <p className="hint">{voted ? 'Vote enregistré ✓ En attente des autres votes.' : canVote ? 'Touche un dessin pour l’agrandir, puis choisis-le. Tu ne peux pas voter pour ton propre dessin.' : 'Les votes sont ouverts.'}</p>
      <div className="as-picks">
        {props.map((p) => {
          const chosen = sel === p.id || voted === p.id;
          return (
            <article key={p.id} className={`as-pick ${chosen ? 'is-chosen' : ''} ${p.mine ? 'is-mine' : ''}`}>
              <ZoomableImage
                path={p.image_path}
                images={images}
                alt={`Proposition ${p.label ?? ''}`}
                label={`Agrandir la proposition ${p.label ?? ''}`}
                onOpen={() => setZoom(p.id)}
                onStatus={(path, s) => setStatus((m) => (m[path] === s ? m : { ...m, [path]: s }))}
              />
              <div className="as-pick__bar">
                <span className="as-pick__letter" aria-hidden="true">{p.label}</span>
                {p.mine ? (
                  <span className="as-pick__tag">Ton dessin</span>
                ) : voted ? (
                  <span className={`as-pick__tag ${voted === p.id ? 'is-chosen' : ''}`}>{voted === p.id ? '✓ Ton vote' : ''}</span>
                ) : (
                  <button type="button" className="as-pick__choose" aria-pressed={sel === p.id} aria-label={`Choisir la proposition ${p.label ?? ''}`} disabled={!choosable(p)} onClick={() => setSel(p.id)}>
                    {sel === p.id ? <><PixelIcon name="check" size={18} /> Ton choix</> : 'Choisir'}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {broken && <p className="imp-notice" role="status">{IMAGE_HINTS.error}</p>}
      {canVote && !voted && (
        <div className="as-cta">
          <ToyButton variant="primary" size="xl" icon="check" block disabled={!sel || busy} onClick={() => void send()}>
            {busy ? 'Envoi…' : sel ? `Voter pour ${label(sel)}` : 'Choisis une proposition'}
          </ToyButton>
        </div>
      )}
      {voted && <p className="hint as-vote__count">{view.counts.voted} vote{view.counts.voted > 1 ? 's' : ''} sur {view.counts.players} déjà enregistré{view.counts.voted > 1 ? 's' : ''}.</p>}
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      <ImageZoom
        open={!!zoomed}
        title={zoomed ? `Proposition ${zoomed.label ?? ''}` : ''}
        path={zoomed?.image_path ?? null}
        images={images}
        alt={`Proposition ${zoomed?.label ?? ''}`}
        onClose={() => setZoom(null)}
        actions={
          <>
            {zoomed && canVote && !voted && !zoomed.mine && voteEnabled(status[zoomed.image_path]) && (
              <ToyButton variant="primary" icon="check" onClick={() => { setSel(zoomed.id); setZoom(null); }}>Choisir celle-ci</ToyButton>
            )}
            <ToyButton variant={zoomed?.mine || voted || !canVote ? 'primary' : 'ghost'} onClick={() => setZoom(null)}>Fermer</ToyButton>
          </>
        }
      />
    </div>
  );
}

// ───────────── Fin de partie ─────────────

/** « Votre BD est née ! »: la planche, ceux qui l'ont dessinée, la sauvegarde, et la vraie date de suppression. */
function Ended({ view, images }: Ctx) {
  const done = view.status === 'finished';
  const { busy: againBusy, error: againError, again } = useAgain();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const sheet = useSheetFiles();
  const del = deletionIn(view.expires_at);
  const names = view.players.map((p) => p.nickname);
  const keep = async () => {
    setBusy(true);
    setError(null);
    try {
      sheet.deliver(await composeSheet(view));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const gone = view.status === 'expired';
  const zoomed = zoom === null ? null : view.cases.find((c) => c.position === zoom) ?? null;
  return (
    <div className="as-screen as-ended">
      <h2 className="as-title">{done ? 'Votre BD est née !' : gone ? 'Dessins supprimés' : 'Partie interrompue'}</h2>
      <p className="as-sub">{view.theme}{view.cases.length > 0 && <> · {view.cases.length} case{view.cases.length > 1 ? 's' : ''}</>}</p>
      {gone && <p className="plain-text">Les dessins de cette partie ont été supprimés du serveur, comme annoncé. Il ne reste que le souvenir : lance une nouvelle partie quand tu veux.</p>}
      {!gone && view.cases.length > 0 && isCompact(view.total_cases) && <CasesPager cases={view.cases} total={view.total_cases} start={view.cases.length} />}
      {!gone && view.cases.length > 0 && !isCompact(view.total_cases) && (
        <ol className="as-sheet" style={{ ['--cols' as string]: view.total_cases === 4 ? 2 : view.total_cases <= 8 ? 3 : 4 }} aria-label="La BD">
          {view.cases.map((c) => (
            <li key={c.position} className="as-sheet__cell">
              <ZoomableImage path={c.image_path} images={images} alt={`Case ${c.position}`} label={`Agrandir la case ${c.position}, par ${c.author}`} onOpen={() => setZoom(c.position)} />
              <span className="as-sheet__no">{c.position}</span>
              <span className="as-sheet__by">par {c.author}</span>
            </li>
          ))}
        </ol>
      )}
      {!gone && names.length > 0 && <p className="as-crew">{done ? 'Dessinée par' : 'Avec'} <strong>{namesLine(names)}</strong>.</p>}
      {!gone && view.cases.length > 0 && (
        <div className="as-cta">
          <ToyButton variant="primary" size="xl" icon="download" block disabled={busy} onClick={() => void keep()}>{busy ? 'Préparation…' : done ? 'Garder notre BD' : 'Garder les cases retenues'}</ToyButton>
          {del && <p className={`hint as-del ${del.soon ? 'is-soon' : ''}`}><strong>{del.text}</strong> Garde ta BD avant.</p>}
        </div>
      )}
      {sheet.files && <SheetFiles files={sheet.files} />}
      {!gone && del && view.cases.length === 0 && <p className="hint">{del.text}</p>}
      <div className="row-buttons as-end-actions">
        <ToyButton variant="soft" icon="rotate" disabled={againBusy} onClick={() => void again()}>{againBusy ? 'Recherche…' : 'Rejouer'}</ToyButton>
        <ToyButton variant="ghost" icon="home" onClick={toGames}>Mes parties</ToyButton>
      </div>
      {(error || againError) && <SoloFallback message={(error ?? againError)!} />}
      {!gone && <RoundsButton view={view} images={images} />}
      {!gone && view.cases.length > 0 && <ExportPanel view={view} compact />}
      <ImageZoom open={!!zoomed} title={zoomed ? `Case ${zoomed.position} sur ${view.total_cases}` : ''} path={zoomed?.image_path ?? null} images={images} alt={zoomed ? `Case ${zoomed.position}` : ''} caption={zoomed ? `Dessinée par ${zoomed.author}` : undefined} onClose={() => setZoom(null)} />
    </div>
  );
}

/** Écrans d'une partie asynchrone (le Live garde les siens): découverte du verdict au retour (`found`), attente, vote, fin. */
export function AsyncBody({ ctx, found, brief, onContinue, onResume, lobby }: {
  ctx: Ctx; found: Discovery | null; /** Briefing à confirmer avant l'éditeur (nul s'il n'y en a pas). */ brief: (() => void) | null; onContinue: () => void; onResume: () => void; lobby: ReactNode;
}) {
  const { view } = ctx;
  if (view.step === 'lobby') return <>{lobby}</>;
  if (found) return <Discover {...ctx} d={found} onContinue={onContinue} />;
  if (brief && view.step === 'drawing') return <DrawBriefing {...ctx} onReady={brief} />;
  switch (view.step) {
    case 'drawing': {
      const mine = view.my_proposal && view.my_proposal.position === view.position;
      return mine ? <Published {...ctx} /> : <DrawWait {...ctx} onResume={onResume} />;
    }
    case 'voting':
      return <Vote {...ctx} />;
    default:
      return <Ended {...ctx} />;
  }
}

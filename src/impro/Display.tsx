import { useEffect, useState } from 'react';
import { displayJoin } from './api';
import { PlayerChips, ProposalCard, QrCode, Strip, Timer, basePath, useImproImages } from './parts';
import { deletionNotice, improLink } from './steps';
import type { ImproView } from './types';
import { useImproGame } from './useGame';

/** Écran de diffusion (16:9, lecture seule): c'est la fenêtre que l'animateur partage sur Discord ou projette. Aucune commande, aucune donnée privée. */
export function DisplayScreen({ token }: { token: string }) {
  const [gameId, setGameId] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      displayJoin(token).then(
        (v) => alive && setGameId(v.id),
        (e) => {
          if (!alive) return;
          setJoinError(e instanceof Error ? e.message : 'Erreur inconnue.');
          timer = setTimeout(attempt, 4000);
        },
      );
    };
    attempt();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [token]);

  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  const { view, error, offset } = useImproGame(gameId, true);
  const images = useImproImages(view ? [...new Set([...view.proposals.map((p) => p.image_path), ...view.cases.map((c) => c.image_path)])] : []);

  return (
    <div className="imp-display" data-step={view?.step ?? 'connecting'}>
      <div className="imp-d-frame">
        {!view ? <Connecting message={joinError ?? error} /> : <Stage view={view} offset={offset} images={images} />}
        {error && view && <p className="imp-d-warn" role="status">Connexion instable…</p>}
      </div>
      {!fullscreen && document.fullscreenEnabled && (
        <button type="button" className="imp-d-fs" onClick={() => void document.documentElement.requestFullscreen().catch(() => undefined)}>Plein écran</button>
      )}
    </div>
  );
}

function Connecting({ message }: { message: string | null }) {
  return (
    <div className="imp-d-center">
      <h1 className="imp-d-title">Cases Impro</h1>
      <p className="imp-d-sub" role="status">{message ? `${message} Nouvelle tentative…` : 'Connexion à la partie…'}</p>
    </div>
  );
}

type Imgs = ReturnType<typeof useImproImages>;

function Stage({ view, offset, images }: { view: ImproView; offset: number; images: Imgs }) {
  const props = view.proposals.filter((p) => p.position === view.position && p.label);
  const header = (
    <header className="imp-d-head">
      <span className="imp-d-brand">Cases Impro</span>
      <span className="imp-d-theme">{view.theme}</span>
      {view.position > 0 && <span className="imp-d-case">Case {view.position}/{view.total_cases}</span>}
    </header>
  );
  switch (view.step) {
    case 'lobby':
      return (
        <div className="imp-d-lobby" key="lobby">
          <h1 className="imp-d-title">Cases Impro</h1>
          <p className="imp-d-theme imp-d-theme--big">{view.theme ? `Thème : ${view.theme}` : 'Le thème sera dévoilé au lancement'}</p>
          <div className="imp-d-join">
            <QrCode text={improLink(basePath(), 'join', view.invite_token)} label="QR code pour rejoindre la partie" />
            <p className="imp-d-sub">Scanne le code pour rejoindre<br /><small>{view.mode === 'live' ? `${view.host} lancera la partie` : ''}</small></p>
          </div>
          <PlayerChips players={view.players} />
          <p className="imp-d-sub">{view.counts.players} dessinateur{view.counts.players > 1 ? 's' : ''} · {view.total_cases} cases</p>
        </div>
      );
    case 'drawing':
      return (
        <div className="imp-d-stage" key={`drawing-${view.position}`}>
          {header}
          <div className="imp-d-main">
            <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} className="imp-strip--display" />
            <aside className="imp-d-side">
              <p className="imp-d-prompt">Dessinez la case {view.position}</p>
              <Timer view={view} offset={offset} className="imp-d-timer" />
              <p className="imp-d-count"><strong>{view.counts.submitted}/{view.counts.players}</strong> dessins terminés</p>
              <PlayerChips players={view.players} showDone />
            </aside>
          </div>
        </div>
      );
    case 'reveal':
    case 'voting':
    case 'result_hidden':
      return (
        <div className="imp-d-stage" key={`${view.step}-${view.position}`}>
          {header}
          <div className={`imp-grid imp-grid--display ${view.step === 'result_hidden' ? 'imp-grid--dim' : ''}`} style={{ ['--n' as string]: props.length }}>
            {props.map((p) => <ProposalCard key={p.id} p={{ ...p, mine: false }} images={images} big />)}
          </div>
          <footer className="imp-d-foot">
            {view.step === 'reveal' && <span className="imp-d-prompt">Voici les propositions !</span>}
            {view.step === 'voting' && (
              <>
                <span className="imp-d-prompt">Votez depuis votre appareil</span>
                <Timer view={view} offset={offset} className="imp-d-timer imp-d-timer--small" />
                <span className="imp-d-count"><strong>{view.counts.voted}/{view.counts.players}</strong> votes</span>
              </>
            )}
            {view.step === 'result_hidden' && <span className="imp-d-prompt">Le vote est clos… suspense !</span>}
          </footer>
        </div>
      );
    case 'result': {
      const winner = props.find((p) => p.selected);
      const others = props.filter((p) => !p.selected);
      return (
        <div className="imp-d-stage" key={`result-${view.position}`}>
          {header}
          <div className="imp-d-result">
            {winner && (
              <div className="imp-d-winner">
                <p className="imp-d-prompt">La case survivante</p>
                <ProposalCard p={{ ...winner, mine: false }} images={images} big />
              </div>
            )}
            <div className="imp-d-others">
              {others.map((p) => <ProposalCard key={p.id} p={{ ...p, mine: false }} images={images} />)}
            </div>
          </div>
          <Strip cases={view.cases} total={view.total_cases} next={null} images={images} cols={Math.min(view.total_cases, 8)} className="imp-strip--foot" />
        </div>
      );
    }
    default: {
      const authors = [...new Map(view.cases.map((c) => [c.author, true])).keys()];
      const done = view.status === 'finished';
      return (
        <div className="imp-d-stage" key="end">
          {header}
          {done ? (
            <>
              <h1 className="imp-d-title imp-d-title--small">La BD est terminée !</h1>
              <Strip cases={view.cases} total={view.total_cases} images={images} className="imp-strip--final imp-strip--display" />
              <p className="imp-d-credits">Dessinée par {authors.join(', ')}</p>
              <p className="imp-d-sub">{view.cases.map((c) => `${c.position}. ${c.author}`).join('  ·  ')}</p>
              <p className="imp-d-sub">{deletionNotice(view.expires_at)}</p>
            </>
          ) : (
            <div className="imp-d-center"><h1 className="imp-d-title">{view.status === 'expired' ? 'Dessins supprimés' : 'Partie interrompue'}</h1></div>
          )}
        </div>
      );
    }
  }
}

import { useEffect, useState } from 'react';
import { displayJoin } from './api';
import { CaseImage } from './images';
import { isCompact, progressPercent, TAIL } from './long';
import { PlayerChips, ProposalCard, QrCode, Strip, Timer, basePath, useImproImages, viewImagePaths } from './parts';
import { gridFit } from './layout';
import { CoinGate } from './CoinVerdict';
import { COIN_TEXTS, deletionNotice, improLink } from './steps';
import { openCard, rulesConfig } from './rules/cards';
import { RulesDeck } from './rules/RulesDeck';
import type { ImproView } from './types';
import { useImproGame } from './useGame';

/** Écran de diffusion (16:9, lecture seule): c'est la fenêtre que l'animateur partage (écran partagé, visioconférence) ou projette. Aucune commande, aucune donnée privée. */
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
  const images = useImproImages(view ? viewImagePaths(view) : []);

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
    case 'lobby': {
      // Présentation des règles ouverte par la régie: lecture seule, le carton affiché est celui du serveur.
      const card = openCard(view);
      if (card !== null) return <div className="imp-d-rules" key="rules"><RulesDeck variant="display" card={card} cfg={rulesConfig(view)} /></div>;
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
    }
    case 'drawing':
      return (
        <div className="imp-d-stage" key={`drawing-${view.position}`} data-dense={view.counts.players > 8 ? '' : undefined}>
          {header}
          <div className="imp-d-main">
            {isCompact(view.total_cases) ? <DisplayLong view={view} images={images} /> : <Strip cases={view.cases} total={view.total_cases} next={view.position} images={images} className="imp-strip--display" fit={(({ cols, cw }) => ({ cols, cw }))(gridFit(view.total_cases, 54, 37, 0.8, 0))} />}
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
          <CardGrid n={props.length} w={93} h={40} gap={2.2} extra={1.8} dim={view.step === 'result_hidden'}>
            {props.map((p) => <ProposalCard key={p.id} p={{ ...p, mine: false }} images={images} big />)}
          </CardGrid>
          <footer className="imp-d-foot">
            {view.step === 'reveal' && <span className="imp-d-prompt">{props.length === 2 ? `${COIN_TEXTS.heads} ${COIN_TEXTS.deciding}` : 'Voici les propositions !'}</span>}
            {view.step === 'voting' && (
              <>
                <span className="imp-d-prompt">Votez depuis votre appareil</span>
                <Timer view={view} offset={offset} className="imp-d-timer imp-d-timer--small" />
                <span className="imp-d-count"><strong>{view.counts.voted}/{view.counts.players}</strong> votes</span>
              </>
            )}
            {view.step === 'result_hidden' && <span className="imp-d-prompt">{view.coin_pending ? COIN_TEXTS.tie : 'Le vote est clos… suspense !'}</span>}
          </footer>
        </div>
      );
    case 'result': {
      const winner = props.find((p) => p.selected);
      const others = props.filter((p) => !p.selected);
      const current = view.cases.find((c) => c.position === view.position);
      return (
        <div className="imp-d-stage" key={`result-${view.position}`}>
          {header}
          <CoinGate key={`${view.position}-${view.phase_at}`} coin={current?.coin ?? null} winner={current?.label ?? ''} phaseAt={view.phase_at} offset={offset} keep={false}>
          <div className={`imp-d-result ${isCompact(view.total_cases) ? 'imp-d-result--long' : ''}`}>
            {winner && (
              <div className="imp-d-winner">
                <p className="imp-d-prompt">{current?.coin ? `${COIN_TEXTS.spoke} ${COIN_TEXTS.survivor}` : 'La case survivante'}</p>
                <ProposalCard p={{ ...winner, mine: false }} images={images} big />
              </div>
            )}
            <CardGrid n={others.length} w={51} h={34} gap={1.2} extra={3.4} className="imp-d-others">
              {others.map((p) => <ProposalCard key={p.id} p={{ ...p, mine: false }} images={images} />)}
            </CardGrid>
          </div>
          </CoinGate>
          {isCompact(view.total_cases) ? <DisplayLong view={view} images={images} foot /> : <Strip cases={view.cases} total={view.total_cases} next={null} images={images} fit={{ cols: view.total_cases, cw: Math.min(8.5, (93 - (view.total_cases - 1) * 0.8) / view.total_cases) }} className="imp-strip--foot" />}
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
              {isCompact(view.total_cases) ? <DisplayLong view={view} images={images} final /> : <Strip cases={view.cases} total={view.total_cases} images={images} className="imp-strip--final imp-strip--display" fit={(({ cols, cw }) => ({ cols, cw }))(gridFit(view.total_cases, 93, 26, 0.8, 0))} />}
              <p className="imp-d-credits">Dessinée par {authors.join(', ')}</p>
              {!isCompact(view.total_cases) && <p className={`imp-d-sub ${view.total_cases > 8 ? 'imp-d-sub--small' : ''}`}>{view.cases.map((c) => `${c.position}. ${c.author}`).join('  ·  ')}</p>}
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

/** Formats longs (> 16 cases): jamais 64 miniatures sur l'écran partagé. Compteur, barre et dernières cases survivantes, lisibles en 16:9. */
function DisplayLong({ view, images, foot = false, final = false }: { view: ImproView; images: Imgs; foot?: boolean; final?: boolean }) {
  const sorted = [...view.cases].sort((a, b) => a.position - b.position);
  const tail = sorted.slice(-(final ? 2 * TAIL : TAIL));
  const current = final ? view.total_cases : Math.min(Math.max(view.position, 1), view.total_cases);
  return (
    <div className={`imp-dlong ${foot ? 'imp-dlong--foot' : ''} ${final ? 'imp-dlong--final' : ''}`} data-testid="long-progress">
      <p className="imp-dlong__count">{final ? `${view.total_cases} cases` : `Case ${current}/${view.total_cases}`}</p>
      <div className="imp-dlong__bar" role="progressbar" aria-label="Progression de la BD" aria-valuemin={0} aria-valuemax={view.total_cases} aria-valuenow={sorted.length}>
        <span style={{ width: `${progressPercent(sorted.length, view.total_cases)}%` }} />
      </div>
      <ol className="imp-dlong__tail" aria-label="Dernières cases survivantes">
        {tail.map((c) => (
          <li key={c.position}>
            <CaseImage path={c.image_path} images={images} alt={`Case ${c.position}, par ${c.author}`} className="imp-thumb" />
            <span className="imp-dlong__no">{c.position}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Grille de propositions dimensionnée pour tenir dans la zone (de 2 à 16 cartes), la légende s'adaptant à la taille des cartes. */
function CardGrid({ n, w, h, gap, extra, dim, className = '', children }: { n: number; w: number; h: number; gap: number; extra: number; dim?: boolean; className?: string; children: React.ReactNode }) {
  const f = gridFit(n, w, h, gap, extra);
  const cap = Math.max(1.1, Math.min(1.9, f.cw / 6));
  return (
    <div
      className={`imp-grid imp-grid--display ${dim ? 'imp-grid--dim' : ''} ${className}`}
      style={{ gridTemplateColumns: `repeat(${f.cols}, calc(var(--u) * ${f.cw.toFixed(2)}))`, gap: `calc(var(--u) * ${gap})`, ['--cap' as string]: cap.toFixed(2) }}
    >
      {children}
    </div>
  );
}

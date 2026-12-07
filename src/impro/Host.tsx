import { useEffect, useState } from 'react';
import { go } from '../app/router';
import { PageFrame } from '../ui/Page';
import { ToyButton, ToyCard, ToyDialog } from '../ui';
import { cancelGame, fetchRules, hostRules, hostStep, hostTimer, updateConfig } from './api';
import { RULES_CARD_COUNT, openCard, rulesConfig } from './rules/cards';
import { RulesDeck } from './rules/RulesDeck';
import { ConfigForm, defaultLiveConfig, errorText, toPatch, type LiveConfig } from './forms';
import { ExportPanel } from './ExportPanel';
import { CopyButton, PlayerChips, ProposalCard, QrCode, Strip, Timer, basePath, useImproImages, viewImagePaths } from './parts';
import { COIN_TEXTS, STEP_TITLES, backendLacksCoin, coinReason, deletionNotice, hostNext, improLink, phaseSummary } from './steps';
import type { ImproResult, ImproRules } from './types';
import { useImproGame } from './useGame';

const codeOf = (e: unknown) => (e as { code?: string }).code;

/** Régie de l'animateur: pilote chaque étape, le chronomètre et l'écran de diffusion. Aucune règle ici: tout est décidé par le serveur. */
export function HostScreen({ id }: { id: string }) {
  const { view, error, offset, refresh, apply } = useImproGame(id);
  const images = useImproImages(view ? viewImagePaths(view) : []);
  const [rules, setRules] = useState<ImproRules | null>(null);
  const [draft, setDraft] = useState<LiveConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'cancel' | 'empty' | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetchRules().then(setRules, () => undefined);
  }, []);
  const inLobby = view?.status === 'lobby';
  useEffect(() => {
    if (!view || !rules || !inLobby || draft) return;
    setDraft({ ...defaultLiveConfig(rules), theme: view.theme ?? '', totalCases: view.total_cases, maxPlayers: view.max_players, drawSeconds: view.draw_seconds, voteSeconds: view.vote_seconds, hostPlays: view.host_plays, themeSecret: view.theme_secret });
  }, [view, rules, inLobby, draft]);

  if (!view) {
    return (
      <PageFrame title="Régie" subtitle="Connexion à la partie…" tone="lavender" backHref="#/games">
        <p className="hint" role="status">{error ?? 'Chargement…'}</p>
        {error && <ToyButton variant="soft" icon="rotate" onClick={() => void refresh()}>Réessayer</ToyButton>}
      </PageFrame>
    );
  }
  if (!view.is_host) {
    return (
      <PageFrame title="Régie" tone="lavender" backHref="#/games">
        <p className="imp-notice imp-notice--error" role="alert">Seul l’animateur peut piloter cette partie. Cette régie doit être ouverte dans le navigateur qui a créé la salle.</p>
      </PageFrame>
    );
  }

  if (view.mode === 'async') {
    return (
      <PageFrame title="Partie Multi asynchrone" tone="lavender" backHref="#/games">
        <p className="plain-text">Cette partie avance toute seule: pas de régie. Ouvre-la comme un joueur.</p>
        <div className="row-buttons"><ToyButton variant="primary" icon="play" onClick={() => go({ name: 'game', id: view.id })}>Ouvrir la partie</ToyButton></div>
      </PageFrame>
    );
  }

  const run = async (fn: () => Promise<ImproResult>) => {
    setBusy(true);
    setActionError(null);
    try {
      apply((await fn()).game);
    } catch (e) {
      // Commande périmée (double clic, autre onglet): la vue est déjà plus avancée.
      if (codeOf(e) === 'STALE_STEP' || codeOf(e) === 'STALE_POSITION') await refresh();
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const next = hostNext(view);
  const behind = backendLacksCoin(view);
  // Présentation des règles: état auxiliaire du lobby, jamais une étape du jeu. Un serveur sans migration 0009 n'envoie pas `rules_card`.
  const rulesOpen = openCard(view);
  const rulesSupported = view.rules_card !== undefined;
  const showCard = (card: number | null) => void run(() => hostRules(view.id, card));
  const ended = view.status === 'finished' || view.status === 'abandoned' || view.status === 'expired';
  const timed = view.status === 'drawing' || view.status === 'voting';
  const displayUrl = view.display_token ? improLink(basePath(), 'display', view.display_token) : null;
  const inviteUrl = improLink(basePath(), 'join', view.invite_token);
  const needMore = inLobby && view.counts.players < view.min_players;
  const step = () => next && void run(() => hostStep(view.id, next.step, view.position));
  const props = view.proposals.filter((p) => p.position === view.position && p.label);
  const currentCoin = view.cases.find((c) => c.position === view.position && c.coin);

  return (
    <PageFrame title="Régie" subtitle={`${view.theme ?? ''} · ${phaseSummary(view)}`} tone="lavender" backHref="#/games">
      {error && <p className="imp-notice" role="status">Connexion instable: {error}</p>}
      {actionError && <p className="imp-notice imp-notice--error" role="alert">{actionError}</p>}
      {behind && <p className="imp-notice imp-notice--error" role="alert">Le serveur n’est pas à jour (migration 0008 « pile ou face » non appliquée) : à deux propositions il ouvrirait un vote. Applique la migration avant de jouer en Live.</p>}

      {rulesOpen !== null && (
        <ToyCard tone="lavender" title="Présentation des règles" icon="book" className="imp-rules-host">
          <p className="hint">Affichée en ce moment sur l’écran de diffusion et sur l’écran de chaque dessinateur. Tu choisis le rythme : rien ne défile tout seul.</p>
          <RulesDeck variant="preview" card={rulesOpen} cfg={rulesConfig(view)} />
          <div className="row-buttons">
            <ToyButton variant="soft" icon="back" disabled={busy || rulesOpen === 0} onClick={() => showCard(rulesOpen - 1)}>Précédent</ToyButton>
            {rulesOpen >= RULES_CARD_COUNT - 1
              ? <ToyButton variant="primary" icon="check" disabled={busy} onClick={() => showCard(null)}>Terminer la présentation</ToyButton>
              : <ToyButton variant="primary" icon="play" disabled={busy} onClick={() => showCard(rulesOpen + 1)}>Suivant</ToyButton>}
            <ToyButton variant="ghost" icon="close" disabled={busy} onClick={() => showCard(null)}>Quitter la présentation</ToyButton>
          </div>
          {rulesOpen > 0 && <div className="row-buttons"><ToyButton variant="ghost" size="s" icon="rotate" disabled={busy} onClick={() => showCard(0)}>Recommencer au début</ToyButton></div>}
        </ToyCard>
      )}

      <ToyCard tone="yellow" title={STEP_TITLES[view.step]} icon="play" className="imp-host-main">
        {timed && (
          <div className="imp-host-timer">
            <Timer view={view} offset={offset} className="imp-host-timer__clock" />
            <div className="row-buttons">
              <ToyButton variant="soft" size="s" icon={view.paused ? 'play' : 'pause'} disabled={busy} onClick={() => void run(() => hostTimer(view.id, view.paused ? 'resume' : 'pause'))}>{view.paused ? 'Reprendre' : 'Pause'}</ToyButton>
              <ToyButton variant="soft" size="s" icon="plus" disabled={busy} onClick={() => void run(() => hostTimer(view.id, 'add', 30))}>30 s</ToyButton>
              <ToyButton variant="soft" size="s" icon="plus" disabled={busy} onClick={() => void run(() => hostTimer(view.id, 'add', 60))}>1 min</ToyButton>
            </div>
            <p className="hint">Le chronomètre ne change jamais d’étape tout seul : c’est toi qui décides quand passer à la suite.</p>
          </div>
        )}
        {view.status === 'drawing' && <p className="plain-text"><strong>{view.counts.submitted}/{view.counts.players}</strong> dessins terminés</p>}
        {view.status === 'voting' && <p className="plain-text"><strong>{view.counts.voted}/{view.counts.players}</strong> votes enregistrés</p>}
        {next && (
          <div className="row-buttons">
            <ToyButton variant="primary" size="xl" icon="check" disabled={busy || needMore || rulesOpen !== null || (behind && next.step === 'reveal' && view.counts.proposals === 2)} onClick={() => (next.confirm ? setConfirm('empty') : step())}>{busy ? 'Un instant…' : next.label}</ToyButton>
          </div>
        )}
        {inLobby && view.step === 'lobby' && (
          <div className="row-buttons">
            {rulesOpen !== null
              ? <p className="hint">Présentation en cours : termine-la ou quitte-la pour lancer la partie.</p>
              : <ToyButton variant="soft" icon="book" disabled={busy || !rulesSupported} onClick={() => showCard(0)}>Expliquer les règles du jeu</ToyButton>}
            {!rulesSupported && <p className="hint">Présentation indisponible : le serveur n’a pas la migration 0009.</p>}
          </div>
        )}
        {view.step === 'reveal' && view.counts.proposals === 2 && <p className="hint">Deux propositions seulement : pas de vote, la pièce décide (A = Pile, B = Face).</p>}
        {view.coin_pending && <p className="hint">{COIN_TEXTS.tie} Le résultat reste caché jusqu'au lancer.</p>}
        {view.step === 'result' && currentCoin && <p className="plain-text" role="status">{COIN_TEXTS.spoke} Proposition {currentCoin.label} : {coinReason(currentCoin.coin!)}</p>}
        {needMore && <p className="hint">Il faut au moins {view.min_players} dessinateurs pour lancer la partie ({view.counts.players} pour l’instant).</p>}
        {ended && <p className="plain-text">{deletionNotice(view.expires_at) ?? 'La partie est terminée.'}</p>}
      </ToyCard>

      <ToyCard tone="plain" title={`Dessinateurs (${view.counts.players}/${view.max_players})`} icon="pages">
        <PlayerChips players={view.players} showDone={timed} />
        {view.players.length === 0 && <p className="hint">Personne pour l’instant. Partage le lien ou le QR code.</p>}
        {view.host_plays && !ended && (
          <div className="row-buttons">
            <ToyButton variant="soft" size="s" icon="pencil" onClick={() => window.open(`#/game/${view.id}`, '_blank', 'noopener')}>Dessiner (mon écran de joueur)</ToyButton>
          </div>
        )}
      </ToyCard>

      {inLobby ? (
        <>
      {!ended && (
        <ToyCard tone="plain" title="Inviter des joueurs" icon="share">
          <div className="imp-invite">
            <QrCode text={inviteUrl} label="QR code d’invitation" />
            <div>
              <p className="plain-text">Les joueurs scannent le code ou ouvrent le lien depuis leur téléphone, leur tablette ou leur ordinateur.</p>
              <CopyButton text={inviteUrl}>Copier le lien d’invitation</CopyButton>
            </div>
          </div>
        </ToyCard>
      )}
      {displayUrl && (
        <ToyCard tone="lavender" title="Écran de diffusion" icon="eye">
          <p className="plain-text">Ouvre l’écran dans un nouvel onglet et partage <strong>uniquement cette fenêtre</strong> (partage d’écran, visioconférence ou vidéoprojecteur). Il ne contient aucune commande ni aucun dessin non révélé.</p>
          <div className="row-buttons">
            <ToyButton variant="primary" icon="eye" onClick={() => window.open(displayUrl, '_blank', 'noopener')}>Ouvrir l’écran de diffusion</ToyButton>
            <CopyButton text={displayUrl}>Copier le lien de l’écran</CopyButton>
          </div>
        </ToyCard>
      )}
        </>
      ) : (
        <>
      {displayUrl && (
        <ToyCard tone="lavender" title="Écran de diffusion" icon="eye">
          <p className="plain-text">Ouvre l’écran dans un nouvel onglet et partage <strong>uniquement cette fenêtre</strong> (partage d’écran, visioconférence ou vidéoprojecteur). Il ne contient aucune commande ni aucun dessin non révélé.</p>
          <div className="row-buttons">
            <ToyButton variant="primary" icon="eye" onClick={() => window.open(displayUrl, '_blank', 'noopener')}>Ouvrir l’écran de diffusion</ToyButton>
            <CopyButton text={displayUrl}>Copier le lien de l’écran</CopyButton>
          </div>
        </ToyCard>
      )}
      {!ended && (
        <ToyCard tone="plain" title="Inviter des joueurs" icon="share">
          <div className="imp-invite">
            <QrCode text={inviteUrl} label="QR code d’invitation" />
            <div>
              <p className="plain-text">Les joueurs scannent le code ou ouvrent le lien depuis leur téléphone, leur tablette ou leur ordinateur.</p>
              <CopyButton text={inviteUrl}>Copier le lien d’invitation</CopyButton>
            </div>
          </div>
        </ToyCard>
      )}
        </>
      )}

      {inLobby && rules && draft && (
        <ToyCard tone="plain" title="Réglages de la partie" icon="gear">
          <ConfigForm rules={rules} value={draft} onChange={(v) => { setDraft(v); setSaved(false); }} disabled={busy} />
          <div className="row-buttons">
            <ToyButton variant="soft" icon="check" disabled={busy || saved} onClick={() => void run(async () => { const r = await updateConfig(view.id, toPatch(draft)); setSaved(true); return r; })}>{saved ? 'Réglages enregistrés' : 'Enregistrer les réglages'}</ToyButton>
          </div>
        </ToyCard>
      )}

      {props.length > 0 && !ended && (
        <>
          <h2 className="imp-title">Propositions de la case {view.position}</h2>
          <div className="imp-grid">{props.map((p) => <ProposalCard key={p.id} p={p} images={images} />)}</div>
        </>
      )}
      {(view.cases.length > 0 || view.status === 'drawing') && <Strip cases={view.cases} total={view.total_cases} next={ended ? null : view.position} images={images} />}

      {ended && <ExportPanel view={view} />}
      {!ended && (
        <div className="row-buttons">
          <ToyButton variant="danger" size="s" disabled={busy} onClick={() => setConfirm('cancel')}>{inLobby ? 'Annuler la partie' : 'Interrompre la partie'}</ToyButton>
        </div>
      )}
      {ended && <div className="row-buttons"><ToyButton variant="soft" icon="home" onClick={() => go({ name: 'games' })}>Mes parties</ToyButton></div>}

      <ToyDialog
        open={confirm === 'cancel'}
        title={inLobby ? 'Annuler la partie ?' : 'Interrompre la partie ?'}
        tone="error"
        onClose={() => setConfirm(null)}
        actions={
          <>
            <ToyButton variant="ghost" onClick={() => setConfirm(null)}>Non, continuer</ToyButton>
            <ToyButton variant="danger" onClick={() => { setConfirm(null); void run(() => cancelGame(view.id)); }}>{inLobby ? 'Annuler la partie' : 'Interrompre'}</ToyButton>
          </>
        }
      >
        <p className="plain-text">La partie s’arrête pour tout le monde. Les dessins restent consultables et exportables jusqu’à leur suppression automatique.</p>
      </ToyDialog>
      <ToyDialog
        open={confirm === 'empty'}
        title="Aucun dessin envoyé"
        onClose={() => setConfirm(null)}
        actions={
          <>
            <ToyButton variant="ghost" onClick={() => setConfirm(null)}>Attendre</ToyButton>
            <ToyButton variant="primary" onClick={() => { setConfirm(null); step(); }}>Passer quand même</ToyButton>
          </>
        }
      >
        <p className="plain-text">Personne n’a encore terminé son dessin: la case sera rejouée avec un nouveau chronomètre.</p>
      </ToyDialog>
    </PageFrame>
  );
}

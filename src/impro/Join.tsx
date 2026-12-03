import { useEffect, useState } from 'react';
import { go } from '../app/router';
import { PageFrame } from '../pages/shared';
import { ToyButton, ToyCard } from '../ui';
import { joinGame, peekInvite } from './api';
import { NicknameCard, errorText } from './Home';
import type { ImproInvite } from './types';

/** Ce qu'un lien d'invitation révèle (mode, thème, animateur), puis l'entrée dans la partie. */
export function JoinScreen({ token }: { token: string }) {
  const [peek, setPeek] = useState<ImproInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    peekInvite(token).then(setPeek, (e) => setError(errorText(e)));
  }, [token]);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await joinGame(token);
      go({ name: 'impro', screen: 'game', arg: r.game.id }, true);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <PageFrame title="Cases Impro" subtitle="Dessiner. Voter. Recommencer." tone="lavender" backHref="#/lab/cases-impro">
      {peek && (
        <ToyCard tone="yellow" title={`${peek.from} t’invite à dessiner une BD`} icon="pencil">
          <p className="plain-text">{peek.theme ? <>Thème : <strong>{peek.theme}</strong></> : 'Le thème sera dévoilé au lancement.'}</p>
          <p className="hint">{peek.mode === 'live' ? 'Partie en direct' : 'Partie asynchrone'} · {peek.total_cases} cases · {peek.players}/{peek.max_players} dessinateurs</p>
        </ToyCard>
      )}
      <NicknameCard />
      {peek && (
        <div className="row-buttons">
          <ToyButton variant="primary" size="l" icon="play" disabled={busy || (!peek.joinable && !peek.mine)} onClick={() => void join()}>{peek.mine ? 'Retourner dans la partie' : busy ? 'Connexion…' : 'Rejoindre la partie'}</ToyButton>
        </div>
      )}
      {peek && !peek.joinable && !peek.mine && <p className="sv-notice" role="status">Cette partie ne peut plus accueillir de joueurs (complète ou déjà terminée).</p>}
      {!peek && !error && <p className="hint" role="status">Lecture de l’invitation…</p>}
      {error && <p className="sv-notice sv-notice--error" role="alert">{error}</p>}
    </PageFrame>
  );
}

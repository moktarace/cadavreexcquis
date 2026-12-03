import { useState } from 'react';
import { explain, isAdmin, linkEmail } from '../backend/api';
import { hrefOf } from '../app/router';
import { useInstall } from '../app/hooks';
import { useMe } from '../app/useMe';
import { ToyButton, ToyCard } from '../ui';
import { PageFrame, useAsync } from '../ui/Page';
import { NotificationsSection } from './Notifications';

declare const __BUILD_COMMIT__: string;
declare const __BUILD_TIME__: string;

export function SettingsPage() {
  const g = useMe();
  const install = useInstall();
  const [name, setName] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = useAsync(() => (g.me ? isAdmin() : Promise.resolve(false)), [g.me?.userId]);

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setMessage(ok);
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame title="Réglages" subtitle="Cases Impro" tone="lavender">
      <ToyCard title="Compte" icon="gear">
        {g.me ? (
          <>
            <label className="toy-field">
              <span>Pseudonyme (vu par les autres joueurs)</span>
              <input className="toy-input" value={name ?? g.nickname} maxLength={24} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="row-buttons">
              <ToyButton variant="primary" icon="check" loading={busy} disabled={!(name ?? g.nickname).trim()} onClick={() => run(() => g.rename(name ?? g.nickname), 'Pseudonyme enregistré.')}>
                Enregistrer
              </ToyButton>
            </div>
            <p className="hint">
              {g.me.isAnonymous
                ? 'Ton compte est anonyme et lié à cet appareil. Rattache une adresse e-mail pour le retrouver ailleurs.'
                : `Compte rattaché à ${g.me.email ?? 'une adresse e-mail'}.`}
            </p>
            {g.me.isAnonymous && (
              <>
                <label className="toy-field">
                  <span>Adresse e-mail</span>
                  <input className="toy-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
                </label>
                <div className="row-buttons">
                  <ToyButton variant="soft" disabled={!email.includes('@') || busy} onClick={() => run(() => linkEmail(email), 'Un message de confirmation a été envoyé.')}>
                    Rattacher mon compte
                  </ToyButton>
                </div>
              </>
            )}
            {admin.data && <ToyButton variant="soft" icon="gear" href={hrefOf({ name: 'admin' })}>Administration</ToyButton>}
            <p className="hint">Identifiant du compte (utile pour l’administration) : <code className="account-id">{g.me.userId}</code></p>
            {message && <p role="status" className="plain-text"><strong>{message}</strong></p>}
          </>
        ) : (
          <p className="hint">{g.error ?? 'Connexion…'}</p>
        )}
      </ToyCard>

      <NotificationsSection userId={g.me?.userId ?? null} />

      <ToyCard title="Installation" icon="download">
        {install.standalone ? (
          <p>Cases Impro est installé sur cet appareil.</p>
        ) : install.canPrompt ? (
          <div className="row-buttons">
            <ToyButton variant="primary" icon="download" onClick={install.install}>Installer l’application</ToyButton>
          </div>
        ) : install.isIos ? (
          <p>Sur iPhone et iPad : ouvre Cases Impro dans Safari, touche le bouton Partager, puis « Sur l’écran d’accueil ».</p>
        ) : (
          <p>
            L’installation automatique n’est pas proposée par ce navigateur. Utilise le menu du navigateur
            (« Installer l’application » ou « Ajouter à l’écran d’accueil »).
          </p>
        )}
      </ToyCard>

      <ToyCard title="Comment jouer" icon="book">
        <ol className="plain-text">
          <li>On dessine chacun une proposition pour la case, dans le même thème (320 × 240, 6 couleurs).</li>
          <li>On vote pour sa préférée : elle devient la case survivante, et la BD continue.</li>
          <li>Au bout de quelques cases, la BD est terminée : exporte-la avant que les dessins soient supprimés (48 h après la fin).</li>
        </ol>
      </ToyCard>
      <p className="hint">Version {__BUILD_COMMIT__.slice(0, 7)} · {new Date(__BUILD_TIME__).toLocaleDateString('fr-FR')}</p>
    </PageFrame>
  );
}

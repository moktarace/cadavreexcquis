import { useState } from 'react';
import { adminMaintenance, adminPurgeLog, explain, isAdmin, purgeFilesNow, type PurgeLogEntry } from '../backend/api';
import { hrefOf } from '../app/router';
import { ToyButton, ToyCard, ToyTabs, type TabDef } from '../ui';
import { Async, Loading, PageFrame, useAsync } from '../ui/Page';
import { AdminThemes } from './AdminThemes';

const TABS: readonly TabDef[] = [
  { id: 'themes', label: 'Thèmes', icon: 'book' },
  { id: 'maintenance', label: 'Maintenance', icon: 'gear' },
];

const when = (ms: number) => new Date(ms).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Espace privé: l'accès réel est contrôlé par le serveur (is_admin); cette page ne fait que l'afficher. */
export function AdminPage() {
  const access = useAsync(isAdmin, []);
  const [tab, setTab] = useState('themes');

  if (access.data === null && !access.error) return <PageFrame title="Administration" backHref={hrefOf({ name: 'home' })}><Loading /></PageFrame>;
  if (!access.data) {
    return (
      <PageFrame title="Page introuvable" backHref={hrefOf({ name: 'home' })}>
        <ToyCard tone="lavender"><p className="plain-text">Cette page n’existe pas.</p></ToyCard>
      </PageFrame>
    );
  }
  return (
    <PageFrame title="Administration" tone="lavender" backHref={hrefOf({ name: 'settings' })}>
      <div className="admin-tabs">
        <ToyTabs tabs={TABS} value={tab} onChange={(t) => t && setTab(t)} label="Sections" idPrefix="admin" />
      </div>
      <div id="admin-panel" role="tabpanel" aria-labelledby={`admin-${tab}`} className="stack">
        {tab === 'themes' && <AdminThemes />}
        {tab === 'maintenance' && <Maintenance />}
      </div>
    </PageFrame>
  );
}

const KIND_TEXT: Record<PurgeLogEntry['kind'], string> = { expiry: 'Suppression des dessins d’une partie', orphans: 'Fichiers orphelins' };

/** État de la suppression automatique, de la file de fichiers et des notifications. */
function Maintenance() {
  const state = useAsync(async () => ({ m: await adminMaintenance(), log: await adminPurgeLog() }), []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const purge = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await purgeFilesNow();
      setMessage(`${r.removed} fichier${r.removed > 1 ? 's' : ''} supprimé${r.removed > 1 ? 's' : ''}${r.failed ? `, ${r.failed} en échec` : ''}.`);
      state.reload();
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Async state={state}>
      {({ m, log }) => (
        <>
          <ToyCard tone={m.purgeArmed ? 'green' : 'pink'} title="Suppression automatique des dessins" icon="trash">
            <p className="plain-text">
              {m.purgeArmed
                ? 'Armée : les dessins sont supprimés 48 h après la fin de chaque partie.'
                : 'NON armée : rien n’est supprimé tant qu’elle ne l’est pas (select public.enable_expiry_purge(true) dans l’éditeur SQL, une fois la base vérifiée).'}
            </p>
          </ToyCard>
          <ToyCard tone="plain" title="État" icon="clock">
            <ul className="plain-text">
              <li>{m.gamesActive} partie{m.gamesActive > 1 ? 's' : ''} en cours</li>
              <li>{m.gamesWaitingPurge} partie{m.gamesWaitingPurge > 1 ? 's' : ''} terminée{m.gamesWaitingPurge > 1 ? 's' : ''}, dessins pas encore supprimés</li>
              <li>{m.filesPending} fichier{m.filesPending > 1 ? 's' : ''} à supprimer{m.filesFailing ? ` (dont ${m.filesFailing} en erreur)` : ''}</li>
              <li>{m.notificationsPending} notification{m.notificationsPending > 1 ? 's' : ''} en attente</li>
            </ul>
            <div className="row-buttons">
              <ToyButton variant="soft" size="s" icon="trash" loading={busy} disabled={m.filesPending === 0} onClick={() => void purge()}>Supprimer les fichiers maintenant</ToyButton>
              <ToyButton variant="ghost" size="s" icon="redo" onClick={state.reload}>Actualiser</ToyButton>
            </div>
            {message && <p className="hint" role="status">{message}</p>}
          </ToyCard>
          <ToyCard tone="plain" title="Journal de suppression" icon="book">
            {log.length === 0 ? (
              <p className="hint">Rien pour l’instant.</p>
            ) : (
              <ul className="admin-list">
                {log.map((l) => (
                  <li key={l.id} className="admin-row admin-row--compact">
                    <div className="admin-row__body">
                      <p><strong>{KIND_TEXT[l.kind]}</strong> <span className={`admin-status admin-status--${l.status === 'ok' ? 'ok' : 'alert'}`}>{l.status === 'ok' ? 'OK' : 'Erreur'}</span></p>
                      <p className="hint">{when(l.createdAt)}{l.details?.files_queued !== undefined ? ` · ${l.details.files_queued} fichiers mis en file` : ''}{l.error ? ` · ${l.error}` : ''}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </ToyCard>
        </>
      )}
    </Async>
  );
}

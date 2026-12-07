import { useState } from 'react';
import { ToyButton, ToyCard } from '../ui';
import { signedUrls } from './api';
import { RIGHTS_NOTICE, archivePlan, creditsText, download, exportScopes, safeName, sheetFiles, type ExportScope, type SheetFile } from './exports';
import { errorText } from './forms';
import { SheetFiles, useSheetFiles } from './SheetFiles';
import { deletionNotice } from './steps';
import type { ImproView } from './types';
import { zipStore } from './zip';

export async function fetchAll(paths: readonly string[]): Promise<Map<string, Blob>> {
  const urls = await signedUrls(paths);
  const out = new Map<string, Blob>();
  for (const p of paths) {
    const url = urls[p];
    if (!url) throw new Error('Un dessin n’est plus disponible (il a peut-être été supprimé).');
    const res = await fetch(url);
    if (!res.ok) throw new Error('Un dessin n’a pas pu être téléchargé: réessaie.');
    out.set(p, await res.blob());
  }
  return out;
}

/** La BD finale en images PNG portrait (quatre cases chacune), composées sur l'appareil, crédits des auteurs compris. */
export async function composeSheet(view: ImproView): Promise<SheetFile[]> {
  const files = await fetchAll(view.cases.map((c) => c.image_path));
  const images = await Promise.all(view.cases.map((c) => createImageBitmap(files.get(c.image_path)!)));
  try {
    return await sheetFiles(images, view.theme ?? 'Cases Impro', view.cases.map((c) => c.author));
  } finally {
    for (const i of images) i.close();
  }
}

/**
 * Exports de fin de partie: BD finale, ses propres propositions, toutes les propositions révélées. Tout se fait sur l'appareil.
 * `compact` (Multi asynchrone): seuls les ZIP, la BD finale ayant son propre bouton sur l'écran de fin.
 */
export function ExportPanel({ view, compact = false }: { view: ImproView; compact?: boolean }) {
  const [busy, setBusy] = useState<ExportScope | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sheet = useSheetFiles();
  const scopes = exportScopes(view);
  if (!scopes.sheet && !scopes.mine && !scopes.all) return null;
  const base = `cases-impro-${safeName(view.theme ?? 'bd')}`;

  const run = async (scope: ExportScope) => {
    setBusy(scope);
    setError(null);
    try {
      if (scope === 'sheet') {
        sheet.deliver(await composeSheet(view));
      } else {
        const plan = archivePlan(view, scope);
        const files = await fetchAll(plan.map((e) => e.path));
        const entries = await Promise.all(plan.map(async (e) => ({ name: e.name, data: new Uint8Array(await files.get(e.path)!.arrayBuffer()) })));
        entries.push({ name: 'credits.txt', data: new TextEncoder().encode(creditsText(view, scope)) });
        download(new Blob([zipStore(entries) as BlobPart], { type: 'application/zip' }), `${base}-${scope === 'mine' ? 'mes-propositions' : 'propositions'}.zip`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (compact) {
    if (!scopes.mine && !scopes.all) return null;
    return (
      <ToyCard tone="lavender" title="Autres exports" icon="download">
        <div className="row-buttons">
          {scopes.mine && <ToyButton variant="soft" icon="download" disabled={!!busy} onClick={() => void run('mine')}>{busy === 'mine' ? 'Préparation…' : 'Mes propositions (ZIP)'}</ToyButton>}
          {scopes.all && <ToyButton variant="soft" icon="download" disabled={!!busy} onClick={() => void run('all')}>{busy === 'all' ? 'Préparation…' : 'Toutes les propositions révélées (ZIP)'}</ToyButton>}
        </div>
        <p className="hint">{RIGHTS_NOTICE}</p>
        {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
      </ToyCard>
    );
  }

  return (
    <ToyCard tone="lavender" title="Exporter avant la suppression" icon="download">
      <p className="plain-text"><strong>{deletionNotice(view.expires_at) ?? 'Les dessins seront supprimés automatiquement.'}</strong></p>
      <div className="row-buttons">
        {scopes.sheet && <ToyButton variant="primary" icon="download" disabled={!!busy} onClick={() => void run('sheet')}>{busy === 'sheet' ? 'Préparation…' : view.status === 'finished' ? 'Exporter la BD finale (PNG)' : 'Exporter les cases retenues (PNG)'}</ToyButton>}
        {scopes.mine && <ToyButton variant="soft" icon="download" disabled={!!busy} onClick={() => void run('mine')}>{busy === 'mine' ? 'Préparation…' : 'Mes propositions (ZIP)'}</ToyButton>}
        {scopes.all && <ToyButton variant="soft" icon="download" disabled={!!busy} onClick={() => void run('all')}>{busy === 'all' ? 'Préparation…' : 'Toutes les propositions révélées (ZIP)'}</ToyButton>}
      </div>
      {sheet.files && <SheetFiles files={sheet.files} />}
      <p className="hint">{RIGHTS_NOTICE}</p>
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </ToyCard>
  );
}

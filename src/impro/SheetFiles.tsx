import { useEffect, useState } from 'react';
import { ToyButton } from '../ui';
import { download, type SheetFile } from './exports';

/** Une seule image: téléchargée tout de suite. Plusieurs: affichées pour être récupérées une à une, dans l'ordre. */
export function useSheetFiles() {
  const [files, setFiles] = useState<SheetFile[] | null>(null);
  const deliver = (list: SheetFile[]) => {
    if (list.length === 1) {
      download(list[0]!.blob, list[0]!.name);
      setFiles(null);
    } else setFiles(list);
  };
  return { files, deliver };
}

const asFile = (f: SheetFile) => new File([f.blob], f.name, { type: 'image/png' });
const canShareFiles = (f: SheetFile) => typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [asFile(f)] });

/** Les images d'une BD de plus de quatre cases: chacune s'enregistre ou se partage seule (iPhone: Fichiers, Photos, réseaux sociaux), sans archive. */
export function SheetFiles({ files }: { files: readonly SheetFile[] }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const list = files.map((f) => URL.createObjectURL(f.blob));
    setUrls(list);
    return () => list.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);
  const share = async (f: SheetFile) => {
    setError(null);
    try {
      await navigator.share({ files: [asFile(f)] });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError('Le partage n’a pas fonctionné : utilise « Enregistrer ».');
    }
  };
  return (
    <section className="sheet-files" aria-label="Images de la BD" data-testid="sheet-files">
      <p className="plain-text"><strong>{files.length} images</strong> à publier dans l’ordre. Enregistre ou partage chacune, ou garde le doigt appuyé sur l’image.</p>
      <ol className="sheet-files__list">
        {files.map((f, i) => (
          <li key={f.name} className="sheet-files__item">
            {urls[i] && <img src={urls[i]} alt={`Image ${i + 1} sur ${files.length} de la BD`} width={1080} height={1350} loading="lazy" decoding="async" />}
            <div className="sheet-files__row">
              <span className="sheet-files__no">Image {i + 1}/{files.length}</span>
              <ToyButton variant="soft" size="s" icon="download" aria-label={`Enregistrer l’image ${i + 1} sur ${files.length}`} onClick={() => download(f.blob, f.name)}>Enregistrer</ToyButton>
              {canShareFiles(f) && <ToyButton variant="soft" size="s" icon="share" aria-label={`Partager l’image ${i + 1} sur ${files.length}`} onClick={() => void share(f)}>Partager</ToyButton>}
            </div>
          </li>
        ))}
      </ol>
      {error && <p className="imp-notice imp-notice--error" role="alert">{error}</p>}
    </section>
  );
}

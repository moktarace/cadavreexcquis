import { HEIGHT, WIDTH } from '../editor/palette';
import type { ImproView } from './types';

export const RIGHTS_NOTICE =
  'Ces dessins sont l’œuvre de leurs auteurs. Le droit de les télécharger dans le cadre du jeu n’autorise ni leur publication ni leur exploitation commerciale sans l’accord de chaque auteur.';

export type ExportScope = 'sheet' | 'mine' | 'all';

/** Ce qui peut encore être exporté de cette partie (les dessins sont supprimés après la date annoncée). */
export function exportScopes(v: Pick<ImproView, 'status' | 'purged_at' | 'cases' | 'proposals'>): Record<ExportScope, boolean> {
  const open = (v.status === 'finished' || v.status === 'abandoned') && !v.purged_at;
  return { sheet: open && v.cases.length > 0, mine: open && v.proposals.some((p) => p.mine), all: open && v.proposals.some((p) => p.label) };
}

/** Nom de fichier sûr (sans séparateur de chemin, sans caractère de contrôle ni réservé), borné. */
export function safeName(s: string, max = 32): string {
  const clean = s.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, '-').replace(/^[.-]+/, '').slice(0, max);
  return clean || 'sans-nom';
}

export interface ArchiveEntry {
  name: string;
  path: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Fichiers d'une archive: `all` = toutes les propositions révélées, `mine` = les siennes. L'auteur n'est nommé que s'il est connu. */
export function archivePlan(v: Pick<ImproView, 'proposals'>, scope: 'mine' | 'all'): ArchiveEntry[] {
  const list = v.proposals.filter((p) => (scope === 'mine' ? p.mine : !!p.label));
  return list
    .slice()
    .sort((a, b) => a.position - b.position || (a.label ?? '').localeCompare(b.label ?? ''))
    .map((p) => {
      const bits = [`case-${pad(p.position)}`, p.label ?? 'non-revelee'];
      if (p.selected) bits.push('survivante');
      if (scope === 'all' && p.author) bits.push(safeName(p.author));
      if (scope === 'mine') bits.push('mon-dessin');
      return { name: `${bits.join('_')}.png`, path: p.image_path };
    });
}

/** `credits.txt` joint aux archives: titre, auteurs par case, avertissement sur les droits. */
export function creditsText(v: Pick<ImproView, 'theme' | 'cases' | 'proposals' | 'expires_at'>, scope: 'mine' | 'all'): string {
  const lines = [`Cases Impro — « ${v.theme ?? 'sans thème'} »`, ''];
  if (v.cases.length) {
    lines.push('Cases retenues :');
    for (const c of v.cases) lines.push(`  Case ${c.position} — ${c.author} (proposition ${c.label}${c.method === 'coin' ? ', à pile ou face' : c.votes === null ? '' : `, ${c.votes} voix`})`);
    lines.push('');
  }
  if (scope === 'all') {
    const others = v.proposals.filter((p) => p.label && !p.selected && p.author);
    if (others.length) {
      lines.push('Autres propositions :');
      for (const p of others) lines.push(`  Case ${p.position} — proposition ${p.label} par ${p.author} (${p.votes === null ? 'non retenue' : `${p.votes} voix`})`);
      lines.push('');
    }
  }
  lines.push(RIGHTS_NOTICE);
  return lines.join('\n') + '\n';
}

const MARGIN = 10;
const HEAD = 48;
const CAPTION = 26;
const FOOT = 34;

/** Planche de la BD finale à la résolution réelle (320 × 240 par case), avec titre, auteur de chaque case et avertissement. */
export async function sheetPng(images: readonly (CanvasImageSource | undefined)[], title: string, credits: readonly string[], footer = 'Dessins de leurs auteurs : ne pas publier ni exploiter sans leur accord.'): Promise<Blob> {
  const cols = Math.min(images.length, 4);
  const rows = Math.ceil(images.length / cols);
  const canvas = document.createElement('canvas');
  canvas.width = MARGIN + cols * (WIDTH + MARGIN);
  canvas.height = HEAD + rows * (HEIGHT + CAPTION + MARGIN) + FOOT;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff8e7';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#3b2a63';
  ctx.textBaseline = 'middle';
  ctx.font = "900 22px 'Nunito', ui-rounded, system-ui, sans-serif";
  ctx.fillText(title.slice(0, 70), MARGIN, HEAD / 2);
  ctx.imageSmoothingEnabled = false;
  images.forEach((img, i) => {
    const x = MARGIN + (i % cols) * (WIDTH + MARGIN);
    const y = HEAD + Math.floor(i / cols) * (HEIGHT + CAPTION + MARGIN);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x, y, WIDTH, HEIGHT);
    if (img) ctx.drawImage(img, x, y, WIDTH, HEIGHT);
    ctx.strokeStyle = '#3b2a63';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 1, y - 1, WIDTH + 2, HEIGHT + 2);
    ctx.fillStyle = '#3b2a63';
    ctx.font = "800 15px 'Nunito', ui-rounded, system-ui, sans-serif";
    ctx.fillText(`${i + 1}${credits[i] ? `. ${credits[i]}` : ''}`.slice(0, 40), x, y + HEIGHT + CAPTION / 2 + 2);
  });
  ctx.font = "italic 700 11px 'Nunito', ui-rounded, system-ui, sans-serif";
  ctx.fillStyle = '#6c5a9b';
  ctx.fillText(footer, MARGIN, canvas.height - FOOT / 2);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Export PNG impossible sur ce navigateur');
  return blob;
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

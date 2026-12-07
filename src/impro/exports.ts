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

export const SHEET_W = 1080;
export const SHEET_H = 1350;
/** Quatre cases par image (deux lignes de deux), lues de gauche à droite puis de haut en bas. */
export const SHEET_PER_PAGE = 4;
export const SHEET_FOOTER = 'Dessins de leurs auteurs : ne pas publier ni exploiter sans leur accord.';
export const SHEET_FOOTER_SOLO = 'Une BD Cases Impro dessinée en solo.';

const FONT = "'Nunito', ui-rounded, system-ui, sans-serif";
const INK = '#3b2a63';
const PAPER = '#fff8e7';
const SOFT = '#5b4a8c';
// Cases 4:3 à l'échelle exacte 1,6 des dessins 320 × 240; marges et gouttière courtes pour garder la place aux dessins.
const SIDE = 18;
const GUTTER = 20;
const CELL_W = 512;
const CELL_H = 384;
const CAPTION_H = 56;
const ROW_GAP = 24;
const TEXT_X = 26;
const HEAD_TOP = 26;
const HEAD_H = 112;
const FOOT_PAD = 22;
const FOOT_LINE = 36;
const FOOT_SIZE = 28;
const CAPTION_SIZE = 30;
const COUNTER_SIZE = 36;

export const sheetPageCount = (cases: number) => Math.max(1, Math.ceil(cases / SHEET_PER_PAGE));

/** Nom de fichier lisible et trié: « la-loi-du-plus-fort-01-sur-04.png » (une seule image: « la-loi-du-plus-fort.png »). */
export function slugName(s: string, max = 40): string {
  const slug = s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
  return slug || 'bd';
}

export function sheetFileNames(title: string, pages: number): string[] {
  const slug = slugName(title);
  if (pages <= 1) return [`${slug}.png`];
  const width = Math.max(2, String(pages).length);
  const pad2 = (n: number) => String(n).padStart(width, '0');
  return Array.from({ length: pages }, (_, i) => `${slug}-${pad2(i + 1)}-sur-${pad2(pages)}.png`);
}

type Measure = (s: string) => number;

/** Tronque avec « … » le moins possible pour tenir dans `max`. */
export function ellipsize(measure: Measure, text: string, max: number): string {
  if (measure(text) <= max) return text;
  const chars = Array.from(text);
  const cut = (n: number) => `${chars.slice(0, n).join('').trimEnd()}…`;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(cut(mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  return cut(lo);
}

/** Retour à la ligne par mots; au-delà de `maxLines`, la fin est tronquée par « … ». Aucune ligne ne dépasse `max`. */
export function wrapLines(measure: Measure, text: string, max: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const trial = cur ? `${cur} ${w}` : w;
    if (!cur || measure(trial) <= max) cur = trial;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  const kept = lines.slice(0, maxLines - 1);
  const rest = lines.slice(maxLines - 1).join(' ');
  return [...kept, ...(rest ? [rest] : [])].map((l) => ellipsize(measure, l, max));
}

/** Titre: une ligne la plus grande possible, sinon deux lignes, sinon tronqué. */
export function titleLayout(measureAt: (size: number) => Measure, title: string, max: number): { size: number; lines: string[] } {
  const clean = title.replace(/\s+/g, ' ').trim();
  for (let size = 54; size >= 40; size -= 2) if (measureAt(size)(clean) <= max) return { size, lines: [clean] };
  for (const size of [48, 44, 40]) {
    const lines = wrapLines(measureAt(size), clean, max, 2);
    if (lines.join(' ') === clean) return { size, lines };
  }
  return { size: 40, lines: wrapLines(measureAt(40), clean, max, 2) };
}

export interface SheetCell {
  /** Rang dans la BD, depuis 0. */
  index: number;
  x: number;
  y: number;
  /** Ligne de texte de la légende (milieu). */
  captionY: number;
}

/** Positions des cases d'une image: grille centrée entre l'en-tête et le pied de page. */
export function sheetCells(first: number, count: number, footLines: number): SheetCell[] {
  const rows = Math.ceil(count / 2);
  const gridH = rows * (CELL_H + CAPTION_H) + (rows - 1) * ROW_GAP;
  const top = HEAD_TOP + HEAD_H;
  const bottom = SHEET_H - (FOOT_PAD * 2 + footLines * FOOT_LINE);
  const y0 = top + Math.max(0, Math.floor((bottom - top - gridH) / 2));
  return Array.from({ length: count }, (_, i) => {
    const y = y0 + Math.floor(i / 2) * (CELL_H + CAPTION_H + ROW_GAP);
    return { index: first + i, x: SIDE + (i % 2) * (CELL_W + GUTTER), y, captionY: y + CELL_H + CAPTION_H / 2 };
  });
}

export interface SheetFile {
  name: string;
  blob: Blob;
}

export type SheetImage = ImageBitmap | HTMLImageElement | HTMLCanvasElement;
const sizeOf = (img: SheetImage) => ('naturalWidth' in img ? { w: img.naturalWidth, h: img.naturalHeight } : { w: img.width, h: img.height });

function drawCase(ctx: CanvasRenderingContext2D, img: SheetImage, x: number, y: number) {
  const { w, h } = sizeOf(img);
  const scale = Math.min(CELL_W / w, CELL_H / h);
  const dw = Math.round(w * scale);
  const dh = Math.round(h * scale);
  const dx = x + Math.floor((CELL_W - dw) / 2);
  const dy = y + Math.floor((CELL_H - dh) / 2);
  ctx.fillStyle = '#fff';
  ctx.fillRect(dx, dy, dw, dh);
  // Agrandissement entier sans lissage (pixels nets), puis réduction douce jusqu'à la taille de la case.
  const k = Math.max(1, Math.ceil(scale));
  const tmp = document.createElement('canvas');
  tmp.width = w * k;
  tmp.height = h * k;
  const t = tmp.getContext('2d')!;
  t.imageSmoothingEnabled = false;
  t.drawImage(img, 0, 0, tmp.width, tmp.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tmp, dx, dy, dw, dh);
  // Safari libère mal les canvas: les tampons sont réduits à zéro dès qu'ils ont servi (16 images de 1080 × 1350 pour 64 cases).
  tmp.width = tmp.height = 0;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.strokeRect(dx - 1.5, dy - 1.5, dw + 3, dh + 3);
}

async function renderPage(images: readonly (SheetImage | undefined)[], first: number, pages: number, page: number, title: string, credits: readonly string[], footer: string): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = SHEET_W;
  canvas.height = SHEET_H;
  const ctx = canvas.getContext('2d')!;
  const measureAt = (font: string): Measure => (s) => {
    ctx.font = font;
    return ctx.measureText(s).width;
  };
  const titleFont = (size: number) => `900 ${size}px ${FONT}`;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, SHEET_W, SHEET_H);
  ctx.textBaseline = 'middle';

  // En-tête: titre (jusqu'à deux lignes), repère « 1/2 » toujours au même endroit.
  const counter = `${page + 1}/${pages}`;
  const counterW = pages > 1 ? measureAt(`800 ${COUNTER_SIZE}px ${FONT}`)(`${pages}/${pages}`) + 28 : 0;
  const { size, lines } = titleLayout((s) => measureAt(titleFont(s)), title.slice(0, 160), SHEET_W - 2 * TEXT_X - counterW);
  const lineH = Math.round(size * 1.18);
  const blockTop = HEAD_TOP + (HEAD_H - lines.length * lineH) / 2;
  ctx.fillStyle = INK;
  ctx.font = titleFont(size);
  ctx.textAlign = 'left';
  lines.forEach((l, i) => ctx.fillText(l, TEXT_X, blockTop + lineH * (i + 0.5)));
  if (pages > 1) {
    ctx.fillStyle = SOFT;
    ctx.font = `800 ${COUNTER_SIZE}px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(counter, SHEET_W - TEXT_X, HEAD_TOP + HEAD_H / 2);
    ctx.textAlign = 'left';
  }

  // Pied de page: mention sur les droits.
  const footFont = `italic 700 ${FOOT_SIZE}px ${FONT}`;
  const footLines = wrapLines(measureAt(footFont), footer, SHEET_W - 2 * TEXT_X, 3);
  ctx.fillStyle = SOFT;
  ctx.font = footFont;
  const footTop = SHEET_H - FOOT_PAD - footLines.length * FOOT_LINE;
  footLines.forEach((l, i) => ctx.fillText(l, TEXT_X, footTop + FOOT_LINE * (i + 0.5)));

  // Cases: numéro dans la BD et auteur, sans jamais déborder sur la case voisine.
  const slice = images.slice(first, first + SHEET_PER_PAGE);
  const capFont = `800 ${CAPTION_SIZE}px ${FONT}`;
  for (const c of sheetCells(first, slice.length, footLines.length)) {
    const img = slice[c.index - first];
    if (img) drawCase(ctx, img, c.x, c.y);
    const author = credits[c.index];
    const prefix = author ? `${c.index + 1}. ` : `${c.index + 1}`;
    ctx.fillStyle = INK;
    ctx.font = capFont;
    const room = CELL_W - measureAt(capFont)(prefix);
    ctx.fillText(prefix + (author ? ellipsize(measureAt(capFont), author, room) : ''), c.x, c.captionY);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('Export PNG impossible sur ce navigateur');
  return blob;
}

/**
 * La BD finale en images PNG portrait 1080 × 1350 (quatre cases par image, titre et auteurs compris), composées sur l'appareil.
 * Toutes les cases sont conservées: 4 cases = 1 image, 8 = 2, 16 = 4.
 */
export async function sheetFiles(images: readonly (SheetImage | undefined)[], title: string, credits: readonly string[], footer = SHEET_FOOTER): Promise<SheetFile[]> {
  const pages = sheetPageCount(images.length);
  const names = sheetFileNames(title, pages);
  const files: SheetFile[] = [];
  for (let p = 0; p < pages; p++) files.push({ name: names[p]!, blob: await renderPage(images, p * SHEET_PER_PAGE, pages, p, title, credits, footer) });
  return files;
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

/**
 * Illustrations de la présentation des règles: une même petite histoire (« Un boulanger jaloux ») en pixel art 40 × 30, dessinée ici en
 * code, sans image externe (l'application reste hors ligne). Ce sont des exemples fictifs: jamais de vrais dessins de la partie.
 */
export const SCENE_W = 40;
export const SCENE_H = 30;

export type SceneName = 'start' | 'spy' | 'loaf' | 'sabotage' | 'duel' | 'peace';
/** Les scènes dans l'ordre de l'histoire: la planche d'exemple les enchaîne. */
export const STORY: readonly SceneName[] = ['start', 'sabotage', 'duel', 'peace'];
export const SCENE_LABELS: Record<SceneName, string> = {
  start: 'Le boulanger regarde la boulangerie du voisin, pleine de clients',
  spy: 'Le boulanger espionne le voisin avec des jumelles',
  loaf: 'Le boulanger prépare un pain géant',
  sabotage: 'Le boulanger verse du sel dans la pâte du voisin, la nuit',
  duel: 'Duel de baguettes entre les deux boulangers',
  peace: 'Les deux boulangers partagent un gâteau',
};

/** Palette des scènes (les clés sont celles des grilles). */
export const SCENE_PALETTE: Readonly<Record<string, string>> = {
  s: '#bfe3ff', n: '#2f2457', g: '#62d58c', G: '#3fae6a', y: '#ffd84d', o: '#ff9f43', r: '#e0455b', w: '#ffffff', b: '#8b5a3c',
  B: '#e0a458', k: '#2b1d4f', p: '#ff9fb9', l: '#b9a7ff', u: '#4a90e2', d: '#8d86a8', f: '#ffd7b3', v: '#8fdc6a', c: '#fff3d6',
};

class Grid {
  readonly rows: string[][];
  constructor(bg: string) {
    this.rows = Array.from({ length: SCENE_H }, () => Array<string>(SCENE_W).fill(bg));
  }
  px(x: number, y: number, c: string) {
    if (x >= 0 && x < SCENE_W && y >= 0 && y < SCENE_H) this.rows[y]![x] = c;
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: string) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.px(x, y, c);
  }
  frame(x0: number, y0: number, x1: number, y1: number, c: string) {
    for (let x = x0; x <= x1; x++) { this.px(x, y0, c); this.px(x, y1, c); }
    for (let y = y0; y <= y1; y++) { this.px(x0, y, c); this.px(x1, y, c); }
  }
  disc(cx: number, cy: number, r: number, c: string) {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + 1) this.px(cx + x, cy + y, c);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, c: string) {
    for (let y = -ry; y <= ry; y++) for (let x = -rx; x <= rx; x++) if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1.05) this.px(cx + x, cy + y, c);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: string) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) this.px(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), c);
  }
  /** Pose un petit sprite (`.` = transparent); `swap` remplace des couleurs (tablier, peau…). */
  stamp(rows: readonly string[], x: number, y: number, swap: Readonly<Record<string, string>> = {}) {
    rows.forEach((row, dy) => [...row].forEach((ch, dx) => { if (ch !== '.') this.px(x + dx, y + dy, swap[ch] ?? ch); }));
  }
  out(): string[] {
    return this.rows.map((r) => r.join(''));
  }
}

const GROUND = 22;

// Le boulanger: toque, moustache, veste blanche et tablier (`a`). Sept colonnes, seize lignes; les pieds sont sur la ligne `y + 15`.
const BAKER = [
  '..www..', '.wwwww.', '.wwwww.', '.kkkkk.', '.fffff.', '.fkfkf.', '.bbbbb.', '..fff..',
  '.wwwww.', 'fwaaawf', 'fwaaawf', '.waaaw.', '.waaaw.', '.uu.uu.', '.uu.uu.', '.kk.kk.',
];
const CUSTOMER = ['.f.', 'fff', 'ccc', 'ccc', '.k.', '.k.'];
const HEART = ['.r.r.', 'rrrrr', '.rrr.', '..r..'];
const SACK = ['..yy..', '.kwwk.', 'kwwwwk', 'kwwwwk', 'kwwwwk', '.kkkk.'];
const STAR = ['..y..', '.yyy.', 'yyyyy', '.yyy.', '..y..'];

function baker(g: Grid, x: number, feetY: number, o: { apron?: string; jealous?: boolean } = {}) {
  const swap: Record<string, string> = { a: o.apron ?? 'r' };
  if (o.jealous) { swap.f = 'v'; }
  g.stamp(BAKER, x, feetY - 15, swap);
  if (o.jealous) { g.px(x + 1, feetY - 11, 'k'); g.px(x + 5, feetY - 11, 'k'); g.px(x + 2, feetY - 12, 'k'); g.px(x + 4, feetY - 12, 'k'); }
}

/** Une boulangerie: toit, auvent rayé, vitrine, porte. `lively`: auvent rouge et enseigne dorée; sinon, tout est terne. */
function shop(g: Grid, x: number, top: number, lively: boolean) {
  const awning = lively ? 'r' : 'd';
  g.rect(x - 1, top, x + 12, top + 1, 'b');
  g.rect(x, top + 2, x + 11, GROUND - 1, 'c');
  for (let i = 0; i < 12; i++) { g.px(x + i, top + 4, i % 2 ? 'w' : awning); g.px(x + i, top + 5, i % 2 ? 'w' : awning); }
  g.rect(x + 3, top + 2, x + 8, top + 3, lively ? 'y' : 'd');
  g.rect(x + 1, top + 7, x + 4, top + 10, 'u');
  g.rect(x + 7, top + 6, x + 10, GROUND - 1, 'b');
  g.px(x + 8, top + 9, 'y');
  g.rect(x + 9, top - 3, x + 10, top - 1, 'd');
  g.frame(x - 1, top, x + 12, GROUND - 1, 'k');
}

function sky(g: Grid, sun = true) {
  g.rect(0, GROUND, SCENE_W - 1, SCENE_H - 1, 'g');
  g.rect(0, GROUND, SCENE_W - 1, GROUND, 'G');
  if (sun) g.disc(34, 5, 3, 'y');
  g.rect(4, 4, 8, 5, 'w'); g.rect(6, 3, 10, 4, 'w'); g.rect(24, 7, 28, 8, 'w');
}

function night(g: Grid) {
  g.rect(0, GROUND, SCENE_W - 1, SCENE_H - 1, 'G');
  g.disc(33, 5, 3, 'y'); g.disc(34, 4, 2, 'n');
  for (const [x, y] of [[3, 3], [9, 6], [16, 2], [22, 5], [28, 9], [5, 11], [12, 9]] as const) g.px(x, y, 'w');
}

export function sceneRows(name: SceneName): string[] {
  const g = new Grid(name === 'sabotage' ? 'n' : 's');
  switch (name) {
    case 'start':
      sky(g);
      shop(g, 2, 10, false);
      baker(g, 16, GROUND, { jealous: true });
      shop(g, 27, 9, true);
      for (const x of [20, 24, 28]) g.stamp(CUSTOMER, x, GROUND - 5, { c: x === 24 ? 'p' : 'l' });
      break;
    case 'spy': {
      sky(g);
      shop(g, 27, 9, true);
      for (const x of [20, 24, 28]) g.stamp(CUSTOMER, x, GROUND - 5, { c: x === 24 ? 'o' : 'p' });
      baker(g, 6, GROUND + 5, { jealous: true });
      g.rect(3, 19, 14, GROUND + 2, 'b');
      for (let x = 3; x <= 14; x += 3) g.rect(x, 20, x, GROUND + 2, 'r');
      g.rect(3, 19, 14, 19, 'B');
      g.rect(13, 13, 17, 15, 'k'); g.rect(14, 14, 16, 14, 'u');
      break;
    }
    case 'loaf':
      sky(g);
      baker(g, 4, GROUND);
      g.ellipse(24, 15, 12, 7, 'k'); g.ellipse(24, 15, 11, 6, 'B');
      for (const dx of [-6, -1, 4]) g.line(24 + dx, 11, 27 + dx, 14, 'o');
      g.stamp(STAR, 11, 7); g.stamp(STAR, 34, 6);
      g.px(15, 12, 'y'); g.px(36, 14, 'y');
      break;
    case 'sabotage':
      night(g);
      shop(g, 26, 9, false);
      baker(g, 5, GROUND);
      g.stamp(SACK, 13, 10);
      for (const [x, y] of [[15, 17], [16, 19], [15, 21]] as const) g.px(x, y, 'w');
      g.rect(14, 24, 21, 25, 'b'); g.rect(13, 23, 22, 23, 'B');
      break;
    case 'duel':
      sky(g);
      baker(g, 4, GROUND);
      baker(g, 29, GROUND, { apron: 'u' });
      g.line(12, 14, 22, 5, 'B'); g.line(13, 14, 23, 5, 'o');
      g.line(27, 14, 17, 5, 'B'); g.line(26, 14, 16, 5, 'o');
      g.stamp(STAR, 18, 2);
      break;
    case 'peace':
      sky(g);
      baker(g, 6, GROUND);
      baker(g, 27, GROUND, { apron: 'u' });
      g.rect(15, 17, 24, 21, 'p'); g.rect(15, 17, 24, 18, 'w'); g.frame(14, 16, 25, 22, 'k');
      for (const x of [17, 20, 23]) { g.rect(x, 13, x, 15, 'y'); }
      g.stamp(HEART, 17, 6); g.stamp(HEART, 9, 9); g.stamp(HEART, 27, 9);
      break;
  }
  return g.out();
}

// Le dessinateur: béret (couleur `x`), visage, pull de la même couleur. Neuf colonnes, onze lignes.
const ARTIST = ['..xxxxx..', '.xxxxxxx.', '..fffff..', '..fkfkf..', '..fffff..', '...fff...', '.xxxxxxx.', 'fxxxxxxxf', '.xxxxxxx.', '.xx...xx.', '.kk...kk.'];
export const ARTIST_COLORS = ['r', 'u', 'v', 'p', 'l', 'o'] as const;
export function artistRows(color: string): string[] {
  return ARTIST.map((r) => r.replaceAll('x', color));
}
export const ARTIST_W = 9;
export const ARTIST_H = 11;

/** Une horloge 12 × 12 (illustration du temps de dessin: elle ne tourne pas et ne mesure rien). */
export const CLOCK_ROWS = [
  '....kkkk....', '..kkwwwwkk..', '.kwwwwrwwwk.', '.kwwwwrwwwk.', 'kwwwwwrwwwwk', 'kwwwwwrrrwwk',
  'kwwwwwwwwwwk', 'kwwwwwwwwwwk', '.kwwwwwwwwk.', '.kwwwwwwwwk.', '..kkwwwwkk..', '....kkkk....',
];

/** Flèche « puis » 9 × 7. */
export const ARROW_ROWS = ['....k....', '....kk...', 'kkkkkkk..', 'kkkkkkkk.', 'kkkkkkk..', '....kk...', '....k....'];

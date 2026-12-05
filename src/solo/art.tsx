/**
 * Pixel art du Solo: le Rédacteur en chef (cinq expressions) et une icône par famille de contrainte. Tout est dessiné ici, en SVG,
 * sans image externe: l'application reste entièrement hors ligne.
 */
import type { Family } from './constraints';

type Palette = Readonly<Record<string, string>>;

/** Rend une grille de caractères en SVG net (une ligne = un tableau de rectangles contigus de même couleur). */
export function PixelArt({ rows, palette, size, label, className }: { rows: readonly string[]; palette: Palette; size: number; label?: string; className?: string }) {
  const w = rows[0]!.length;
  const rects: React.ReactElement[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const fill = palette[row[x]!];
      if (!fill) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < row.length && row[x + run] === row[x]) run++;
      rects.push(<rect key={`${x}-${y}`} x={x} y={y} width={run} height={1} fill={fill} />);
      x += run;
    }
  });
  return (
    <svg className={className} width={size} height={(size * rows.length) / w} viewBox={`0 0 ${w} ${rows.length}`} shapeRendering="crispEdges" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      {rects}
    </svg>
  );
}

// ───────────── Le Rédacteur en chef ─────────────

export type Mood = 'neutral' | 'stern' | 'mocking' | 'pleased' | 'surprised';
export const MOODS: readonly Mood[] = ['neutral', 'stern', 'mocking', 'pleased', 'surprised'];

const CW = 20;
const CH = 23;
const CHIEF_PALETTE: Palette = {
  k: '#2b1d4f', s: '#ffd7b3', S: '#f0ad7c', h: '#d9d4ea', n: '#5b3fb0', N: '#3f2a85', w: '#ffffff', r: '#e0455b', m: '#8b1d3f', p: '#ff9fb9', y: '#ffd84d',
};

/** Dessine le Rédacteur en chef: un visage commun, seuls sourcils, yeux, bouche et accessoires changent. */
export function chiefRows(mood: Mood): string[] {
  const g = Array.from({ length: CH }, () => Array<string>(CW).fill('.'));
  const put = (r: number, c: number, ch: string) => { g[r]![c] = ch; };
  const span = (r: number, c0: number, c1: number, ch: string) => { for (let c = c0; c <= c1; c++) put(r, c, ch); };

  // Costume: veste violette, col blanc, cravate rouge.
  for (let r = 17; r <= 22; r++) { put(r, 2, 'k'); put(r, 17, 'k'); span(r, 3, 16, 'n'); }
  span(17, 3, 7, 'k'); span(17, 12, 16, 'k'); span(17, 8, 11, 'S');
  span(18, 7, 12, 'w'); put(18, 6, 'N'); put(18, 13, 'N'); put(19, 7, 'N'); put(19, 12, 'N');
  for (let r = 18; r <= 22; r++) span(r, 9, 10, 'r');
  put(22, 9, 'r'); put(22, 10, 'r');

  // Tête: rectangle arrondi, cheveux gris, oreilles.
  span(1, 5, 14, 'k');
  put(2, 4, 'k'); span(2, 5, 14, 'h'); put(2, 15, 'k');
  for (let r = 3; r <= 15; r++) { put(r, 3, 'k'); put(r, 16, 'k'); span(r, 4, 15, 's'); }
  span(3, 4, 15, 'h');
  span(4, 4, 5, 'h'); span(4, 14, 15, 'h'); put(5, 4, 'h'); put(5, 15, 'h');
  put(16, 4, 'k'); put(16, 15, 'k'); span(16, 5, 14, 'k');
  put(15, 4, 'k'); put(15, 15, 'k');
  for (const [r, c, ch] of [[8, 2, 's'], [9, 2, 's'], [8, 1, 'k'], [9, 1, 'k'], [7, 2, 'k'], [10, 2, 'k'], [8, 17, 's'], [9, 17, 's'], [8, 18, 'k'], [9, 18, 'k'], [7, 17, 'k'], [10, 17, 'k']] as const) put(r, c, ch);

  // Lunettes épaisses: deux verres blancs de 3×3.
  for (const [c0, c1] of [[4, 8], [11, 15]] as const) {
    span(7, c0, c1, 'k'); span(11, c0, c1, 'k');
    for (let r = 8; r <= 10; r++) { put(r, c0, 'k'); put(r, c1, 'k'); span(r, c0 + 1, c1 - 1, 'w'); }
  }
  span(9, 9, 10, 'k');
  span(12, 9, 10, 'S');
  span(13, 6, 13, 'h');

  const pupils = (cols: readonly number[], rows: readonly number[]) => { for (const c of cols) for (const r of rows) put(r, c, 'k'); };
  const brows = (cells: readonly (readonly [number, number])[]) => { for (const [r, c] of cells) put(r, c, 'k'); };
  const hline = (r: number, c0: number, c1: number) => span(r, c0, c1, 'k');

  switch (mood) {
    case 'neutral':
      brows([[5, 5], [5, 6], [5, 7], [5, 12], [5, 13], [5, 14]]);
      pupils([6, 13], [9, 10]);
      hline(14, 8, 11);
      break;
    case 'stern':
      // Sourcils en V, paupières lourdes, bouche en U renversé.
      brows([[5, 5], [5, 6], [6, 7], [6, 8], [6, 11], [6, 12], [5, 13], [5, 14]]);
      span(8, 5, 7, 'k'); span(8, 12, 14, 'k');
      pupils([6, 13], [9]);
      hline(14, 7, 12);
      put(15, 7, 'k'); put(15, 12, 'k');
      break;
    case 'mocking':
      // Un sourcil levé, regard en coin, sourire en biais.
      brows([[4, 5], [4, 6], [4, 7], [5, 12], [5, 13], [5, 14]]);
      span(8, 5, 7, 'k');
      pupils([7, 14], [9, 10]);
      hline(14, 7, 11); put(13, 12, 'k'); put(13, 13, 'k');
      break;
    case 'pleased':
      // Yeux fermés en arcs, joues roses, sourire.
      brows([[5, 5], [5, 6], [5, 7], [5, 12], [5, 13], [5, 14]]);
      for (const c of [5, 12]) { put(10, c, 'k'); put(9, c + 1, 'k'); put(10, c + 2, 'k'); }
      span(12, 5, 6, 'p'); span(12, 13, 14, 'p');
      put(14, 7, 'k'); put(14, 12, 'k'); hline(15, 8, 11);
      break;
    case 'surprised':
      // Sourcils haut perchés, pupilles minuscules, bouche ronde, point d'exclamation.
      brows([[4, 5], [4, 6], [4, 7], [4, 12], [4, 13], [4, 14]]);
      pupils([6, 13], [9]);
      hline(14, 8, 11); put(15, 8, 'k'); put(15, 11, 'k'); span(15, 9, 10, 'm');
      for (const r of [0, 1, 2, 4]) put(r, 18, 'r');
      break;
  }
  return g.map((row) => row.join(''));
}

const MOOD_LABELS: Record<Mood, string> = { neutral: 'neutre', stern: 'exigeant', mocking: 'moqueur', pleased: 'satisfait', surprised: 'surpris' };

/** Portrait du Rédacteur en chef. Décoratif par défaut; `label` en fait une image nommée. */
export function ChiefPortrait({ mood = 'neutral', size = 96, label, className = '' }: { mood?: Mood; size?: number; label?: boolean; className?: string }) {
  return <PixelArt rows={chiefRows(mood)} palette={CHIEF_PALETTE} size={size} className={`solo-portrait ${className}`} label={label ? `Le Rédacteur en chef, ${MOOD_LABELS[mood]}` : undefined} />;
}

/** Une réplique courte, prononcée par le Rédacteur en chef: jamais un dialogue. */
export function ChiefSays({ mood, line, size = 84 }: { mood: Mood; line: string; size?: number }) {
  return (
    <div className="solo-chief" data-mood={mood}>
      <ChiefPortrait key={mood} mood={mood} size={size} />
      <p className="solo-chief__line" role="status">« {line} »</p>
    </div>
  );
}

// ───────────── Familles de contraintes ─────────────

const FAMILY_ART: Record<Family, { label: string; rows: string[] }> = {
  personnage: { label: 'Personnage', rows: ['...######...', '..#wwwwww#..', '..#w#ww#w#..', '..#wwwwww#..', '...######...', '.##########.', '#oooooooooo#', '#oooooooooo#', '############'] },
  emotion: { label: 'Émotion', rows: ['...######...', '..#yyyyyy#..', '.#yy#yy#yy#.', '.#yyyyyyyy#.', '.#y#yyyy#y#.', '.#yy####yy#.', '..#yyyyyy#..', '...######...'] },
  evenement: { label: 'Événement', rows: ['.......###..', '......###...', '.....###....', '....#####...', '......###...', '.....###....', '....###.....', '...##.......'] },
  objet: { label: 'Objet', rows: ['...##..##...', '..#oo##oo#..', '...##..##...', '.##########.', '.#ooo##ooo#.', '.#ooo##ooo#.', '.#ooo##ooo#.', '.#ooo##ooo#.', '.##########.'] },
  relation: { label: 'Relation', rows: ['..###..###..', '.#ooo##ooo#.', '.#oooooooo#.', '.#oooooooo#.', '..#oooooo#..', '...#oooo#...', '....#oo#....', '.....##.....'] },
  temporalite: { label: 'Temps', rows: ['.##########.', '..#oooooo#..', '...#oooo#...', '....#oo#....', '.....##.....', '....#oo#....', '...#oooo#...', '..#oooooo#..', '.##########.'] },
  mise_en_scene: { label: 'Mise en scène', rows: ['.#oo#oo#oo#.', '.##########.', '.#........#.', '.#..##....#.', '.#..####..#.', '.#..##....#.', '.#........#.', '.##########.'] },
  rebondissement: { label: 'Rebondissement', rows: ['.......#....', '........#...', '.##########.', '........#...', '.......#....', '............', '....#.......', '...#........', '.##########.', '...#........', '....#.......'] },
  revelation: { label: 'Révélation', rows: ['............', '....####....', '..##....##..', '.#..####..#.', '#..##oo##..#', '.#..####..#.', '..##....##..', '....####....'] },
};

export const FAMILY_SPRITES = FAMILY_ART;
const FAMILY_PALETTE: Palette = { '#': 'var(--ink)', o: 'var(--fam-accent, var(--lavender-deep))', w: '#ffffff', y: 'var(--yellow)' };

/** Illustration d'une famille narrative (un simple repère visuel, jamais une règle). */
export function FamilyIcon({ family, size = 48 }: { family: Family; size?: number }) {
  const a = FAMILY_ART[family];
  return <PixelArt rows={a.rows} palette={FAMILY_PALETTE} size={size} className="solo-family" label={a.label} />;
}

// ───────────── Petites scènes dessinées (accueil du Multi asynchrone) ─────────────

export type Scene = 'house' | 'sun' | 'moon';
const SCENE_PALETTE: Palette = { s: '#bfe3ff', n: '#3b2a63', g: '#62d58c', y: '#ffd84d', r: '#e0455b', w: '#ffffff', b: '#8b5a3c', k: '#2b1d4f' };

/** Un petit dessin 16×12: sert d'illustration aux cartes du Multi asynchrone (chaque joueur dessine sa version). */
export function sceneRows(scene: Scene): string[] {
  const g = Array.from({ length: 12 }, () => Array<string>(16).fill(scene === 'moon' ? 'n' : 's'));
  const put = (r: number, c: number, ch: string) => { g[r]![c] = ch; };
  const span = (r: number, c0: number, c1: number, ch: string) => { for (let c = c0; c <= c1; c++) put(r, c, ch); };
  for (let r = 9; r < 12; r++) span(r, 0, 15, 'g');
  if (scene === 'house') {
    put(3, 7, 'r'); put(3, 8, 'r'); span(4, 6, 9, 'r'); span(5, 5, 10, 'r');
    for (let r = 6; r <= 8; r++) span(r, 6, 9, 'w');
    put(7, 7, 'b'); put(8, 7, 'b'); put(7, 8, 'b'); put(8, 8, 'b'); put(6, 9, 'y');
  } else if (scene === 'sun') {
    span(1, 11, 13, 'y'); span(2, 10, 14, 'y'); span(3, 10, 14, 'y'); span(4, 11, 13, 'y');
    span(8, 2, 6, 'g'); span(7, 3, 5, 'g');
    put(6, 8, 'b'); put(7, 8, 'b'); put(8, 8, 'b'); span(4, 7, 9, 'g'); span(5, 6, 10, 'g');
  } else {
    span(2, 11, 12, 'y'); span(3, 10, 11, 'y'); span(4, 10, 11, 'y'); span(5, 11, 12, 'y');
    for (const [r, c] of [[1, 2], [3, 5], [2, 8], [5, 3], [6, 7]] as const) put(r, c, 'w');
    span(8, 6, 10, 'g'); span(7, 7, 9, 'g');
  }
  return g.map((row) => row.join(''));
}

export function SceneArt({ scene, size = 64 }: { scene: Scene; size?: number }) {
  return <PixelArt rows={sceneRows(scene)} palette={SCENE_PALETTE} size={size} className="hm-scene" />;
}

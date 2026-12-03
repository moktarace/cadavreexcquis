/** Taille d'une grille de n cartes 4:3 qui doit tenir dans une zone: on cherche le nombre de colonnes qui donne les plus grandes cartes. */
export interface GridFit {
  cols: number;
  rows: number;
  /** Largeur d'une carte, dans l'unité de `w`. */
  cw: number;
}

/**
 * @param w largeur de la zone, @param h hauteur de la zone (mêmes unités), @param gap espace entre cartes,
 * @param extra hauteur ajoutée sous l'image 4:3 de chaque carte (légende, marges).
 */
export function gridFit(n: number, w: number, h: number, gap: number, extra = 0): GridFit {
  const count = Math.max(1, n);
  let best: GridFit = { cols: count, rows: 1, cw: 0 };
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cw = Math.min((w - (cols - 1) * gap) / cols, ((h - (rows - 1) * gap) / rows - extra) / 0.75);
    // À taille égale, la grille la plus régulière (moins de cases vides) l'emporte.
    const empty = cols * rows - count;
    const bestEmpty = best.cols * best.rows - count;
    if (cw > best.cw + 1e-9 || (Math.abs(cw - best.cw) <= 1e-9 && empty < bestEmpty)) best = { cols, rows, cw };
  }
  return best;
}

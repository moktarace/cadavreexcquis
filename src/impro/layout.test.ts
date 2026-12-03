import { describe, expect, it } from 'vitest';
import { gridFit } from './layout';

/** Hauteur réelle d'une grille calculée: rangées d'images 4:3 plus légende, espacées. */
const heightOf = (f: ReturnType<typeof gridFit>, gap: number, extra: number) => f.rows * (f.cw * 0.75 + extra) + (f.rows - 1) * gap;

describe('grille de l’écran de diffusion', () => {
  it('tient toujours dans la zone, de 1 à 16 cartes', () => {
    for (const [w, h, gap, extra] of [[93, 37, 2.2, 3.6], [51, 34, 1.2, 3.4], [93, 27, 0.8, 0], [55, 37, 0.8, 0]] as const) {
      for (let n = 1; n <= 16; n++) {
        const f = gridFit(n, w, h, gap, extra);
        expect(f.cols * f.rows).toBeGreaterThanOrEqual(n);
        expect(f.cols * f.cw + (f.cols - 1) * gap).toBeLessThanOrEqual(w + 1e-6);
        expect(heightOf(f, gap, extra)).toBeLessThanOrEqual(h + 1e-6);
        expect(f.cw).toBeGreaterThan(0);
      }
    }
  });

  it('agrandit les cartes quand elles sont peu nombreuses', () => {
    const sizes = [1, 2, 4, 8, 16].map((n) => gridFit(n, 93, 37, 2.2, 3.6).cw);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]!).toBeLessThanOrEqual(sizes[i - 1]! + 1e-9);
    expect(sizes[4]!).toBeGreaterThan(8);
  });

  it('choisit des colonnes plus nombreuses que les lignes pour un grand nombre de cartes (zone large)', () => {
    const f = gridFit(16, 93, 37, 2.2, 3.6);
    expect(f.cols).toBeGreaterThan(f.rows);
  });

  it('ne produit jamais de taille négative sur une zone minuscule', () => {
    expect(gridFit(16, 5, 5, 1, 4).cw).toBeLessThanOrEqual(5);
  });
});

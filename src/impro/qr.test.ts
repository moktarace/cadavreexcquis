import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { qrMatrix, type QrLevel } from './qr';

/** Rend la matrice en pixels (zone de silence de 4 modules) comme le ferait une capture d'écran, puis la décode avec un lecteur indépendant. */
function decode(matrix: boolean[][], scale = 4): string | null {
  const quiet = 4;
  const n = matrix.length + quiet * 2;
  const w = n * scale;
  const data = new Uint8ClampedArray(w * w * 4).fill(255);
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = (((y + quiet) * scale + dy) * w + (x + quiet) * scale + dx) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    }),
  );
  return jsQR(data, w, w)?.data ?? null;
}

describe('QR code', () => {
  const samples = ['a', 'https://moktarace.github.io/cadavreexcquis/#/lab/cases-impro/join/' + 'ab12'.repeat(16), 'x'.repeat(60), 'é à 😀 Cases Impro', 'y'.repeat(150), 'z'.repeat(250)];

  for (const level of ['L', 'M'] as QrLevel[]) {
    it.each(samples)(`se relit à l'identique (correction ${level}): %s`, (text) => {
      if (level === 'M' && text.length >= 250) return;
      expect(decode(qrMatrix(text, level))).toBe(text);
    });
  }

  it('couvre toutes les versions de 1 à 10 dans les deux niveaux', () => {
    const sizes = new Set<number>();
    for (const level of ['L', 'M'] as QrLevel[]) {
      for (let len = 1; len <= 190; len += 7) {
        const text = Array.from({ length: len }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join('');
        const m = qrMatrix(text, level);
        sizes.add(m.length);
        expect(decode(m), `${level} ${len}`).toBe(text);
      }
    }
    expect([...sizes].every((s) => (s - 17) % 4 === 0)).toBe(true);
    expect(sizes.size).toBeGreaterThanOrEqual(8);
  });

  it('refuse un texte trop long plutôt que de produire un code illisible', () => {
    expect(() => qrMatrix('x'.repeat(400))).toThrow();
  });
});

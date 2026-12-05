/** Tirage dans [0, 1): injectable pour que les tests contrôlent chaque résultat. */
export type Rng = () => number;

/** Générateur du navigateur (cryptographique): uniforme, donc strictement 50 % / 50 % pour la pièce. */
export const systemRng: Rng = () => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! / 2 ** 32;
};

export const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rng() * list.length))]!;

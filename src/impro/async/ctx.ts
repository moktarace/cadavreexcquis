import type { SignedImages } from '../images';
import type { ImproView } from '../types';

/** Ce que reçoivent les écrans d'une partie pour un joueur. */
export interface Ctx {
  view: ImproView;
  offset: number;
  images: SignedImages;
  apply: (v: ImproView) => void;
}

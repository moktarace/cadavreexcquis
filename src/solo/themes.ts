import bank from '../../supabase/themes.json';
import { pick, type Rng } from './random';

/** Banque de thèmes versionnée dans le dépôt, embarquée dans l'application: le tirage est local, sans serveur. */
export const SOLO_THEMES: readonly string[] = (bank.themes as ReadonlyArray<{ text: string }>).map((t) => t.text);

export const pickTheme = (rng: Rng, themes: readonly string[] = SOLO_THEMES): string => (themes.length ? pick(rng, themes) : 'Thème libre');

/**
 * Multi asynchrone: offre publique masquée (accueil, options, parties dans les listes). Le moteur, les écrans, les tests et les parties
 * déjà engagées (lien direct) restent intacts. Pour réafficher le mode: `true` ici, ou `VITE_ASYNC_ENABLED=true` à la construction.
 */
export const ASYNC_ENABLED = import.meta.env.VITE_ASYNC_ENABLED === 'true';

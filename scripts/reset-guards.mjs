// Règles pures de scripts/reset-db.mjs (identité de la cible, cohérence avec l'API Storage), testées à part.

/** Référence du projet Supabase (20 caractères) ou identité « local:hôte:port/base » d'une base de test. */
export function identityOf(u) {
  const url = typeof u === 'string' ? new URL(u) : u;
  const byHost = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname)?.[1];
  const byUser = /^postgres\.([a-z0-9]{20})$/.exec(decodeURIComponent(url.username))?.[1];
  return byHost ?? byUser ?? `local:${url.hostname}:${url.port || '5432'}${url.pathname}`;
}

export const isSupabaseIdentity = (identity) => !identity.startsWith('local:');

/** L'API Storage doit être exactement celle du même projet que la base: <ref>.supabase.co (pas de domaine personnalisé). */
export function storageMatchesProject(identity, apiHostname) {
  return !isSupabaseIdentity(identity) || apiHostname === `${identity}.supabase.co`;
}

/** Chaîne de connexion sans mot de passe, pour l'affichage. */
export function maskUrl(u) {
  const url = typeof u === 'string' ? new URL(u) : u;
  return `${url.protocol}//${decodeURIComponent(url.username)}:***@${url.hostname}:${url.port || '5432'}${url.pathname}`;
}

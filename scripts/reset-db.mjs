// Remise à zéro de Cases Impro: inventaire, puis suppression de TOUTES les données et reconstruction d'une base neuve
// (migrations + graine de thèmes). Procédure complète: docs/reset-and-rebuild.md.
//
//   Inventaire (lecture seule, c'est le mode par défaut):
//     RESET_DB_URL=postgres://... node scripts/reset-db.mjs inventory
//   Remise à zéro (DESTRUCTIF):
//     RESET_DB_URL=... RESET_SUPABASE_URL=https://<ref>.supabase.co RESET_SERVICE_KEY=... \
//       node scripts/reset-db.mjs execute --confirm <identité affichée par l'inventaire> --backup-file <sauvegarde.dump>
//
// Garde-fous (aucun ne se contourne en silence):
//   * rien n'est détruit sans `execute` ET `--confirm` égal à l'identité détectée de la base (référence du projet Supabase,
//     ou « local:hôte:port/base » pour une base de test), ET égal à RESET_EXPECT si elle est définie;
//   * pour un projet Supabase, une sauvegarde récente (--backup-file, créée par pg_dump) est obligatoire;
//   * l'URL de l'API Storage doit désigner le même projet que la base;
//   * la base est lue pour un inventaire affiché AVANT toute suppression; aucun secret n'est jamais affiché ni écrit.
// Ce script ne lit jamais .env.local: tout vient de l'environnement du shell.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { identityOf, isSupabaseIdentity, maskUrl, storageMatchesProject } from './reset-guards.mjs';

const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'inventory';
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const ROOT = new URL('..', import.meta.url).pathname;
const MIGRATIONS_DIR = process.env.RESET_MIGRATIONS_DIR ?? join(ROOT, 'supabase/migrations');
const SEED_FILE = process.env.RESET_SEED_FILE ?? join(ROOT, 'supabase/seed.sql');

const out = (s = '') => console.log(s);
const die = (msg, code = 2) => { console.error(`\nREFUS: ${msg}`); process.exit(code); };

// ───────────── Identité de la cible ─────────────
const dbUrl = process.env.RESET_DB_URL;
if (!dbUrl) die('RESET_DB_URL manquant (chaîne de connexion Postgres de la base à inspecter ou à remettre à zéro).');
let parsed;
try { parsed = new URL(dbUrl); } catch { die('RESET_DB_URL illisible.'); }

const identity = identityOf(parsed);
const isSupabase = isSupabaseIdentity(identity);
const masked = maskUrl(parsed);

const client = new pg.Client({ connectionString: dbUrl, ssl: isSupabase ? { rejectUnauthorized: false } : undefined, connectionTimeoutMillis: 15_000 });
try {
  await client.connect();
} catch (e) {
  const hint = /ENOTFOUND|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/.test(String(e.code ?? e.message))
    ? ' Un hôte db.<ref>.supabase.co est souvent en IPv6 seulement: utiliser l\'URI « Session pooler » (Connect > Session pooler, port 5432).'
    : /Tenant or user not found/i.test(e.message)
      ? ' Mauvais serveur de pooler: copier l\'URI exacte affichée dans Connect > Session pooler.'
      : /password authentication failed/i.test(e.message) ? ' Mot de passe de la base refusé.' : '';
  die(`connexion impossible (${e.code ?? e.message}).${hint}`, 1);
}
const q = async (sql, params) => (await client.query(sql, params)).rows;
const scalar = async (sql, params) => Object.values((await q(sql, params))[0] ?? {})[0];
const exists = async (rel) => (await scalar('select to_regclass($1) is not null', [rel])) === true;

// ───────────── Inventaire ─────────────
async function inventory() {
  const info = {};
  info.version = (await scalar('select version()')).split(' on ')[0];
  info.database = await scalar('select current_database()');
  info.users = (await exists('auth.users')) ? Number(await scalar('select count(*) from auth.users')) : null;
  const hasAnon = (await exists('auth.users')) && (await scalar("select exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'is_anonymous')"));
  info.anonymous = hasAnon ? Number(await scalar('select count(*) from auth.users where coalesce(is_anonymous, false)')) : null;
  const tables = await q("select tablename from pg_tables where schemaname = 'public' order by 1");
  info.tables = [];
  for (const t of tables) info.tables.push({ name: t.tablename, rows: Number(await scalar(`select count(*) from public."${t.tablename}"`)) });
  info.functions = Number(await scalar("select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'"));
  info.buckets = (await exists('storage.buckets'))
    ? await q("select b.id, b.public, (select count(*) from storage.objects o where o.bucket_id = b.id)::int as objects from storage.buckets b order by b.id")
    : [];
  info.cron = (await exists('cron.job')) ? (await q('select jobname from cron.job order by 1')).map((r) => r.jobname) : [];
  return info;
}

function print(info) {
  out(`Base: ${masked}`);
  out(`Moteur: ${info.version} · base « ${info.database} »`);
  out(`IDENTITÉ À CONFIRMER: ${identity}${isSupabase ? '  (projet Supabase)' : '  (base locale / de test)'}`);
  out(`Comptes (auth.users): ${info.users ?? 'schéma auth absent'}${info.anonymous !== null ? ` dont ${info.anonymous} anonymes` : ''}`);
  out(`Schéma public: ${info.tables.length} tables, ${info.functions} fonctions`);
  for (const t of info.tables.filter((t) => t.rows > 0)) out(`  - ${t.name}: ${t.rows} lignes`);
  out(`Buckets Storage: ${info.buckets.length ? info.buckets.map((b) => `${b.id}${b.public ? ' (PUBLIC)' : ''} ${b.objects} fichiers`).join(', ') : 'aucun'}`);
  out(`Tâches planifiées: ${info.cron.length ? info.cron.join(', ') : 'aucune'}`);
}

const before = await inventory();
print(before);
if (command === 'inventory') {
  out('\nInventaire seulement: rien n\'a été modifié.');
  await client.end();
  process.exit(0);
}
if (command !== 'execute') die(`commande inconnue « ${command} » (inventory | execute).`);

// ───────────── Garde-fous de la remise à zéro ─────────────
const confirm = option('confirm');
if (!confirm) die(`ajouter --confirm ${identity} pour confirmer que c'est bien la base à effacer.`);
if (confirm !== identity) die(`--confirm « ${confirm} » ne correspond pas à l'identité détectée « ${identity} ». Rien n'a été modifié.`);
if (process.env.RESET_EXPECT && process.env.RESET_EXPECT !== identity) die(`RESET_EXPECT (${process.env.RESET_EXPECT}) ne correspond pas à l'identité détectée (${identity}). Rien n'a été modifié.`);

const backup = option('backup-file');
if (isSupabase) {
  if (!backup) die('une sauvegarde est obligatoire pour un projet Supabase: pg_dump -Fc … -f <fichier>, puis --backup-file <fichier>.');
  if (!existsSync(backup) || statSync(backup).size < 1024) die(`sauvegarde introuvable ou vide: ${backup}`);
  if (Date.now() - statSync(backup).mtimeMs > 24 * 3600_000) die(`la sauvegarde ${backup} date de plus de 24 h: en refaire une.`);
  out(`\nSauvegarde: ${backup} (${Math.round(statSync(backup).size / 1024)} Ko, ${new Date(statSync(backup).mtimeMs).toLocaleString('fr-FR')})`);
} else if (!backup && !flag('no-backup')) {
  die('base locale: indiquer --backup-file <fichier> ou --no-backup (base de test jetable).');
}

// ───────────── Storage: via l'API (la suppression SQL des fichiers laisserait des fichiers orphelins) ─────────────
const skipStorage = flag('skip-storage');
if (skipStorage && isSupabase) die('--skip-storage n\'est permis que pour une base locale / de test.');
if (!skipStorage) {
  const apiUrl = process.env.RESET_SUPABASE_URL;
  const key = process.env.RESET_SERVICE_KEY;
  if (!apiUrl || !key) die('RESET_SUPABASE_URL et RESET_SERVICE_KEY sont nécessaires pour vider le Storage par son API (ou --skip-storage sur une base de test).');
  let api;
  try { api = new URL(apiUrl); } catch { die('RESET_SUPABASE_URL illisible.'); }
  if (!storageMatchesProject(identity, api.hostname)) die(`RESET_SUPABASE_URL (${api.hostname}) ne désigne pas le projet ${identity}. Rien n'a été modifié.`);
  const { createClient } = await import('@supabase/supabase-js');
  const admin = createClient(apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: buckets, error } = await admin.storage.listBuckets();
  if (error) die(`API Storage inaccessible avec cette clé: ${error.message}`, 1);
  for (const b of buckets ?? []) {
    const e1 = (await admin.storage.emptyBucket(b.id)).error;
    if (e1) die(`impossible de vider le bucket ${b.id}: ${e1.message}`, 1);
    const e2 = (await admin.storage.deleteBucket(b.id)).error;
    if (e2) die(`impossible de supprimer le bucket ${b.id}: ${e2.message}`, 1);
    out(`Storage: bucket ${b.id} vidé et supprimé.`);
  }
}
const leftover = (await exists('storage.objects')) ? Number(await scalar('select count(*) from storage.objects')) : 0;
if (leftover > 0) die(`${leftover} fichiers restent dans storage.objects: le Storage n'est pas vide, la base n'a pas été touchée.`, 1);

// ───────────── Base: suppression puis reconstruction ─────────────
out('\nSuppression des données et du schéma public…');
await client.query('begin');
try {
  if (await exists('cron.job')) {
    await client.query("select cron.unschedule(jobname) from cron.job where jobname like 'cl-%' or jobname like 'impro-%'");
  }
  await client.query('drop schema if exists public cascade');
  await client.query('create schema public');
  await client.query(`
    grant usage on schema public to anon, authenticated, service_role;
    grant all on schema public to postgres, service_role;
    alter default privileges in schema public grant all on tables to postgres, anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to postgres, anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to postgres, anon, authenticated, service_role;`);
  // Rôle propriétaire des objets créés par la console Supabase (absent d'une base de test).
  await client.query(`do $$ begin
    if exists (select 1 from pg_roles where rolname = 'supabase_admin') then
      execute 'alter default privileges for role supabase_admin in schema public grant all on tables to postgres, anon, authenticated, service_role';
      execute 'alter default privileges for role supabase_admin in schema public grant all on functions to postgres, anon, authenticated, service_role';
      execute 'alter default privileges for role supabase_admin in schema public grant all on sequences to postgres, anon, authenticated, service_role';
    end if; exception when insufficient_privilege then null; end $$`);
  // Les comptes: suppression en cascade des identités, sessions et jetons de rafraîchissement.
  if (await exists('auth.users')) await client.query('delete from auth.users');
  await client.query('commit');
} catch (e) {
  await client.query('rollback').catch(() => undefined);
  die(`suppression annulée (rien n'a changé): ${e.message}`, 1);
}

out('Reconstruction (migrations)…');
const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
await client.query('create table public._app_migrations (name text primary key, applied_at timestamptz default now())');
for (const f of files) {
  try {
    await client.query('begin');
    await client.query(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
    await client.query('insert into public._app_migrations (name) values ($1)', [f]);
    await client.query('commit');
    out(`  ✓ ${f}`);
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    out(`  ✗ ${f}: ${e.message}`);
    die('reconstruction interrompue. La base est vide ou partielle: corriger la cause puis relancer la même commande (elle est rejouable).', 1);
  }
}
if (!flag('no-seed') && existsSync(SEED_FILE)) {
  await client.query(readFileSync(SEED_FILE, 'utf8'));
  out(`  ✓ graine des thèmes (${await scalar('select count(*) from public.themes')} thèmes)`);
}

const after = await inventory();
out('\nÉtat final:');
print(after);
out(`
Terminé. Suite (voir docs/reset-and-rebuild.md):
  1. déployer les Edge Functions purge et dispatch, définir leurs secrets;
  2. planifier les tâches: select public.schedule_jobs('https://<ref>.supabase.co/functions/v1', '<DISPATCH_SECRET>');
  3. ouvrir l'application, copier l'identifiant du compte (Réglages), puis: select public.grant_admin('<uuid>');
  4. une fois la base vérifiée: select public.enable_expiry_purge(true);`);
await client.end();

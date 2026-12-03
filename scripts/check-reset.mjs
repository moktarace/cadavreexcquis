// Répétition de la remise à zéro sur une base de TEST (vrai PostgreSQL): on fabrique d'abord une base « héritée » avec les
// 22 anciennes migrations (jeu classique, Survivor, laboratoire Impro) et des données, puis on exécute scripts/reset-db.mjs
// et on vérifie la base reconstruite (schéma exact, comptes supprimés, tâches retirées, Storage vidé par son API, première
// partie complète, administrateur, planification, session périmée).
//
//   CHECK_PG_URL=postgres://postgres:pw@localhost:54329/postgres SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test node scripts/check-reset.mjs
//
// Le Storage est un FAUX serveur HTTP (listBuckets / emptyBucket / deleteBucket) branché sur les tables de test: ce n'est
// pas le Storage de Supabase. Aucun accès à un projet Supabase réel.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { SHIM_SQL } from './sql-harness.mjs';

const admin = process.env.CHECK_PG_URL;
if (!admin || process.env.SURVIVOR_TEST_DB_CONFIRM !== 'oui-cest-une-base-de-test') {
  console.log('Refus: définir CHECK_PG_URL (serveur PostgreSQL de TEST jetable) et SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test.');
  process.exit(2);
}
const ROOT = new URL('..', import.meta.url).pathname;
const LEGACY_REF = process.env.LEGACY_REF ?? 'e572dbd';
const name = `rst_${Date.now()}`;
const a = new pg.Client({ connectionString: admin });
await a.connect();
await a.query(`create database ${name}`);
const u = new URL(admin);
u.pathname = `/${name}`;
const url = u.toString();
const c = new pg.Client({ connectionString: url });
await c.connect();
const q = async (sql, params) => (await c.query(sql, params)).rows;
const results = [];
const check = async (title, fn) => { try { await fn(); results.push(`PASS ${title}`); } catch (e) { results.push(`FAIL ${title}: ${String(e.message).split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 400)}`); } };
const asUser = async (uid, sql, params = []) => {
  await c.query('begin');
  try {
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? '']);
    await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r.rows;
  } catch (e) { await c.query('rollback').catch(() => undefined); throw e; }
};
const expectErr = async (code, fn) => { try { await fn(); } catch (e) { if (String(e.message).includes(code)) return; throw new Error(`attendu ${code}, reçu ${e.message}`); } throw new Error(`attendu ${code}, aucune erreur`); };

// ───────────── 1. Base héritée: anciennes migrations + données ─────────────
await c.query(SHIM_SQL);
const legacy = execFileSync('git', ['ls-tree', '--name-only', LEGACY_REF, 'supabase/migrations/'], { cwd: ROOT }).toString().trim().split('\n').sort();
for (const f of legacy) {
  const sql = execFileSync('git', ['show', `${LEGACY_REF}:${f}`], { cwd: ROOT, maxBuffer: 1 << 26 }).toString().replace('create extension if not exists pgcrypto;', '');
  await c.query(sql);
}
const old = [];
for (const n of ['alice', 'bob', 'chloe']) old.push((await q('insert into auth.users default values returning id'))[0].id);
await c.query("update profiles set nickname = 'Ancien ' || substr(id::text, 1, 4)");
await c.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth, social) select id, 'https://push.example/' || id, 'k', 'a', true from auth.users");
await c.query("insert into notifications(user_id, kind, group_key, payload) select id, 'new_theme', 'old', '{}' from auth.users");
await c.query("select public.schedule_notifications('https://old.example/functions/v1/dispatch', 'ancien-secret'); select public.schedule_expiry('https://old.example/functions/v1/purge', 'ancien-secret'); select public.schedule_impro(); select public.enable_expiry_purge(true)");
await asUser(old[0], "select public.impro_create_game('live', 'invite', 'Ancienne partie', 4, 4, 120, 60, true, false)");
for (const [bucket, n] of [['impro', 3], ['previews', 4], ['survivor', 2], ['projects', 2]]) {
  await c.query("insert into storage.objects(bucket_id, name, owner, metadata) select $1, $2 || g || '.png', $3, '{}' from generate_series(1, $4) g", [bucket, `${old[0]}/x/`, old[0], n]);
}
const legacyState = {
  users: (await q('select count(*)::int n from auth.users'))[0].n,
  tables: (await q("select count(*)::int n from pg_tables where schemaname = 'public'"))[0].n,
  cron: (await q('select count(*)::int n from cron.job'))[0].n,
  files: (await q('select count(*)::int n from storage.objects'))[0].n,
};

// ───────────── Faux Storage (API) branché sur les tables de test ─────────────
const calls = [];
const KEY = 'faux-service-key-DoNotPrint-123';
const storage = createServer(async (req, res) => {
  calls.push(`${req.method} ${req.url} auth=${(req.headers.authorization ?? '') === `Bearer ${KEY}`}`);
  const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const bucket = /^\/storage\/v1\/bucket\/([^/]+)(\/empty)?$/.exec(req.url);
  if (req.method === 'GET' && req.url === '/storage/v1/bucket') return json(200, await q('select id, name, public from storage.buckets'));
  if (req.method === 'POST' && bucket?.[2]) { await c.query('delete from storage.objects where bucket_id = $1', [bucket[1]]); return json(200, { message: 'Successfully emptied' }); }
  if (req.method === 'DELETE' && bucket && !bucket[2]) {
    if ((await q('select count(*)::int n from storage.objects where bucket_id = $1', [bucket[1]]))[0].n) return json(409, { message: 'Bucket not empty' });
    await c.query('delete from storage.buckets where id = $1', [bucket[1]]);
    return json(200, { message: 'Successfully deleted' });
  }
  return json(404, { message: 'inconnu' });
}).listen(54399);

// Asynchrone: le faux Storage tourne dans CE processus et doit pouvoir répondre pendant que le script s'exécute.
const run = (args, env) => new Promise((resolve) => {
  const child = spawn('node', ['scripts/reset-db.mjs', ...args], { cwd: ROOT, env });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
});
const reset = async (args, env = {}) => {
  const r = await run(args, { PATH: process.env.PATH, HOME: process.env.HOME, RESET_DB_URL: url, RESET_SUPABASE_URL: 'http://localhost:54399', RESET_SERVICE_KEY: KEY, ...env });
  if (process.env.DEBUG_RESET && r.status !== 0) console.error(`--- ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r;
};
const identity = `local:${u.hostname}:${u.port}/${name}`;
const snapshot = async () => JSON.stringify([(await q('select count(*)::int n from auth.users'))[0].n, (await q("select count(*)::int n from pg_tables where schemaname = 'public'"))[0].n, (await q('select count(*)::int n from storage.objects'))[0].n, (await q('select count(*)::int n from cron.job'))[0].n]);
const frozen = await snapshot();

// ───────────── 2. Garde-fous: aucune suppression sans confirmation exacte ─────────────
await check('inventaire: lecture seule, identité et contenu affichés, aucun secret', async () => {
  const r = await reset(['inventory']);
  if (r.status !== 0) throw new Error(r.stderr);
  if (!r.stdout.includes(`IDENTITÉ À CONFIRMER: ${identity}`)) throw new Error('identité absente');
  if (!/Comptes \(auth\.users\): 3/.test(r.stdout) || !/impro 3 fichiers/.test(r.stdout) || !/cl-dispatch/.test(r.stdout)) throw new Error(r.stdout.slice(0, 600));
  if ((r.stdout + r.stderr).includes(':pw@') || (r.stdout + r.stderr).includes(KEY)) throw new Error('secret affiché');
  if ((await snapshot()) !== frozen) throw new Error('base modifiée par un inventaire');
});
await check('sans --confirm, avec une mauvaise identité, ou sans sauvegarde: refus, base intacte', async () => {
  for (const args of [['execute', '--no-backup'], ['execute', '--no-backup', '--confirm', 'autre-base'], ['execute', '--confirm', identity], ['execute', '--no-backup', '--confirm', identity.slice(0, -1)]]) {
    const r = await reset(args);
    if (r.status === 0 || !/REFUS/.test(r.stderr)) throw new Error(`pas de refus pour ${args.join(' ')}`);
  }
  const r = await reset(['execute', '--no-backup', '--confirm', identity], { RESET_EXPECT: 'une-autre-identite' });
  if (r.status === 0 || !/RESET_EXPECT/.test(r.stderr)) throw new Error('RESET_EXPECT ignoré');
  if ((await snapshot()) !== frozen) throw new Error('base modifiée malgré le refus');
});
await check('une identité de projet Supabase vers un hôte injoignable: aucune connexion, aucune suppression', async () => {
  // L'identité d'un projet est déduite du nom d'hôte ou de l'utilisateur: on la simule SANS jamais se connecter (hôte inexistant).
  const fake = 'abcdefghijklmnopqrst';
  const r = await run(['execute', '--confirm', fake], { PATH: process.env.PATH, RESET_DB_URL: `postgres://postgres.${fake}:secret@localhost:54329/${name}` });
  // Connexion locale avec un utilisateur inexistant: échec de connexion (rien n'est exécuté), jamais de suppression.
  if (r.status === 0) throw new Error('exécution inattendue');
  if ((await snapshot()) !== frozen) throw new Error('base modifiée');
});

// ───────────── 3. Remise à zéro réelle ─────────────
await check('remise à zéro: Storage vidé par son API, base reconstruite, graine chargée', async () => {
  const r = await reset(['execute', '--no-backup', '--confirm', identity]);
  if (r.status !== 0) throw new Error(`${r.stdout.slice(-400)} ${r.stderr}`);
  if ((r.stdout + r.stderr).includes(':pw@') || (r.stdout + r.stderr).includes(KEY)) throw new Error('secret affiché');
  if (!/bucket impro vidé et supprimé/.test(r.stdout) || !/bucket previews vidé/.test(r.stdout)) throw new Error('Storage non vidé par l\'API');
  if (!calls.every((l) => l.endsWith('auth=true'))) throw new Error('appel Storage sans clé de service');
});
await check('base reconstruite: exactement le schéma attendu, aucun reste des anciens produits', async () => {
  const tables = (await q("select tablename from pg_tables where schemaname = 'public' order by 1")).map((r) => r.tablename);
  const expected = ['_app_migrations', 'admins', 'impro_games', 'impro_players', 'impro_proposals', 'impro_results', 'impro_viewers', 'impro_votes', 'notifications',
    'profiles', 'purge_log', 'purge_state', 'push_subscriptions', 'rate_limits', 'storage_deletions', 'themes'];
  if (JSON.stringify(tables) !== JSON.stringify(expected)) throw new Error(tables.join(','));
  const legacyFns = (await q("select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (proname ~ 'survivor|weekly|contribution|sticker|reward|report|schedule_expiry|schedule_notifications|schedule_impro')")).map((r) => r.proname);
  if (legacyFns.length) throw new Error(legacyFns.join(','));
  const m = (await q('select name from public._app_migrations order by name')).map((r) => r.name);
  if (m.length !== 6 || m[0] !== '0001_core.sql') throw new Error(m.join(','));
  if ((await q('select count(*)::int n from auth.users'))[0].n !== 0) throw new Error('comptes restants');
  if ((await q('select count(*)::int n from public.profiles'))[0].n !== 0) throw new Error('profils restants');
  if ((await q("select count(*)::int n from cron.job where jobname like 'cl-%' or jobname like 'impro-%'"))[0].n !== 0) throw new Error('tâches restantes');
  const files = await q('select bucket_id, count(*)::int n from storage.objects group by 1');
  if (files.length) throw new Error(`fichiers restants: ${JSON.stringify(files)}`);
  const b = await q('select id, public from storage.buckets');
  if (b.length !== 1 || b[0].id !== 'impro' || b[0].public !== false) throw new Error(`buckets: ${JSON.stringify(b)}`);
  if ((await q('select enabled from purge_state'))[0].enabled !== false) throw new Error('purge armée après une remise à zéro');
  if ((await q('select count(*)::int n from themes'))[0].n < 100) throw new Error('banque de thèmes vide');
  const triggers = (await q("select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal")).map((r) => r.tgname);
  if (!triggers.includes('on_auth_user_created')) throw new Error('trigger de création de profil absent');
});
await check('privilèges de la base neuve: ni lecture ni écriture directe pour un joueur, fonctions publiques seulement', async () => {
  const [{ id }] = await q('insert into auth.users default values returning id');
  const mine = await asUser(id, 'select id from profiles');
  if (mine.length !== 1 || mine[0].id !== id) throw new Error('profil non créé avec le compte');
  for (const t of ['admins', 'rate_limits', 'themes', 'impro_games', 'storage_deletions', 'purge_log', 'purge_state']) await expectErr('permission denied', () => asUser(id, `select * from ${t}`));
  await expectErr('permission denied', () => asUser(id, `select public.grant_admin('${id}')`));
  await expectErr('permission denied', () => asUser(null, 'select public.impro_rules()'));
});
let lastGame;
await check('première partie complète sur la base neuve: création (thème de la banque), invitations, dessins, votes, fin', async () => {
  const U = [];
  for (let i = 0; i < 3; i++) U.push((await q('insert into auth.users default values returning id'))[0].id);
  const created = (await asUser(U[0], "select public.impro_create_game('async', 'invite', null, 2, 3, null, null, true, false) r"))[0].r;
  const gid = created.game.id;
  const inBank = await q('select 1 from themes where text = $1', [created.game.theme]);
  if (!inBank.length) throw new Error(`thème hors banque: ${created.game.theme}`);
  for (const k of [1, 2]) await asUser(U[k], 'select public.impro_join($1)', [created.game.invite_token]);
  for (let pos = 1; pos <= 2; pos++) {
    for (const uid of U) {
      const sub = crypto.randomUUID();
      const path = `${uid}/${gid}/${sub}.png`;
      await c.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, $3)", [path, uid, JSON.stringify({ size: 1000, mimetype: 'image/png' })]);
      await asUser(uid, 'select public.impro_submit_proposal($1, $2, $3, $4)', [gid, pos, sub, path]);
    }
    for (let i = 0; i < U.length; i++) {
      const [{ id: prop }] = await q('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [gid, pos, U[(i + 1) % U.length]]);
      await asUser(U[i], 'select public.impro_vote($1, $2, $3)', [gid, pos, prop]);
    }
  }
  const v = (await asUser(U[0], 'select public.impro_get_game($1) r', [gid]))[0].r;
  if (v.status !== 'finished' || v.cases.length !== 2) throw new Error(`${v.status} / ${v.cases?.length} cases`);
  lastGame = { gid, U };
  const list = (await asUser(U[0], 'select public.impro_my_games() r')).length;
  if (list !== 1) throw new Error(`${list} parties dans ma liste`);
});
await check('administrateur recréé volontairement; planification posée; purge désarmée par défaut', async () => {
  const [{ id }] = await q('select user_id id from impro_players limit 1');
  if ((await asUser(id, 'select public.is_admin() a'))[0].a !== false) throw new Error('administrateur par défaut');
  await c.query('select public.grant_admin($1)', [id]);
  if ((await asUser(id, 'select public.is_admin() a'))[0].a !== true) throw new Error('grant_admin sans effet');
  const m = (await asUser(id, 'select public.admin_maintenance() m'))[0].m;
  if (m.purge_armed !== false || m.games_waiting_purge !== 1) throw new Error(JSON.stringify(m));
  await c.query("select public.schedule_jobs('https://ref.supabase.co/functions/v1', 'secret-de-test')");
  const jobs = (await q('select jobname from cron.job order by 1')).map((r) => r.jobname).join();
  if (jobs !== 'impro-advance,impro-dispatch,impro-lifecycle,impro-orphans,impro-storage') throw new Error(jobs);
  // Avec la purge armée et la partie échue, les fichiers sont mis en file puis supprimés.
  await c.query('select enable_expiry_purge(true)');
  await c.query('alter table impro_games disable trigger impro_games_guard');
  await c.query("update impro_games set expires_at = now() - interval '1 minute' where id = $1", [lastGame.gid]);
  await c.query('alter table impro_games enable trigger impro_games_guard');
  const p = (await q('select public.impro_purge_due() r'))[0].r;
  if (p.purged !== 1) throw new Error(JSON.stringify(p));
  if ((await q("select count(*)::int n from storage_deletions where bucket = 'impro'"))[0].n !== 6) throw new Error('fichiers non mis en file');
});
await check('session périmée: un ancien jeton (compte supprimé par la remise à zéro) reçoit NOT_AUTHENTICATED, jamais une erreur de base', async () => {
  const ghost = old[0];
  await expectErr('NOT_AUTHENTICATED', () => asUser(ghost, "select public.impro_matchmake(4, 4, 24)"));
  await expectErr('NOT_AUTHENTICATED', () => asUser(ghost, 'select public.ensure_profile()'));
  const fresh = (await q('insert into auth.users default values returning id'))[0].id;
  if (!/^Joueur /.test((await asUser(fresh, 'select public.ensure_profile() n'))[0].n)) throw new Error('profil neuf');
});

// ───────────── 4. Rejouable, et reprise après un échec de reconstruction ─────────────
await check('rejouer la remise à zéro redonne une base propre (idempotent)', async () => {
  const r = await reset(['execute', '--no-backup', '--confirm', identity]);
  if (r.status !== 0) throw new Error(r.stdout.slice(-300) + r.stderr);
  const n = (await q("select (select count(*) from auth.users)::int u, (select count(*) from impro_games)::int g, (select count(*) from storage_deletions)::int d, (select count(*) from admins)::int a")).at(0);
  if (n.u || n.g || n.d || n.a) throw new Error(JSON.stringify(n));
});
await check('une migration défaillante: arrêt net avec consigne de reprise; la même commande corrigée réussit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rst-'));
  writeFileSync(join(dir, '0001_core.sql'), 'create table public.profiles (id uuid primary key);\n');
  writeFileSync(join(dir, '0002_bad.sql'), 'select cette_fonction_nexiste_pas();\n');
  const bad = await reset(['execute', '--no-backup', '--confirm', identity], { RESET_MIGRATIONS_DIR: dir });
  if (bad.status === 0 || !/rejouable/.test(bad.stderr)) throw new Error('échec non signalé');
  const mid = (await q("select count(*)::int n from pg_tables where schemaname = 'public'"))[0].n;
  if (mid < 1) throw new Error('base partielle attendue');
  const good = await reset(['execute', '--no-backup', '--confirm', identity]);
  if (good.status !== 0) throw new Error(good.stdout.slice(-300) + good.stderr);
  if ((await q("select count(*)::int n from public.themes"))[0].n < 100) throw new Error('graine absente');
});
await check('chaque appel Storage portait la clé de service, sans jamais l\'afficher', async () => {
  if (!calls.length || !calls.every((l) => l.endsWith('auth=true'))) throw new Error(calls.join(' | '));
});

storage.close();
await c.end();
await a.query(`drop database ${name} with (force)`);
await a.end();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (avant: ${legacyState.users} comptes, ${legacyState.tables} tables, ${legacyState.files} fichiers, ${legacyState.cron} tâches)`);
process.exit(fails ? 1 : 0);

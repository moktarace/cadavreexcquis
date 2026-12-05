// Migration 0007 (jeu asynchrone immédiat) appliquée sur une base DÉJÀ en service: les migrations 0001 à 0006 sont d'abord appliquées, des parties
// réelles (salon ouvert à l'ancienne, partie privée, partie en dessin, partie live) sont créées, puis 0007 est appliquée par-dessus.
// Rien ne doit être perdu ni changé; les anciennes parties continuent; la nouvelle recherche ne les touche pas. PGlite seulement (aucun Supabase).
//   node scripts/check-migration-0007.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { GRANTS_SQL, SHIM_SQL } from './sql-harness.mjs';

const dir = new URL('../supabase/migrations', import.meta.url).pathname;
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const apply = (db, f) => db.exec(readFileSync(`${dir}/${f}`, 'utf8').replace('create extension if not exists pgcrypto;', ''));
const results = [];
const check = async (name, fn) => { try { await fn(); results.push(`PASS ${name}`); } catch (e) { results.push(`FAIL ${name}: ${e.message}`); } };

const db = new PGlite();
await db.exec(SHIM_SQL);
const before = files.filter((f) => f < '0007');
const after = files.filter((f) => f.startsWith('0007'));
for (const f of before) await apply(db, f);
await db.exec(GRANTS_SQL);

const users = {};
for (const n of ['alice', 'bob', 'chloe', 'dan', 'eve']) users[n] = (await db.query('insert into auth.users default values returning id')).rows[0].id;
const as = async (u, sql, params) => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${users[u]}', false); set role authenticated`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
};
const rpc = async (u, fn, args = []) => { await db.exec('delete from rate_limits'); return (await as(u, `select public.${fn}(${args.map((_, i) => `$${i + 1}`)}) r`, args))[0].r; };
const submit = async (u, gid, pos) => {
  const sub = crypto.randomUUID();
  const path = `${users[u]}/${gid}/${sub}.png`;
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, users[u]]);
  return rpc(u, 'impro_submit_proposal', [gid, pos, sub, path]);
};

// État « en production » avant 0007.
const oldOpen = (await rpc('alice', 'impro_matchmake', [4, 4, 24])).game; // salon ouvert à l'ancienne (lobby)
await rpc('bob', 'impro_matchmake', [4, 4, 24]);
const priv = (await rpc('chloe', 'impro_create_game', ['async', 'invite', 'Privée', 4, 3, null, null, true, false])).game;
for (const n of ['dan', 'eve']) await rpc(n, 'impro_join', [priv.invite_token]);
await submit('chloe', priv.id, 1);
const live = (await rpc('dan', 'impro_create_game', ['live', 'invite', 'En direct', 4, null, null, null, false, false])).game;
const snapshot = async () => (await db.query('select id, mode, status, visibility, position, total_cases, theme, host_id, min_players, max_players, draw_seconds, vote_seconds, deadline_at, rev from impro_games order by id')).rows;
const counts = async () => (await db.query('select (select count(*)::int from impro_games) g, (select count(*)::int from impro_players) p, (select count(*)::int from impro_proposals) x, (select count(*)::int from storage.objects) o')).rows[0];
const was = await snapshot();
const wasCounts = await counts();

for (const f of after) await apply(db, f);
await db.exec('reset role');

await check('aucune donnée perdue ni modifiée (parties, joueurs, dessins, fichiers); nouvelle colonne à faux partout', async () => {
  const now = await snapshot();
  if (JSON.stringify(now) !== JSON.stringify(was)) throw new Error('lignes de impro_games modifiées');
  if (JSON.stringify(await counts()) !== JSON.stringify(wasCounts)) throw new Error('effectifs modifiés');
  const flags = (await db.query('select distinct recruiting from impro_games')).rows;
  if (flags.length !== 1 || flags[0].recruiting !== false) throw new Error(JSON.stringify(flags));
});
await check('les parties existantes continuent: le salon à l\'ancienne se lance, la partie privée progresse jusqu\'au vote, le live se rejoint', async () => {
  const v = await rpc('alice', 'impro_get_game', [oldOpen.id]);
  if (v.status !== 'lobby' || v.recruiting !== false || v.counts.players !== 2) throw new Error(`${v.status} ${v.counts.players}`);
  await rpc('dan', 'impro_join', [v.invite_token]);
  await rpc('eve', 'impro_join', [v.invite_token]);
  if ((await rpc('alice', 'impro_get_game', [oldOpen.id])).status !== 'drawing') throw new Error('salon plein non lancé');
  await submit('dan', priv.id, 1);
  await submit('eve', priv.id, 1);
  if ((await rpc('chloe', 'impro_get_game', [priv.id])).status !== 'voting') throw new Error('partie privée bloquée');
  const lv = await rpc('dan', 'impro_get_game', [live.id]);
  if (lv.status !== 'lobby' || lv.recruiting !== false || lv.mode !== 'live') throw new Error('live');
  await rpc('eve', 'impro_join', [live.invite_token]);
});
await check('la nouvelle recherche ne touche jamais aux anciens salons: elle crée une partie en recrutement', async () => {
  await db.exec("alter table impro_games disable trigger impro_games_guard; update impro_games set status = 'abandoned', ended_reason = 'cancelled', finished_at = now(), expires_at = now() + interval '48 hours', deadline_at = null where mode = 'async' and status in ('lobby', 'drawing', 'voting'); alter table impro_games enable trigger impro_games_guard");
  const old = (await rpc('alice', 'impro_create_game', ['async', 'open', 'Ancien salon', 4, 4, null, null, true, false])).game;
  const m = await rpc('bob', 'impro_matchmake', []);
  if (m.outcome !== 'created' || m.game.id === old.id || !m.game.recruiting || m.game.status !== 'drawing' || m.game.my_action !== 'draw') throw new Error(JSON.stringify([m.outcome, m.game.status]));
});
await check('droits: les nouvelles fonctions internes ne sont appelables par personne; la recherche l\'est par les joueurs seulement', async () => {
  const rows = (await db.query("select p.proname, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('impro_recruit_open', 'impro_close_recruiting', 'impro_create_recruiting', 'impro_matchmake')")).rows;
  const by = Object.fromEntries(rows.map((r) => [r.proname, r]));
  for (const f of ['impro_recruit_open', 'impro_close_recruiting', 'impro_create_recruiting']) if (by[f].a || by[f].n) throw new Error(`${f} exposée`);
  if (!by.impro_matchmake.a || by.impro_matchmake.n) throw new Error('droits de impro_matchmake');
});

for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL`);
await db.close();
process.exit(fails ? 1 : 0);

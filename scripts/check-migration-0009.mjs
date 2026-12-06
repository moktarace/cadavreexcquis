// Migration 0009 (présentation des règles en Live) appliquée sur une base DÉJÀ en service: 0001 à 0008 et des parties réelles (Live au lobby,
// Live en cours, Multi asynchrone terminée), puis 0009. Rien ne doit être perdu ni changé; les parties existantes gagnent la présentation.
// PGlite seulement (jamais un vrai projet).
//   node scripts/check-migration-0009.mjs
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
for (const f of files.filter((f) => f < '0009')) await apply(db, f);
await db.exec(GRANTS_SQL);

const N = ['alice', 'bob', 'chloe', 'dan'];
const users = {};
for (const n of N) users[n] = (await db.query('insert into auth.users default values returning id')).rows[0].id;
const as = async (u, sql, params) => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${users[u]}', false); set role authenticated`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
};
const rpc = async (u, fn, args = []) => { await db.exec('delete from rate_limits'); return (await as(u, `select public.${fn}(${args.map((_, i) => `$${i + 1}`)}) r`, args))[0].r; };
const submit = async (u, g, pos) => {
  const sub = crypto.randomUUID();
  const path = `${users[u]}/${g.id}/${sub}.png`;
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, users[u]]);
  return rpc(u, 'impro_submit_proposal', [g.id, pos, sub, path]);
};
const view = (u, g) => rpc(u, 'impro_get_game', [g.id]);
const lobby = async (mode, host, others, o = {}) => {
  const g = (await rpc(host, 'impro_create_game', [mode, 'invite', 'T', o.total ?? 4, o.max ?? others.length + 1, null, null, true, false])).game;
  for (const n of others) await rpc(n, 'impro_join', [g.invite_token]);
  return { id: g.id, token: g.invite_token, display: g.display_token };
};
const q = async (sql) => (await db.query(sql)).rows;

// État « en production » avant 0009.
const gLobby = await lobby('live', 'alice', ['bob', 'chloe'], { total: 4 });
const gPlaying = await lobby('live', 'bob', ['alice', 'chloe'], { total: 3 });
await rpc('bob', 'impro_host_step', [gPlaying.id, 'lobby']);
await submit('alice', gPlaying, 1); await submit('chloe', gPlaying, 1);
const gAsync = await lobby('async', 'alice', ['bob', 'chloe'], { total: 2 });
for (const u of ['alice', 'bob', 'chloe']) await submit(u, gAsync, 1);

const snap = async () => JSON.stringify({
  games: await q('select id, mode, status, position, total_cases, min_players, max_players, draw_seconds, vote_seconds, theme, deadline_at, rev from impro_games order by id'),
  results: await q('select game_id, position, proposal_id, method, tally, voters, coin from impro_results order by game_id, position'),
  proposals: await q('select id, label, shown_order, image_path from impro_proposals order by id'),
  votes: await q('select game_id, position, voter_id, proposal_id from impro_votes order by game_id, position, voter_id'),
  players: await q('select game_id, user_id, status, idle_rounds from impro_players order by game_id, user_id'),
});
const before = await snap();
const oldView = await view('alice', gPlaying);

await apply(db, files.find((f) => f.startsWith('0009')));
await db.exec('reset role');

await check('aucune donnée perdue ni modifiée: parties, propositions, votes, résultats, joueurs, révisions', async () => {
  if ((await snap()) !== before) throw new Error('lignes modifiées');
  if ((await q('select count(*)::int n from impro_games where rules_card is not null'))[0].n) throw new Error('présentation ouverte rétroactivement');
});
await check('les parties existantes se lisent comme avant (même vue, plus rules_card nul)', async () => {
  const v = await view('alice', gPlaying);
  const { rules_card: rc, ...rest } = v;
  const { server_now: _a, ...restBefore } = oldView;
  const { server_now: _b, ...restNow } = rest;
  if (rc !== null || JSON.stringify(restNow) !== JSON.stringify(restBefore)) throw new Error('vue modifiée');
});
await check('une partie Live déjà au lobby gagne la présentation, vue par régie, joueurs et écran', async () => {
  await rpc('alice', 'impro_host_rules', [gLobby.id, 2]);
  const d = await rpc('alice', 'impro_display_join', [gLobby.display]);
  if (d.rules_card !== 2 || (await view('bob', gLobby)).rules_card !== 2 || (await view('chloe', gLobby)).rules_card !== 2) throw new Error('carton non diffusé');
  const e = (await db.query("select count(*)::int n from impro_proposals where game_id = $1", [gLobby.id])).rows[0].n;
  if (e !== 0) throw new Error('proposition fictive');
});
await check('la partie ne démarre pas tant que la présentation est ouverte, puis démarre normalement', async () => {
  let err = '';
  try { await rpc('alice', 'impro_host_step', [gLobby.id, 'lobby']); } catch (e) { err = e.message; }
  if (!err.includes('RULES_OPEN')) throw new Error(`pas de blocage: ${err}`);
  await rpc('alice', 'impro_host_rules', [gLobby.id, null]);
  await rpc('alice', 'impro_host_step', [gLobby.id, 'lobby']);
  const v = await view('bob', gLobby);
  if (v.status !== 'drawing' || v.rules_card !== null) throw new Error(`${v.status}`);
});
await check('une partie en cours, une partie asynchrone et un tiers: présentation refusée', async () => {
  for (const [u, g, code] of [['bob', gPlaying, 'ILLEGAL_PHASE'], ['alice', gAsync, 'NOT_LIVE'], ['dan', gLobby, 'GAME_NOT_FOUND']]) {
    let err = '';
    try { await rpc(u, 'impro_host_rules', [g.id, 0]); } catch (e) { err = e.message; }
    if (!err.includes(code)) throw new Error(`${code} attendu, reçu: ${err}`);
  }
  const rows = await q("select p.proname, has_function_privilege('anon', p.oid, 'execute') n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'impro_host_rules'");
  if (rows.length !== 1 || rows[0].n) throw new Error('droits: anon peut appeler la présentation');
});

for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL`);
await db.close();
process.exit(fails ? 1 : 0);

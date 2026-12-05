// Migration 0008 (pile ou face, défauts 3 / 4) appliquée sur une base DÉJÀ en service: 0001 à 0007, des parties réelles (terminée avec
// majorité et « secours A », égalité à l'ancienne, vote à deux propositions en cours, live en révélation à deux, salon privé), puis 0008.
// Rien ne doit être perdu ni changé; les anciens résultats restent lisibles; les parties en cours suivent les nouvelles règles. PGlite seulement.
//   node scripts/check-migration-0008.mjs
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
for (const f of files.filter((f) => f < '0008')) await apply(db, f);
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
const pid = async (g, pos, u) => (await db.query('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [g.id, pos, users[u]])).rows[0].id;
const vote = async (u, g, pos, a) => rpc(u, 'impro_vote', [g.id, pos, await pid(g, pos, a)]);
const view = (u, g) => rpc(u, 'impro_get_game', [g.id]);
const lobby = async (mode, host, others, o = {}) => {
  const g = (await rpc(host, 'impro_create_game', [mode, 'invite', 'T', o.total ?? 4, o.max ?? others.length + 1, null, null, true, false])).game;
  for (const n of others) await rpc(n, 'impro_join', [g.invite_token]);
  return { id: g.id, token: g.invite_token };
};
const backdate = async (g) => {
  await db.exec('alter table impro_games disable trigger impro_games_guard');
  await db.query("update impro_games set deadline_at = now() - interval '10 seconds' where id = $1 and deadline_at is not null", [g.id]);
  await db.exec('alter table impro_games enable trigger impro_games_guard');
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.query('select public.impro_advance_due()');
};

// État « en production » avant 0008.
const g1 = await lobby('async', 'alice', ['bob', 'chloe'], { total: 2 });
for (const u of ['alice', 'bob', 'chloe']) await submit(u, g1, 1);
await vote('alice', g1, 1, 'bob'); await vote('bob', g1, 1, 'alice'); await vote('chloe', g1, 1, 'alice');
for (const u of ['alice', 'bob', 'chloe']) await submit(u, g1, 2);
await backdate(g1); await backdate(g1);
const g2 = await lobby('async', 'alice', ['bob', 'chloe', 'dan'], { total: 3 });
for (const u of N) await submit(u, g2, 1);
for (let i = 0; i < 4; i++) await vote(N[i], g2, 1, N[(i + 1) % 4]);
const g3 = await lobby('async', 'bob', ['alice', 'chloe'], { total: 3 });
await submit('alice', g3, 1); await submit('bob', g3, 1);
await backdate(g3);
const g4 = await lobby('live', 'alice', ['bob', 'chloe'], { total: 3 });
await rpc('alice', 'impro_host_step', [g4.id, 'lobby']);
await submit('bob', g4, 1); await submit('chloe', g4, 1);
await rpc('alice', 'impro_host_step', [g4.id, 'drawing']);
const g5 = (await rpc('chloe', 'impro_create_game', ['async', 'invite', 'Privée', 4, 4, null, null, true, false])).game;
await rpc('dan', 'impro_join', [g5.invite_token]);

const q = async (sql) => (await db.query(sql)).rows;
const snap = async () => ({
  games: await q('select id, mode, status, position, total_cases, min_players, max_players, draw_seconds, vote_seconds, theme, deadline_at, rev from impro_games order by id'),
  results: await q('select game_id, position, proposal_id, method, tally, voters from impro_results order by game_id, position'),
  proposals: await q('select id, label, shown_order, image_path from impro_proposals order by id'),
  votes: await q('select game_id, position, voter_id, proposal_id from impro_votes order by game_id, position, voter_id'),
  players: await q('select game_id, user_id, status, idle_rounds from impro_players order by game_id, user_id'),
});
const before = JSON.stringify(await snap());
const oldViews = { g1: await view('alice', g1), g2: await view('alice', g2) };
const methodsBefore = `${oldViews.g1.cases.map((c) => c.method).join()}|${oldViews.g2.cases.map((c) => c.method).join()}`;

await apply(db, files.find((f) => f.startsWith('0008')));
await db.exec('reset role');

await check('aucune donnée perdue ni modifiée: parties (réglages figés, dont min 3 et max), résultats, propositions, votes, joueurs', async () => {
  if (JSON.stringify(await snap()) !== before) throw new Error('lignes modifiées');
  if ((await q('select count(*)::int n from impro_results where coin is not null'))[0].n) throw new Error('coin renseigné rétroactivement');
  const priv = (await q(`select min_players, max_players from impro_games where id = '${g5.id}'`))[0];
  if (priv.min_players !== 3 || priv.max_players !== 4) throw new Error(JSON.stringify(priv));
});
await check('les anciens résultats restent lisibles avec leur méthode d\'origine (majorité, secours A, égalité à l\'ancienne), sans pièce', async () => {
  const v1 = await view('alice', g1);
  const v2 = await view('alice', g2);
  const now = `${v1.cases.map((c) => c.method).join()}|${v2.cases.map((c) => c.method).join()}`;
  if (now !== methodsBefore || !now.includes('fallback') || !now.includes('tiebreak')) throw new Error(`${methodsBefore} → ${now}`);
  if ([...v1.cases, ...v2.cases].some((c) => c.coin !== null)) throw new Error('pièce inventée sur un ancien résultat');
  if (v1.status !== 'finished') throw new Error(v1.status);
});
await check('vote à deux propositions déjà ouvert: il se termine par les votes; une égalité est désormais départagée par la pièce', async () => {
  const v = await view('alice', g3);
  if (v.status !== 'voting' || v.proposals.length !== 2) throw new Error(`${v.status}`);
  await vote('alice', g3, 1, 'bob'); await vote('bob', g3, 1, 'alice');
  await backdate(g3);
  const w = await view('alice', g3);
  const c = w.cases[0];
  if (w.position !== 2 || c.method !== 'coin' || c.coin.reason !== 'tie' || c.coin.finalists.join() !== 'A,B') throw new Error(JSON.stringify(w.cases));
});
await check('live en révélation avec deux propositions: la régie lance la pièce', async () => {
  const v = await view('bob', g4);
  if (v.step !== 'reveal' || v.proposals.length !== 2) throw new Error(v.step);
  await rpc('alice', 'impro_host_step', [g4.id, 'reveal']);
  const w = await view('bob', g4);
  if (w.step !== 'result' || w.cases[0].method !== 'coin' || w.cases[0].coin.reason !== 'two') throw new Error(JSON.stringify(w.cases));
});
await check('nouvelles parties: 3 dessinateurs (2 au minimum) en Multi asynchrone, 4 en Live; les parties existantes gardent leurs réglages', async () => {
  const r = await rpc('alice', 'impro_rules');
  if (r.players.async_default !== 3 || r.players.async_min !== 2 || r.players.live_default !== 4 || r.players.live_min !== 2) throw new Error(JSON.stringify(r.players));
  const a = (await rpc('bob', 'impro_create_game', ['async', 'invite', null, 4, null, null, null, true, false])).game;
  const l = (await rpc('bob', 'impro_create_game', ['live', 'invite', null, 4, null, null, null, true, false])).game;
  if (a.max_players !== 3 || a.min_players !== 2 || l.max_players !== 4 || l.min_players !== 2) throw new Error(JSON.stringify([a.max_players, a.min_players, l.max_players]));
  if ((await q(`select min_players, max_players from impro_games where id = '${g5.id}'`))[0].min_players !== 3) throw new Error('réglages rétroactifs');
});
await check('droits: pièce et verdict fermés aux clients, seule l\'API publique reste exécutable', async () => {
  const rows = await q("select p.proname, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('impro_coin_bit', 'impro_coin_pick', 'impro_toss', 'impro_resolve')");
  if (rows.length !== 4 || rows.some((r) => r.a || r.n)) throw new Error(JSON.stringify(rows));
});

for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL`);
await db.close();
process.exit(fails ? 1 : 0);

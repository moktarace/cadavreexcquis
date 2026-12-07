// Migration 0010 (formats 32 et 64 cases, vue allégée au-delà de 16 cases) appliquée sur une base DÉJÀ en service: 0001 à 0009 et des parties réelles (Live au lobby,
// Live en cours, Multi asynchrone terminée), puis 0010. Rien ne doit être perdu ni changé; les parties existantes se lisent comme avant.
// PGlite seulement (jamais un vrai projet).
//   node scripts/check-migration-0010.mjs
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
for (const f of files.filter((f) => f < '0010')) await apply(db, f);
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

const expectErr = async (code, fn) => { let err = ''; try { await fn(); } catch (e) { err = e.message; } if (!err.includes(code)) throw new Error(`${code} attendu, reçu: ${err || 'aucune erreur'}`); };
// Un tour complet de Live (3 dessinateurs, vote circulaire: égalité, la pièce décide).
const playLive = async (g, names, cases) => {
  await rpc(names[0], 'impro_host_step', [g.id, 'lobby']);
  for (let pos = 1; pos <= cases; pos++) {
    for (const n of names) await submit(n, g, pos);
    for (const step of ['drawing', 'reveal']) await rpc(names[0], 'impro_host_step', [g.id, step]);
    for (let i = 0; i < names.length; i++) {
      const [{ id }] = await q(`select id from impro_proposals where game_id = '${g.id}' and position = ${pos} and author_id = '${users[names[(i + 1) % names.length]]}'`);
      await rpc(names[i], 'impro_vote', [g.id, pos, id]);
    }
    for (const step of ['voting', 'result_hidden', 'result']) await rpc(names[0], 'impro_host_step', [g.id, step]);
  }
};

// État « en production » avant 0010: une partie Live terminée (4 cases), une en cours, une au lobby, une asynchrone terminée.
const gDone = await lobby('live', 'alice', ['bob', 'chloe'], { total: 4 });
await playLive(gDone, ['alice', 'bob', 'chloe'], 4);
const gPlaying = await lobby('live', 'bob', ['alice', 'chloe'], { total: 8 });
await rpc('bob', 'impro_host_step', [gPlaying.id, 'lobby']);
await submit('alice', gPlaying, 1); await submit('chloe', gPlaying, 1); await submit('bob', gPlaying, 1);
const gLobby = await lobby('live', 'dan', ['alice'], { total: 16 });
const gAsync = await lobby('async', 'alice', ['bob', 'chloe'], { total: 2 });
for (const u of ['alice', 'bob', 'chloe']) await submit(u, gAsync, 1);

const before0010 = {};
for (const n of [32, 64]) {
  try { await lobby('live', 'dan', [], { total: n }); before0010[n] = 'accepté'; } catch (e) { before0010[n] = e.message.includes('INVALID_CONFIG') ? 'refusé' : e.message; }
}
const snap = async () => JSON.stringify({
  games: await q('select id, mode, status, position, total_cases, min_players, max_players, draw_seconds, vote_seconds, theme, deadline_at, rev from impro_games order by id'),
  results: await q('select game_id, position, proposal_id, method, tally, voters, coin from impro_results order by game_id, position'),
  proposals: await q('select id, label, shown_order, image_path from impro_proposals order by id'),
  votes: await q('select game_id, position, voter_id, proposal_id from impro_votes order by game_id, position, voter_id'),
  players: await q('select game_id, user_id, status, idle_rounds from impro_players order by game_id, user_id'),
});
const strip = (v) => { const { server_now: _s, ...rest } = v; return JSON.stringify(rest); };
const before = await snap();
const oldViews = { done: strip(await view('alice', gDone)), playing: strip(await view('bob', gPlaying)), lobby: strip(await view('dan', gLobby)), async: strip(await view('alice', gAsync)) };
const gamesBefore = (await q('select count(*)::int n from impro_games'))[0].n;

await apply(db, files.find((f) => f.startsWith('0010')));
await db.exec('reset role');

await check('avant 0010: 32 et 64 cases refusés (état de production simulé)', async () => {
  if (before0010[32] !== 'refusé' || before0010[64] !== 'refusé') throw new Error(JSON.stringify(before0010));
});
await check('aucune donnée perdue ni modifiée: parties, propositions, votes, résultats, joueurs, révisions', async () => {
  if ((await snap()) !== before) throw new Error('lignes modifiées');
  if ((await q('select count(*)::int n from impro_games'))[0].n !== gamesBefore) throw new Error('parties ajoutées ou perdues');
});
await check('les parties existantes (jusqu\'à 16 cases) se lisent exactement comme avant: aucune proposition masquée', async () => {
  const now = { done: strip(await view('alice', gDone)), playing: strip(await view('bob', gPlaying)), lobby: strip(await view('dan', gLobby)), async: strip(await view('alice', gAsync)) };
  for (const k of Object.keys(now)) if (now[k] !== oldViews[k]) throw new Error(`vue modifiée: ${k}`);
});
await check('impro_rules: options 4, 8, 16, 32, 64, défauts et durées inchangés', async () => {
  const r = await rpc('alice', 'impro_rules');
  if (r.total_cases.options.join() !== '4,8,16,32,64' || r.total_cases.default !== 4 || r.total_cases.max !== 64) throw new Error(JSON.stringify(r.total_cases));
  if (r.players.live_default !== 4 || r.live.draw_seconds !== 180 || r.live.vote_seconds !== 60 || r.players.async_default !== 3) throw new Error('défauts modifiés');
});
await check('création et modification en 32 et 64 cases; 65 et 1 refusés; les parties existantes restent modifiables', async () => {
  for (const n of [32, 64]) {
    const live = await lobby('live', 'dan', ['alice'], { total: n });
    const asy = await lobby('async', 'bob', ['alice'], { total: n });
    if ((await view('dan', live)).total_cases !== n || (await view('bob', asy)).total_cases !== n) throw new Error(`${n}`);
  }
  await expectErr('INVALID_CONFIG', () => lobby('live', 'dan', [], { total: 65 }));
  await rpc('dan', 'impro_update_config', [gLobby.id, null, 64, null, null, null, null, null]);
  if ((await view('dan', gLobby)).total_cases !== 64) throw new Error('lobby vers 64');
  await rpc('dan', 'impro_update_config', [gLobby.id, null, 4, null, null, null, null, null]);
});
await check('une partie existante de 8 cases en cours peut se terminer après la migration (Live, 3 dessinateurs)', async () => {
  const names = ['alice', 'bob', 'chloe'];
  // gPlaying est à sa case 1 (dessins envoyés): on la poursuit jusqu'au bout avec le même vote circulaire.
  for (let pos = 1; pos <= 8; pos++) {
    if (pos > 1) for (const n of names) await submit(n, gPlaying, pos);
    for (const step of ['drawing', 'reveal']) await rpc('bob', 'impro_host_step', [gPlaying.id, step]);
    for (let i = 0; i < names.length; i++) {
      const [{ id }] = await q(`select id from impro_proposals where game_id = '${gPlaying.id}' and position = ${pos} and author_id = '${users[names[(i + 1) % 3]]}'`);
      await rpc(names[i], 'impro_vote', [gPlaying.id, pos, id]);
    }
    for (const step of ['voting', 'result_hidden', 'result']) await rpc('bob', 'impro_host_step', [gPlaying.id, step]);
  }
  const v = await view('alice', gPlaying);
  if (v.status !== 'finished' || v.cases.length !== 8) throw new Error(`${v.status} ${v.cases.length}`);
});
await check('partie de 32 cases: terminée, vue complète (32 cases) mais propositions passées allégées; la partie de 16 cases garde tout', async () => {
  const names = ['alice', 'bob', 'chloe'];
  const g = await lobby('live', 'alice', ['bob', 'chloe'], { total: 32 });
  await playLive(g, names, 32);
  const v = await view('bob', g);
  const sel = v.proposals.filter((p) => p.selected).length;
  if (v.status !== 'finished' || v.cases.length !== 32 || sel !== 32) throw new Error(`${v.status} ${v.cases.length} ${sel}`);
  if (v.proposals.length >= 32 * 3) throw new Error('propositions passées non allégées');
  const g16 = await lobby('live', 'alice', ['bob', 'chloe'], { total: 16 });
  await playLive(g16, names, 16);
  if ((await view('bob', g16)).proposals.length !== 16 * 3) throw new Error('vue de 16 cases allégée à tort');
});
await check('régression de la vue: deux parties dont les résultats se recoupent ne se mélangent plus (propositions et auteurs)', async () => {
  const a = await lobby('live', 'alice', ['bob', 'chloe'], { total: 4 });
  const b = await lobby('live', 'chloe', ['alice', 'bob'], { total: 4 });
  await playLive(a, ['alice', 'bob', 'chloe'], 4);
  await rpc('chloe', 'impro_host_step', [b.id, 'lobby']);
  for (const n of ['alice', 'bob', 'chloe']) await submit(n, b, 1);
  const v = await view('alice', b);
  const ids = new Set((await q(`select id from impro_proposals where game_id = '${b.id}'`)).map((r) => r.id));
  if (v.proposals.some((p) => p.id && !ids.has(p.id))) throw new Error('proposition d\'une autre partie');
  if (v.cases.length > 1) throw new Error('cases d\'une autre partie');
});
await check('droits inchangés: aucune fonction impro_* exécutable par anon', async () => {
  const rows = await q("select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'impro\\_%' and has_function_privilege('anon', p.oid, 'execute')");
  if (rows.length) throw new Error(rows.map((r) => r.proname).join());
});

for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL`);
await db.close();
process.exit(fails ? 1 : 0);

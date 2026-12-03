// Mesure le coût des lectures d'une grosse partie live (16 joueurs, 16 cases, 256 propositions): temps par appel et taille des réponses.
// PGlite par défaut; sur PostgreSQL de test avec CHECK_PG_URL + SURVIVOR_TEST_DB_CONFIRM (voir sql-harness.mjs).
import { boot } from './sql-harness.mjs';

const names = Array.from({ length: 16 }, (_, i) => `p${i}`);
const { db, as, users, close } = await boot(names);
const rpc = async (u, fn, args = []) => {
  await db.exec('delete from survivor_rate_limits');
  return (await as(users[u], `select public.${fn}(${args.map((_, i) => `$${i + 1}`)}) r`, args))[0].r;
};
const t = async (label, n, fn) => {
  const t0 = performance.now();
  let size = 0;
  for (let i = 0; i < n; i++) size = JSON.stringify(await fn(i)).length;
  console.log(`${label.padEnd(46)} ${((performance.now() - t0) / n).toFixed(1).padStart(7)} ms/appel   ${String(size).padStart(7)} octets`);
};

const created = await rpc('p0', 'impro_create_game', ['live', 'invite', 'Test de charge', 16, 16, 180, 60, true, false]);
const g = created.game;
for (const n of names.slice(1)) await rpc(n, 'impro_join', [g.invite_token]);
await rpc('p0', 'impro_host_step', [g.id, 'lobby']);
const submit = async (u, pos) => {
  const sub = crypto.randomUUID();
  const path = `${users[u]}/${g.id}/${sub}.png`;
  await as(users[u], "insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, users[u]]);
  return rpc(u, 'impro_submit_proposal', [g.id, pos, sub, path]);
};
for (let pos = 1; pos <= 16; pos++) {
  for (const n of names) await submit(n, pos);
  await rpc('p0', 'impro_host_step', [g.id, 'drawing']);
  await rpc('p0', 'impro_host_step', [g.id, 'reveal']);
  for (let i = 0; i < 16; i++) {
    const [{ id }] = (await db.query('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [g.id, pos, users[names[(i + 1) % 16]]])).rows;
    await rpc(names[i], 'impro_vote', [g.id, pos, id]);
  }
  await rpc('p0', 'impro_host_step', [g.id, 'voting']);
  await rpc('p0', 'impro_host_step', [g.id, 'result_hidden']);
  await rpc('p0', 'impro_host_step', [g.id, 'result']);
}
const v = await rpc('p3', 'impro_get_game', [g.id]);
console.log(`Partie terminée: ${v.status}, ${v.cases.length} cases, ${v.proposals.length} propositions, ${v.players.length} joueurs\n`);
await t('impro_get_game (partie terminée, 256 propositions)', 30, () => rpc('p3', 'impro_get_game', [g.id]));
await t('impro_poll sans changement', 60, () => rpc('p3', 'impro_poll', [g.id, v.rev, false]));
await t('impro_poll avec changement (vue complète)', 30, () => rpc('p3', 'impro_poll', [g.id, null, false]));
await t('impro_get_display (écran, vue publique)', 30, () => rpc('p0', 'impro_get_display', [g.id]));
await t('impro_my_games', 30, async () => (await as(users.p3, 'select * from impro_my_games()')).map((r) => r.impro_my_games));
await close();

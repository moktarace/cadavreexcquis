// Recette de concurrence réelle de Cases Impro (migrations 0001 à 0008): plusieurs connexions PostgreSQL indépendantes.
//
// À lancer UNIQUEMENT sur une base de TEST jetable où les migrations de supabase/migrations sont appliquées. Ce script ne lit jamais .env.local:
//   IMPRO_TEST_DB_URL=postgres://... IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test node scripts/check-impro-concurrency.mjs
// Il crée des utilisateurs factices dans auth.users (supprimés à la fin, avec leurs parties et fichiers de test) et arme puis désarme la purge (`enable_expiry_purge`).
import pg from 'pg';

const url = process.env.IMPRO_TEST_DB_URL;
if (!url || process.env.IMPRO_TEST_DB_CONFIRM !== 'oui-cest-une-base-de-test') {
  console.log('Refus: définir IMPRO_TEST_DB_URL (base de test) et IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test. Rien n\'a été exécuté.');
  process.exit(2);
}
const ROUNDS = Number(process.env.ROUNDS ?? 10);
const pool = new pg.Pool({ connectionString: url, max: 12 });
const users = [];
const failures = [];

async function newUser() {
  const id = crypto.randomUUID();
  await pool.query("insert into auth.users (id, aud, role, instance_id) values ($1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')", [id]);
  users.push(id);
  return id;
}
// Chaque appel = sa propre connexion et sa propre transaction, avec l'identité de l'utilisateur (comme PostgREST).
async function asUser(uid, sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [uid, JSON.stringify({ sub: uid, role: 'authenticated' })]);
    await c.query('set local role authenticated');
    const r = await c.query(sql, params);
    await c.query('commit');
    return r.rows;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
const rpc = (u, fn, args = []) => asUser(u, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) r`, args).then((r) => r[0].r);
const check = (cond, msg) => { if (!cond) failures.push(msg); };
const settled = (list) => Promise.allSettled(list);
const errors = (res) => res.filter((r) => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason));

async function lobby(mode, n) {
  const host = await newUser();
  const created = await rpc(host, 'impro_create_game', [mode, 'invite', 'Test concurrence', 4, n, null, null, true, false]);
  const players = [host];
  for (let i = 1; i < n; i++) { const u = await newUser(); await rpc(u, 'impro_join', [created.game.invite_token]); players.push(u); }
  return { id: created.game.id, host, players };
}
async function submit(u, g, pos) {
  const sub = crypto.randomUUID();
  const path = `${u}/${g.id}/${sub}.png`;
  // Le dépôt réel passe par l'API Storage; ici, on simule l'objet déjà reçu (taille et type vérifiés par la RPC).
  await pool.query("insert into storage.objects (bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, u]);
  return rpc(u, 'impro_submit_proposal', [g.id, pos, sub, path]);
}
const proposalOf = async (g, pos, author) => (await pool.query('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [g.id, pos, author])).rows[0]?.id;
const count = async (sql, p) => (await pool.query(sql, p)).rows[0].n;

try {
  await pool.query('select enable_expiry_purge(true)');
  for (let i = 0; i < ROUNDS; i++) {
    // 1. Soumissions simultanées de tous les joueurs (async): une seule transition vers le vote, aucun envoi perdu.
    const g = await lobby('async', 4);
    const subs = await settled(g.players.map((u) => submit(u, g, 1)));
    check(errors(subs).length === 0, `#${i} envois simultanés: ${errors(subs)[0]}`);
    const v1 = await rpc(g.host, 'impro_get_game', [g.id]);
    check(v1.status === 'voting' && v1.counts.proposals === 4, `#${i} après 4 envois: ${v1.status} / ${v1.counts.proposals} propositions`);
    check(new Set(v1.proposals.map((p) => p.label)).size === 4, `#${i} lettres en double`);

    // 2. Votes simultanés (dont des doubles votes du même joueur): un seul résultat, une voix par joueur.
    const props = await Promise.all(g.players.map((u, k) => proposalOf(g, 1, g.players[(k + 1) % 4])));
    const votes = await settled([...g.players.map((u, k) => rpc(u, 'impro_vote', [g.id, 1, props[k]])), rpc(g.players[0], 'impro_vote', [g.id, 1, props[0]]), rpc(g.players[0], 'impro_vote', [g.id, 1, props[0]])]);
    const bad = errors(votes).filter((m) => !/PHASE_CLOSED|STALE_POSITION/.test(m));
    check(bad.length === 0, `#${i} votes simultanés: ${bad[0]}`);
    check((await count('select count(*)::int n from impro_results where game_id = $1 and position = 1', [g.id])) === 1, `#${i} résultat enregistré plusieurs fois ou jamais`);
    check((await count('select count(*)::int n from impro_votes where game_id = $1 and position = 1', [g.id])) <= 4, `#${i} plus d'une voix par joueur`);
    const v2 = await rpc(g.host, 'impro_get_game', [g.id]);
    check(v2.position === 2 && v2.status === 'drawing', `#${i} la case suivante n'a pas démarré: ${v2.status} ${v2.position}`);

    // 3. Lecture et avance planifiée concurrentes pendant une échéance: aucune double transition.
    await pool.query('alter table impro_games disable trigger impro_games_guard');
    await pool.query("update impro_games set deadline_at = now() - interval '1 second' where id = $1", [g.id]);
    await pool.query('alter table impro_games enable trigger impro_games_guard');
    const ticks = await settled([...g.players.map((u) => rpc(u, 'impro_get_game', [g.id])), pool.query('select impro_advance_due()'), pool.query('select impro_advance_due()')]);
    check(errors(ticks).length === 0, `#${i} avance concurrente: ${errors(ticks)[0]}`);
    const v3 = await rpc(g.host, 'impro_get_game', [g.id]);
    check(v3.position === 2 && ['drawing', 'abandoned'].includes(v3.status), `#${i} échéance appliquée plusieurs fois: ${v3.status} ${v3.position}`);

    // 4. Live: des clics simultanés sur la même étape de régie n'avancent la partie que d'une étape.
    const l = await lobby('live', 3);
    await rpc(l.host, 'impro_host_step', [l.id, 'lobby']);
    for (const u of l.players) await submit(u, l, 1);
    const steps = await settled(Array.from({ length: 6 }, () => rpc(l.host, 'impro_host_step', [l.id, 'drawing', 1])));
    check(steps.filter((r) => r.status === 'fulfilled').length === 1, `#${i} ${steps.filter((r) => r.status === 'fulfilled').length} clics de régie acceptés (attendu 1)`);
    check(errors(steps).every((m) => /STALE_STEP/.test(m)), `#${i} erreur de régie inattendue: ${errors(steps).find((m) => !/STALE_STEP/.test(m))}`);
    check((await rpc(l.host, 'impro_get_game', [l.id])).status === 'reveal', `#${i} la régie a sauté une étape`);

    // 4b. Recherche simultanée (jeu asynchrone immédiat): dix joueurs cherchent en même temps une partie (3 dessinateurs par défaut) → exactement
    // quatre parties en recrutement (3 + 3 + 3 + 1), personne dans deux parties, aucune partie dépassant ses places, aucune partie vide laissée de côté.
    {
      const crowd = [];
      for (let k = 0; k < 10; k++) crowd.push(await newUser());
      await pool.query("update impro_games set status = 'abandoned', ended_reason = 'cancelled', finished_at = now(), expires_at = now(), deadline_at = null where mode = 'async' and recruiting and status = 'drawing'");
      const found = await settled(crowd.map((u) => rpc(u, 'impro_matchmake', [null, null, null])));
      check(errors(found).length === 0, `#${i} recherche simultanée: ${errors(found)[0]}`);
      const ok = found.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      const ids = [...new Set(ok.map((r) => r.game.id))];
      const sizes = (await pool.query("select g.id, count(*)::int n from impro_games g join impro_players p on p.game_id = g.id and p.status = 'active' where g.id = any($1::uuid[]) group by g.id", [ids])).rows.map((r) => r.n).sort();
      check(ids.length === 4 && sizes.join() === '1,3,3,3', `#${i} recherche: ${ids.length} parties, tailles ${sizes}`);
      check(ok.every((r) => r.game.status === 'drawing' && r.game.recruiting && r.game.my_action === 'draw'), `#${i} un chercheur n'a pas pu dessiner immédiatement`);
      check((await count('select count(*)::int n from (select user_id from impro_players where game_id = any($1::uuid[]) group by user_id having count(*) > 1) x', [ids])) === 0, `#${i} un joueur dans deux parties`);
      // 4c. Publications simultanées de la table complète (3 dessins): une seule transition vers le vote, aucune proposition perdue.
      const full = ids.find((id) => ok.filter((r) => r.game.id === id).length === 3);
      const fg = { id: full, players: ok.filter((r) => r.game.id === full).map((r) => crowd[found.findIndex((f) => f.value === r)]) };
      const pubs = await settled(fg.players.map((u) => submit(u, fg, 1)));
      check(errors(pubs).length === 0, `#${i} publications simultanées: ${errors(pubs)[0]}`);
      const fv = await rpc(fg.players[0], 'impro_get_game', [full]);
      check(fv.status === 'voting' && !fv.recruiting && fv.counts.proposals === 3, `#${i} table complète: ${fv.status} / ${fv.counts.proposals}`);
      // 4d. Fin de fenêtre exécutée par plusieurs tâches planifiées à la fois sur la partie à un seul joueur: aucune transition, aucun vote.
      const solo = ids.find((id) => ok.filter((r) => r.game.id === id).length === 1);
      const su = crowd[found.findIndex((f) => f.value.game.id === solo)];
      await submit(su, { id: solo }, 1);
      await pool.query('alter table impro_games disable trigger impro_games_guard');
      await pool.query("update impro_games set deadline_at = now() - interval '1 second' where id = $1", [solo]);
      await pool.query('alter table impro_games enable trigger impro_games_guard');
      const adv = await settled([pool.query('select impro_advance_due()'), pool.query('select impro_advance_due()'), pool.query('select impro_advance_due()')]);
      check(errors(adv).length === 0, `#${i} fin de fenêtre concurrente: ${errors(adv)[0]}`);
      const sv = await rpc(su, 'impro_get_game', [solo]);
      check(sv.status === 'drawing' && sv.recruiting && sv.deadline_at === null && sv.counts.submitted === 1, `#${i} un seul dessin: ${sv.status} ${sv.deadline_at}`);
      check((await count('select count(*)::int n from impro_results where game_id = $1', [solo])) === 0, `#${i} résultat inventé avec un seul dessin`);
      // 4e. Deux joueurs rejoignent en même temps la partie en attente (table de 3): les deux y sont; leurs publications simultanées ferment la table.
      const late = [await newUser(), await newUser()];
      const joined = await settled(late.map((u) => rpc(u, 'impro_matchmake', [null, null, null])));
      check(errors(joined).length === 0 && joined.every((r) => r.value.game.id === solo), `#${i} arrivées simultanées: ${errors(joined)[0] ?? 'autre partie'}`);
      const both = await settled(late.map((u) => submit(u, { id: solo }, 1)));
      check(errors(both).length === 0, `#${i} publications de reprise: ${errors(both)[0]}`);
      const rv = await rpc(su, 'impro_get_game', [solo]);
      check(rv.counts.proposals === 3 && rv.status === 'voting' && !rv.recruiting, `#${i} table complète: ${rv.counts.proposals} ${rv.status}`);
    }

    // 4f. Pile ou face (deux propositions): deux envois simultanés → un seul verdict enregistré, jamais de vote; lectures et tâches concurrentes ne le changent pas.
    {
      const duo = await lobby('async', 2);
      const pubs = await settled(duo.players.map((u) => submit(u, duo, 1)));
      check(errors(pubs).length === 0, `#${i} envois du duo: ${errors(pubs)[0]}`);
      const reads = await settled([...duo.players.map((u) => rpc(u, 'impro_get_game', [duo.id])), ...duo.players.map((u) => rpc(u, 'impro_poll', [duo.id, null, false])), pool.query('select impro_advance_due()')]);
      check(errors(reads).length === 0, `#${i} lectures après le verdict: ${errors(reads)[0]}`);
      const dv = await rpc(duo.host, 'impro_get_game', [duo.id]);
      check(dv.position === 2 && dv.cases.length === 1 && dv.cases[0].method === 'coin', `#${i} duo: ${dv.status} ${dv.position} ${dv.cases[0]?.method}`);
      check((await count('select count(*)::int n from impro_results where game_id = $1', [duo.id])) === 1, `#${i} verdict enregistré plusieurs fois`);
      check((await count('select count(*)::int n from impro_votes where game_id = $1', [duo.id])) === 0, `#${i} un vote existe dans une partie à pile ou face`);
      const seen = new Set((await Promise.all(duo.players.map((u) => rpc(u, 'impro_get_game', [duo.id])))).map((x) => JSON.stringify(x.cases[0])));
      check(seen.size === 1, `#${i} verdicts différents selon le joueur`);
      // Live: huit clics simultanés de la régie sur « Lancer la pièce » → un seul lancer.
      const lv = await lobby('live', 3);
      await rpc(lv.host, 'impro_host_step', [lv.id, 'lobby']);
      for (const u of lv.players.slice(1)) await submit(u, lv, 1);
      await rpc(lv.host, 'impro_host_step', [lv.id, 'drawing', 1]);
      const clicks = await settled(Array.from({ length: 8 }, () => rpc(lv.host, 'impro_host_step', [lv.id, 'reveal', 1])));
      check(clicks.filter((r) => r.status === 'fulfilled').length === 1, `#${i} ${clicks.filter((r) => r.status === 'fulfilled').length} lancers de régie acceptés (attendu 1)`);
      check(errors(clicks).every((m) => /STALE_STEP/.test(m)), `#${i} erreur de lancer inattendue: ${errors(clicks).find((m) => !/STALE_STEP/.test(m))}`);
      check((await count('select count(*)::int n from impro_results where game_id = $1', [lv.id])) === 1, `#${i} lancer live enregistré plusieurs fois`);
    }

    // 5. Nettoyage concurrent: plusieurs purges simultanées d'une partie expirée ne la traitent qu'une fois (fichiers en file une seule fois).
    await rpc(l.host, 'impro_cancel', [l.id]);
    await pool.query('alter table impro_games disable trigger impro_games_guard');
    await pool.query("update impro_games set expires_at = now() - interval '1 second' where id = $1", [l.id]);
    await pool.query('alter table impro_games enable trigger impro_games_guard');
    const purges = await settled(Array.from({ length: 4 }, () => pool.query('select impro_purge_due() r')));
    check(errors(purges).length === 0, `#${i} purges simultanées: ${errors(purges)[0]}`);
    check((await count("select count(*)::int n from storage_deletions where bucket = 'impro' and path like $1", [`%/${l.id}/%`])) === 3, `#${i} fichiers mis en file plusieurs fois ou jamais`);
    check((await count("select count(*)::int n from purge_log where kind = 'expiry' and status = 'ok' and game_id = $1", [l.id])) === 1, `#${i} partie purgée plusieurs fois`);
    check((await count("select count(*)::int n from impro_proposals where game_id = $1", [l.id])) === 0, `#${i} dessins non supprimés`);
  }
} finally {
  await pool.query('select enable_expiry_purge(false)').catch(() => undefined);
  await pool.query("delete from storage.objects where bucket_id = 'impro' and owner = any($1::uuid[])", [users]).catch(() => undefined);
  await pool.query('delete from auth.users where id = any($1::uuid[])', [users]).catch(() => undefined);
  await pool.end();
}
if (failures.length) {
  console.log(`ÉCHEC (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`OK: ${ROUNDS} rondes (envois, votes, échéances, clics de régie, recherches de partie simultanés) sans double transition.`);

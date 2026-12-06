// Contrôles SQL de la base commune (profils, administrateurs, limiteur, thèmes, notifications, file de suppression,
// planification, inventaire du schéma). Le moteur de jeu est contrôlé par check-impro.mjs.
// PGlite par défaut; CHECK_PG_URL + IMPRO_TEST_DB_CONFIRM=oui-cest-une-base-de-test pour un vrai PostgreSQL de TEST.
import { boot } from './sql-harness.mjs';

const { db, as, check, expectErr, results, users, close } = await boot(['alice', 'bob', 'chloe', 'root']);
const q = async (sql, params) => (await db.query(sql, params)).rows;
const asU = (u, sql, params) => as(users[u], sql, params);

await check('inventaire: exactement les tables attendues, aucune trace d\'un ancien produit', async () => {
  const tables = (await q("select tablename from pg_tables where schemaname = 'public' order by 1")).map((r) => r.tablename);
  const expected = ['admins', 'impro_games', 'impro_players', 'impro_proposals', 'impro_results', 'impro_viewers', 'impro_votes', 'notifications',
    'profiles', 'purge_log', 'purge_state', 'push_subscriptions', 'rate_limits', 'storage_deletions', 'themes'];
  if (JSON.stringify(tables) !== JSON.stringify(expected)) throw new Error(tables.join(','));
  const fns = (await q("select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'")).map((r) => r.proname);
  const legacy = fns.filter((f) => /survivor|weekly|contribution|sticker|reward|report|room|cl_/.test(f));
  if (legacy.length) throw new Error(legacy.join(','));
  const buckets = (await q('select id, public from storage.buckets')).map((b) => `${b.id}:${b.public}`);
  if (buckets.join() !== 'impro:false') throw new Error(buckets.join());
});

await check('profils: créés avec le compte, pseudonyme modifiable par son propriétaire seulement', async () => {
  const mine = await asU('alice', 'select id, nickname from profiles');
  if (mine.length !== 1 || mine[0].id !== users.alice || !/^Joueur /.test(mine[0].nickname)) throw new Error(JSON.stringify(mine));
  await asU('alice', "update profiles set nickname = 'Alice' where id = auth.uid()");
  if ((await q('select nickname from profiles where id = $1', [users.alice]))[0].nickname !== 'Alice') throw new Error('non modifié');
  const other = await asU('alice', "update profiles set nickname = 'Pirate' where id = $1 returning id", [users.bob]);
  if (other.length) throw new Error('profil d\'un autre modifié');
  await expectErr('check constraint', () => asU('alice', "update profiles set nickname = '' where id = auth.uid()"));
  await expectErr('check constraint', () => asU('alice', "update profiles set nickname = repeat('x', 25) where id = auth.uid()"));
  await expectErr('violates row-level security', () => asU('alice', 'update profiles set id = gen_random_uuid() where id = auth.uid()'));
  if ((await asU('alice', 'delete from profiles returning id')).length) throw new Error('suppression de profil par un client');
  await expectErr('row-level security', () => asU('alice', 'insert into profiles(id, nickname) values (gen_random_uuid(), \'x\')'));
  if ((await as(null, 'select * from profiles').catch(() => [])).length) throw new Error('lecture anonyme');
});

await check('ensure_profile: recrée un profil manquant, refuse sans session', async () => {
  const [{ id }] = await q('insert into auth.users default values returning id');
  await q('delete from profiles where id = $1', [id]);
  const [{ ensure_profile: nick }] = await as(id, 'select public.ensure_profile()');
  if (!/^Joueur /.test(nick)) throw new Error(nick);
  const again = await as(id, 'select public.ensure_profile()');
  if (again[0].ensure_profile !== nick) throw new Error('non idempotent');
  await expectErr('permission denied', () => as(null, 'select public.ensure_profile()'));
  await expectErr('NOT_AUTHENTICATED', () => as('00000000-0000-4000-8000-000000000001', 'select public.ensure_profile()'));
});

await check('administrateurs: aucun par défaut; désignation réservée au serveur', async () => {
  if ((await q('select count(*)::int n from admins'))[0].n !== 0) throw new Error('administrateur dans une base neuve');
  if ((await asU('alice', 'select public.is_admin() a'))[0].a !== false) throw new Error('alice admin');
  await expectErr('permission denied', () => asU('alice', `select public.grant_admin('${users.alice}')`));
  await expectErr('permission denied', () => as(null, `select public.grant_admin('${users.alice}')`));
  await expectErr('PROFILE_NOT_FOUND', () => q("select public.grant_admin('00000000-0000-4000-8000-000000000002')"));
  await q('select public.grant_admin($1)', [users.root]);
  await q('select public.grant_admin($1)', [users.root]);
  if ((await asU('root', 'select public.is_admin() a'))[0].a !== true) throw new Error('root non admin');
  await expectErr('permission denied', () => asU('alice', 'select * from admins'));
  await expectErr('FORBIDDEN', () => asU('alice', 'select * from public.admin_theme_bank()'));
  await expectErr('FORBIDDEN', () => asU('alice', 'select public.admin_maintenance()'));
});

await check('limiteur: au-delà du maximum, RATE_LIMITED; la fenêtre se renouvelle; par joueur et par clé', async () => {
  for (let i = 0; i < 3; i++) await q("select public.rate_hit($1, 'k', 3, 60)", [users.alice]);
  await expectErr('RATE_LIMITED', () => q("select public.rate_hit($1, 'k', 3, 60)", [users.alice]));
  await q("select public.rate_hit($1, 'k', 3, 60)", [users.bob]);
  await q("select public.rate_hit($1, 'autre', 3, 60)", [users.alice]);
  await q("update rate_limits set window_start = now() - interval '2 minutes' where user_id = $1 and key = 'k'", [users.alice]);
  await q("select public.rate_hit($1, 'k', 3, 60)", [users.alice]);
  await expectErr('permission denied', () => asU('alice', `select public.rate_hit('${users.bob}', 'k', 3, 60)`));
  await expectErr('permission denied', () => asU('alice', 'select * from rate_limits'));
});

await check('limiteur: un compte supprimé (jeton encore valide) reçoit NOT_AUTHENTICATED, pas une erreur de clé étrangère', async () => {
  const [{ id }] = await q('insert into auth.users default values returning id');
  await q('delete from auth.users where id = $1', [id]);
  await expectErr('NOT_AUTHENTICATED', () => as(id, "select public.impro_matchmake(4, 4, 24)"));
  await expectErr('NOT_AUTHENTICATED', () => as(id, "select public.impro_create_game('live', 'invite', null, 4, 4, 120, 60, true, false)"));
  if ((await asU('alice', 'select count(*)::int n from public.impro_my_games()')).length !== 1) throw new Error('liste de mes parties');
});

await check('thèmes: banque vide, import sans doublon, tirage dans la banque', async () => {
  if ((await q('select count(*)::int n from themes'))[0].n !== 0) throw new Error('banque non vide');
  const g = (await asU('alice', "select public.impro_create_game('live', 'invite', null, 4, 4, 120, 60, true, false) r"))[0].r;
  if (g.game.theme !== 'Sans thème') throw new Error(g.game.theme);
  const r = (await q("select public.import_theme_bank($1::jsonb, 'original') r", [JSON.stringify([
    { text: 'Le dragon du parking' }, { text: 'LE  dragon du parking !' }, { text: 'Ab' }, { text: 'Un thème à accents : été' }, { text: 'Un theme a accents ete' }])]))[0].r;
  if (r.added !== 2 || r.skipped.length !== 3) throw new Error(JSON.stringify(r));
  if (JSON.stringify(r.skipped.map((s) => s.reason)) !== '["duplicate","invalid","duplicate"]') throw new Error(JSON.stringify(r.skipped));
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    const created = (await asU('alice', `select public.impro_create_game('live', 'invite', null, 4, 4, 120, 60, true, false) r`))[0].r;
    seen.add(created.game.theme);
    await q("delete from rate_limits");
  }
  if (![...seen].every((t) => ['Le dragon du parking', 'Un thème à accents : été'].includes(t))) throw new Error([...seen].join('|'));
  if (seen.size < 2) throw new Error('le tirage ne varie pas');
  await expectErr('permission denied', () => asU('alice', "select public.import_theme_bank('[]'::jsonb)"));
  await expectErr('permission denied', () => asU('alice', 'select * from themes'));
});

await check('thèmes (administration): ajout, doublon, correction, retrait, import, recherche', async () => {
  const id = (await asU('root', "select public.admin_theme_add('Le chat astronaute', 'original', 'note') id"))[0].id;
  await expectErr('THEME_DUPLICATE', () => asU('root', "select public.admin_theme_add('LE CHAT astronaute!')"));
  await expectErr('THEME_INVALID', () => asU('root', "select public.admin_theme_add('x')"));
  await expectErr('THEME_INVALID', () => asU('root', `select public.admin_theme_add('${'y'.repeat(61)}')`));
  await expectErr('THEME_DUPLICATE', () => asU('root', `select public.admin_theme_update('${id}', 'Le dragon du parking')`));
  await asU('root', `select public.admin_theme_update('${id}', 'Le chat cosmonaute')`);
  const list = await asU('root', "select * from public.admin_theme_bank('chat')");
  if (list.length !== 1 || list[0].text !== 'Le chat cosmonaute' || Number(list[0].total) !== 1) throw new Error(JSON.stringify(list));
  const imp = (await asU('root', `select public.admin_theme_import('[{"text":"Le chat cosmonaute"},{"text":"Un nouveau thème"}]'::jsonb, 'imported') r`))[0].r;
  if (imp.added !== 1 || imp.skipped[0].reason !== 'duplicate') throw new Error(JSON.stringify(imp));
  await expectErr('INVALID_SOURCE', () => asU('root', "select public.admin_theme_import('[]'::jsonb, 'magic')"));
  await asU('root', `select public.admin_theme_remove('${id}')`);
  await expectErr('THEME_NOT_FOUND', () => asU('root', `select public.admin_theme_remove('${id}')`));
  await expectErr('THEME_NOT_FOUND', () => asU('root', `select public.admin_theme_update('${id}', 'Autre texte')`));
});

await check('notifications: seul un abonné reçoit; regroupement; silence; reprise après échec', async () => {
  await q("select enqueue_notification($1, 'impro_vote', 'g:1', '/#/game/1')", [users.alice]);
  if ((await q('select count(*)::int n from notifications'))[0].n !== 0) throw new Error('notification pour un non-abonné');
  await asU('alice', "insert into push_subscriptions(user_id, endpoint, p256dh, auth) values (auth.uid(), 'https://push.example/a', 'k', 'a')");
  await expectErr('row-level security', () => asU('alice', `insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ('${users.bob}', 'https://push.example/b', 'k', 'a')`));
  await q("select enqueue_notification($1, 'impro_vote', 'g:1', '/#/game/1', interval '0')", [users.alice]);
  await q("select enqueue_notification($1, 'impro_vote', 'g:1', '/#/game/1', interval '0')", [users.alice]);
  const rows = await q('select count, kind, payload from notifications');
  if (rows.length !== 1 || rows[0].count !== 2 || rows[0].payload.url !== '/#/game/1') throw new Error(JSON.stringify(rows));
  if ((await asU('alice', 'select * from notifications')).length !== 1) throw new Error('alice ne lit pas la sienne');
  if ((await asU('bob', 'select * from notifications')).length) throw new Error('notification d\'un autre lisible');
  await expectErr('permission denied', () => asU('alice', "update notifications set count = 99"));
  await expectErr('violates check constraint', () => q("select enqueue_notification($1, 'zzz', 'g:2', '/')", [users.alice]));
  // silence: une période qui englobe l'heure courante (Paris) bloque l'envoi
  const hour = (await q("select extract(hour from now() at time zone 'Europe/Paris')::int h"))[0].h;
  await q('update push_subscriptions set quiet_start = $1, quiet_end = $2', [hour, (hour + 1) % 24]);
  if ((await q('select * from claim_due_notifications(10)')).length) throw new Error('envoi pendant le silence');
  await q('update push_subscriptions set quiet_start = null, quiet_end = null');
  const claimed = await q('select * from claim_due_notifications(10)');
  if (claimed.length !== 1 || claimed[0].attempts !== 1 || claimed[0].endpoint !== 'https://push.example/a') throw new Error(JSON.stringify(claimed));
  if ((await q('select * from claim_due_notifications(10)')).length) throw new Error('réclamée deux fois');
  await q('select release_notification($1)', [claimed[0].notification_id]);
  await q("update notifications set send_after = now()");
  if ((await q('select * from claim_due_notifications(10)')).length !== 1) throw new Error('pas de reprise');
  for (let i = 0; i < 3; i++) { await q('select release_notification($1)', [claimed[0].notification_id]); await q('update notifications set send_after = now()'); await q('select * from claim_due_notifications(10)'); }
  await q('select release_notification($1)', [claimed[0].notification_id]);
  if ((await q('select sent_at from notifications'))[0].sent_at === null) throw new Error('plus de trois tentatives');
  await asU('alice', "delete from push_subscriptions where endpoint = 'https://push.example/a'");
  await q("select enqueue_notification($1, 'impro_vote', 'g:3', '/#/game/3')", [users.alice]);
  if ((await q("select count(*)::int n from notifications where group_key = 'g:3'"))[0].n !== 0) throw new Error('notification après désabonnement');
  for (const f of ['claim_due_notifications(10)', "release_notification('00000000-0000-4000-8000-000000000003')", "enqueue_notification('00000000-0000-4000-8000-000000000003', 'impro_vote', 'x', '/')"]) {
    await expectErr('permission denied', () => asU('alice', `select public.${f}`));
  }
});

await check('heures de silence: période simple, période à cheval sur minuit, vide', async () => {
  const at = (h) => `timestamptz '2025-01-15 ${String(h).padStart(2, '0')}:30:00+01'`;
  const quiet = async (s, e, h) => (await q(`select in_quiet_hours(${s}::smallint, ${e}::smallint, ${at(h)}) r`))[0].r;
  if (!(await quiet(22, 7, 23)) || !(await quiet(22, 7, 3)) || (await quiet(22, 7, 12))) throw new Error('minuit');
  if (!(await quiet(9, 17, 10)) || (await quiet(9, 17, 17))) throw new Error('journée');
  if (await quiet('null', 'null', 3) || await quiet(5, 5, 5)) throw new Error('vide');
});

await check('file de suppression: réservation exclusive, reprise après 10 minutes, 10 tentatives au plus', async () => {
  await q("insert into storage_deletions(bucket, path, reason) values ('impro', 'a/1.png', 'expiry'), ('impro', 'a/2.png', 'expiry')");
  const first = await q('select * from claim_storage_deletions(1)');
  const second = await q('select * from claim_storage_deletions(5)');
  if (first.length !== 1 || second.length !== 1 || first[0].id === second[0].id) throw new Error('réservation partagée');
  if ((await q('select * from claim_storage_deletions(5)')).length) throw new Error('réclamée deux fois');
  await q("update storage_deletions set claimed_at = now() - interval '11 minutes'");
  if ((await q('select * from claim_storage_deletions(5)')).length !== 2) throw new Error('pas de reprise');
  await q('select fail_storage_deletion($1, $2)', [first[0].id, 'boom']);
  if ((await q('select last_error from storage_deletions where id = $1', [first[0].id]))[0].last_error !== 'boom') throw new Error('erreur non journalisée');
  await q('update storage_deletions set attempts = 10, claimed_at = null');
  if ((await q('select * from claim_storage_deletions(5)')).length) throw new Error('plus de 10 tentatives');
  if ((await q('select complete_storage_deletions($1)', [[first[0].id]]))[0].complete_storage_deletions !== 1) throw new Error('complete');
  if ((await q('select complete_storage_deletions($1)', [[first[0].id]]))[0].complete_storage_deletions !== 0) throw new Error('complete non idempotent');
  await expectErr('permission denied', () => asU('alice', 'select * from claim_storage_deletions(5)'));
  await expectErr('permission denied', () => asU('alice', 'select * from storage_deletions'));
});

await check('maintenance (administrateur): état de la purge, de la file et du journal', async () => {
  const m = (await asU('root', 'select public.admin_maintenance() m'))[0].m;
  if (m.purge_armed !== false || m.files_pending !== 1 || typeof m.games_active !== 'number') throw new Error(JSON.stringify(m));
  await q('select enable_expiry_purge(true)');
  if ((await asU('root', 'select public.admin_maintenance() m'))[0].m.purge_armed !== true) throw new Error('armement non vu');
  await q("insert into purge_log(kind, status, details) values ('expiry', 'ok', '{\"files_queued\": 2}')");
  const log = await asU('root', 'select * from public.admin_purge_log(10)');
  if (log.length !== 1 || log[0].kind !== 'expiry') throw new Error(JSON.stringify(log));
  await expectErr('permission denied', () => asU('alice', 'select * from purge_log'));
  await expectErr('permission denied', () => asU('alice', 'select * from purge_state'));
});

await check('planification: cinq tâches, idempotente, arguments validés, retrait complet', async () => {
  await expectErr('INVALID_SCHEDULE_ARGS', () => q("select schedule_jobs('http://x', 's')"));
  await expectErr('INVALID_SCHEDULE_ARGS', () => q("select schedule_jobs('https://x.example', '')"));
  await q("select schedule_jobs('https://ref.supabase.co/functions/v1/', 'secret-de-test')");
  await q("select schedule_jobs('https://ref.supabase.co/functions/v1', 'secret-de-test')");
  const jobs = await q('select jobname, command from cron.job order by 1');
  if (jobs.map((j) => j.jobname).join() !== 'impro-advance,impro-dispatch,impro-lifecycle,impro-orphans,impro-storage') throw new Error(jobs.map((j) => j.jobname).join());
  if (!jobs.find((j) => j.jobname === 'impro-dispatch').command.includes("'https://ref.supabase.co/functions/v1/dispatch'")) throw new Error('URL dispatch');
  if (!jobs.find((j) => j.jobname === 'impro-storage').command.includes("'https://ref.supabase.co/functions/v1/purge'")) throw new Error('URL purge');
  await q('select unschedule_jobs()');
  await q('select unschedule_jobs()');
  if ((await q('select count(*)::int n from cron.job'))[0].n !== 0) throw new Error('tâches restantes');
});

await check('droits: seules les fonctions publiques sont appelables par un joueur; rien par anon', async () => {
  const rows = await q(`select p.proname, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`);
  const publicFns = new Set(['is_admin', 'ensure_profile', 'admin_theme_bank', 'admin_theme_add', 'admin_theme_import', 'admin_theme_update', 'admin_theme_remove',
    'admin_purge_log', 'admin_maintenance', 'impro_rules', 'impro_create_game', 'impro_update_config', 'impro_peek_invite', 'impro_join', 'impro_leave',
    'impro_start', 'impro_cancel', 'impro_host_step', 'impro_host_timer', 'impro_host_rules', 'impro_submit_proposal', 'impro_vote', 'impro_get_game', 'impro_poll',
    'impro_display_join', 'impro_get_display', 'impro_my_games', 'impro_matchmake', 'impro_can_upload', 'impro_can_read_file']);
  const bad = rows.filter((r) => r.anon || (r.auth && !publicFns.has(r.proname)) || (!r.auth && publicFns.has(r.proname))).map((r) => r.proname);
  if (bad.length) throw new Error(bad.join(','));
  const unpinned = (await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')`)).map((r) => r.proname);
  if (unpinned.length) throw new Error(`search_path non figé: ${unpinned.join(',')}`);
});

await check('graine: supabase/seed.sql charge toute la banque, sans rejet, et se relance sans doublon', async () => {
  const { readFileSync } = await import('node:fs');
  const seed = readFileSync(new URL('../supabase/seed.sql', import.meta.url), 'utf8');
  const expected = JSON.parse(readFileSync(new URL('../supabase/themes.json', import.meta.url), 'utf8')).themes.length;
  await q('delete from themes');
  await db.exec(seed);
  const n = (await q('select count(*)::int n from themes'))[0].n;
  if (n !== expected) throw new Error(`${n} thèmes chargés sur ${expected}`);
  await db.exec(seed);
  if ((await q('select count(*)::int n from themes'))[0].n !== expected) throw new Error('doublons à la relance');
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} PASS / ${failed} FAIL`);
await close();
process.exit(failed ? 1 : 0);

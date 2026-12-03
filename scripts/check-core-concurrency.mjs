// Recette de concurrence réelle de la base commune (limiteur d'appels, file de suppression des fichiers, file de
// notifications): plusieurs connexions PostgreSQL indépendantes, comme PostgREST et les Edge Functions.
//
// À lancer UNIQUEMENT sur une base de TEST jetable où les migrations de supabase/migrations sont appliquées
// (npm run db:pg-bootstrap). Ce script ne lit jamais .env.local:
//   SURVIVOR_TEST_DB_URL=postgres://... SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test node scripts/check-core-concurrency.mjs
// Il crée des utilisateurs factices dans auth.users et des lignes de test, supprimés à la fin.
import pg from 'pg';

const url = process.env.SURVIVOR_TEST_DB_URL;
if (!url || process.env.SURVIVOR_TEST_DB_CONFIRM !== 'oui-cest-une-base-de-test') {
  console.log('Refus: définir SURVIVOR_TEST_DB_URL (base de test) et SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test. Rien n\'a été exécuté.');
  process.exit(2);
}
const ROUNDS = Number(process.env.ROUNDS ?? 10);
const pool = new pg.Pool({ connectionString: url, max: 16 });
const users = [];
const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); };
const settled = (list) => Promise.allSettled(list);
const errors = (res) => res.filter((r) => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason));

async function newUser() {
  const id = crypto.randomUUID();
  await pool.query("insert into auth.users (id, aud, role, instance_id) values ($1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')", [id]);
  users.push(id);
  return id;
}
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
// Fonction réservée au serveur (service_role): connexion dédiée, rôle service_role.
async function asService(sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role service_role');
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
const count = async (sql, params) => (await pool.query(sql, params)).rows[0].n;

try {
  for (let i = 0; i < ROUNDS; i++) {
    // Limiteur: 12 appels simultanés pour un maximum de 5 => exactement 5 réussissent, jamais plus.
    const u = await newUser();
    const hits = await settled(Array.from({ length: 12 }, () => pool.query("select public.rate_hit($1, 'conc', 5, 3600)", [u])));
    const ok = hits.filter((h) => h.status === 'fulfilled').length;
    check(ok === 5, `#${i} limiteur: ${ok} appels acceptés sur 12 (5 attendus)`);
    check(errors(hits).every((e) => e.includes('RATE_LIMITED')), `#${i} limiteur: erreur inattendue ${errors(hits).find((e) => !e.includes('RATE_LIMITED'))}`);

    // File de suppression: 40 fichiers, 6 réservations simultanées de 10 => aucun fichier pris deux fois, aucun oublié.
    const tag = crypto.randomUUID();
    await pool.query("insert into storage_deletions(bucket, path, reason) select 'impro', $1 || '/' || g || '.png', 'expiry' from generate_series(1, 40) g", [tag]);
    const claims = await settled(Array.from({ length: 6 }, () => asService('select * from public.claim_storage_deletions(10)')));
    const ids = claims.filter((c) => c.status === 'fulfilled').flatMap((c) => c.value.filter((r) => r.path.startsWith(tag)).map((r) => r.id));
    check(errors(claims).length === 0, `#${i} réservations: ${errors(claims)[0]}`);
    check(new Set(ids).size === ids.length, `#${i} fichier réservé deux fois (${ids.length - new Set(ids).size} doublons)`);
    const left = await asService('select * from public.claim_storage_deletions(500)');
    const all = new Set([...ids, ...left.filter((r) => r.path.startsWith(tag)).map((r) => r.id)]);
    check(all.size === 40, `#${i} ${all.size}/40 fichiers réservés au total`);
    const done = await asService('select public.complete_storage_deletions($1) n', [[...all]]);
    check(done[0].n === 40, `#${i} confirmation: ${done[0].n}/40`);
    const twice = await settled(Array.from({ length: 4 }, () => asService('select public.complete_storage_deletions($1) n', [[...all]])));
    check(twice.every((t) => t.status === 'fulfilled' && t.value[0].n === 0), `#${i} confirmation non idempotente`);

    // Notifications: 30 notifications dues, 5 envoyeurs simultanés => aucune envoyée deux fois.
    const nu = await newUser();
    await pool.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')", [nu, `https://push.example/${nu}`]);
    await pool.query("insert into notifications(user_id, kind, group_key, payload, send_after) select $1, 'impro_vote', 'g:' || g, '{}', now() - interval '1 minute' from generate_series(1, 30) g", [nu]);
    const mine = new Set((await pool.query('select id from notifications where user_id = $1', [nu])).rows.map((r) => r.id));
    const sends = await settled(Array.from({ length: 5 }, () => asService('select * from public.claim_due_notifications(10)')));
    const nids = sends.filter((s) => s.status === 'fulfilled').flatMap((s) => s.value.map((r) => r.notification_id)).filter((id) => mine.has(id));
    check(errors(sends).length === 0, `#${i} envoi: ${errors(sends)[0]}`);
    check(new Set(nids).size === nids.length, `#${i} notification envoyée deux fois`);
    const rest = (await asService('select * from public.claim_due_notifications(100)')).filter((r) => mine.has(r.notification_id));
    check(nids.length + rest.length === 30, `#${i} ${nids.length + rest.length}/30 notifications envoyées`);

    // Mise en file simultanée du même événement pour le même joueur: une seule ligne, compteur exact.
    const nq = await newUser();
    await pool.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')", [nq, `https://push.example/${nq}`]);
    const queued = await settled(Array.from({ length: 8 }, () => pool.query("select public.enqueue_notification($1, 'impro_draw', 'g:same', '/#/game/x', interval '0')", [nq])));
    check(errors(queued).length === 0, `#${i} mise en file: ${errors(queued)[0]}`);
    const rows = (await pool.query("select count from notifications where user_id = $1 and group_key = 'g:same'", [nq])).rows;
    check(rows.length === 1 && rows[0].count === 8, `#${i} regroupement: ${JSON.stringify(rows)}`);
  }
} finally {
  await pool.query("delete from storage_deletions where reason = 'expiry' and bucket = 'impro' and path ~ '^[0-9a-f-]{36}/[0-9]+\\.png$'").catch(() => undefined);
  await pool.query('delete from auth.users where id = any($1::uuid[])', [users]).catch(() => undefined);
  await pool.end();
}
if (failures.length) {
  console.log(`ÉCHEC (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`OK: ${ROUNDS} rondes (limiteur, file de fichiers, file de notifications, regroupement) sans doublon ni perte.`);

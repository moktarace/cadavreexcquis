// Faux Supabase pour les tests de bout en bout: HTTP (auth anonyme, RPC PostgREST, profils, Storage) devant le vrai SQL des migrations (PGlite).
// Ce n'est PAS Supabase: pas de vrai GoTrue, de vrai PostgREST ni de vrai Storage. Il sert à jouer le vrai moteur depuis de vrais navigateurs.
import { createServer } from 'node:http';
import { boot } from './sql-harness.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (sub) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 })}.x`;
const subOf = (req) => {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
  try { return m ? JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString()).sub ?? null : null; } catch { return null; }
};
// Fonctions qui renvoient plusieurs lignes: `setof jsonb` (une valeur par ligne) ou `table` (objets de colonnes), comme PostgREST.
const SET_RETURNING = new Set(['impro_my_games', 'admin_theme_bank', 'admin_purge_log']);
const TABLE_RETURNING = new Set(['admin_theme_bank', 'admin_purge_log']);

export async function startFakeSupabase(port = 54321) {
  const { db } = await boot([]);
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => undefined); return run; };
  const files = new Map();
  const tokens = new Map();
  const log = [];

  const asUser = (uid, sql, params = []) => serial(async () => {
    await db.exec(`select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); set role ${uid ? 'authenticated' : 'anon'}`);
    try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
  });

  const server = createServer(async (req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': '*' };
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { ...cors, 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, `http://localhost:${port}`);
    const uid = subOf(req);
    log.push(`${req.method} ${url.pathname}`);
    try {
      if (url.pathname === '/auth/v1/signup') {
        const [{ id }] = await serial(async () => (await db.query('insert into auth.users default values returning id')).rows);
        const user = { id, aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
        return send(200, { access_token: jwt(id), token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: `r-${id}`, user });
      }
      const rpc = /^\/rest\/v1\/rpc\/([a-z_0-9]+)$/.exec(url.pathname);
      if (rpc) {
        const args = raw.length ? JSON.parse(raw.toString()) : {};
        const names = Object.keys(args);
        const call = `public.${rpc[1]}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`;
        try {
          const rows = await asUser(uid, SET_RETURNING.has(rpc[1]) ? `select * from ${call}` : `select ${call} as r`, names.map((n) => args[n]));
          return send(200, TABLE_RETURNING.has(rpc[1]) ? rows : SET_RETURNING.has(rpc[1]) ? rows.map((r) => Object.values(r)[0]) : rows[0].r);
        } catch (e) {
          return send(400, { code: 'P0001', message: String(e.message), details: null, hint: null });
        }
      }
      if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
        // Comme GoTrue: un jeton valide dont le compte n'existe plus (base réinitialisée) est refusé.
        const rows = uid ? await serial(async () => (await db.query('select id from auth.users where id = $1', [uid])).rows) : [];
        if (!rows.length) return send(403, { code: 403, error_code: 'user_not_found', msg: 'User from sub claim in JWT does not exist' });
        return send(200, { id: uid, aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() });
      }
      if (url.pathname === '/rest/v1/profiles') {
        const id = /^eq\.(.+)$/.exec(url.searchParams.get('id') ?? '')?.[1];
        if (!id || id !== uid) return send(403, { message: 'row-level security' });
        if (req.method === 'GET') {
          const rows = await serial(async () => (await db.query('select nickname from profiles where id = $1', [id])).rows);
          return send(200, rows);
        }
        if (req.method === 'PATCH') {
          await serial(() => db.query('update profiles set nickname = $1 where id = $2', [JSON.parse(raw.toString()).nickname, id]));
          return send(204, '', 'text/plain');
        }
      }
      const up = /^\/storage\/v1\/object\/(impro)\/(.+)$/.exec(url.pathname);
      if (up && req.method === 'POST') {
        const [, bucket, path] = up;
        const name = decodeURIComponent(path);
        try {
          await asUser(uid, 'insert into storage.objects(bucket_id, name, owner, metadata) values ($1, $2, $3, $4)', [bucket, name, uid, JSON.stringify({ size: raw.length, mimetype: req.headers['content-type'] })]);
        } catch (e) {
          return send(/duplicate|unique/i.test(e.message) ? 409 : 403, { statusCode: /duplicate|unique/i.test(e.message) ? '409' : '403', error: 'Unauthorized', message: /duplicate/i.test(e.message) ? 'The resource already exists' : 'new row violates row-level security policy' });
        }
        files.set(`${bucket}/${name}`, raw);
        return send(200, { Key: `${bucket}/${name}`, Id: name });
      }
      const sign = /^\/storage\/v1\/object\/sign\/(impro)$/.exec(url.pathname);
      if (sign && req.method === 'POST') {
        const { paths } = JSON.parse(raw.toString());
        const out = [];
        for (const p of paths) {
          const rows = await asUser(uid, 'select 1 from storage.objects where bucket_id = $1 and name = $2', [sign[1], p]);
          if (!rows.length || !files.has(`${sign[1]}/${p}`)) { out.push({ error: 'Object not found', path: p, signedURL: null }); continue; }
          const t = crypto.randomUUID();
          tokens.set(t, `${sign[1]}/${p}`);
          out.push({ error: null, path: p, signedURL: `/object/sign/${sign[1]}/${p}?token=${t}` });
        }
        return send(200, out);
      }
      const get = /^\/storage\/v1\/object\/sign\/(impro)\/(.+)$/.exec(url.pathname);
      if (get && req.method === 'GET') {
        const key = tokens.get(url.searchParams.get('token') ?? '');
        const body = key && key === `${get[1]}/${decodeURIComponent(get[2])}` ? files.get(key) : null;
        if (!body) return send(400, { message: 'invalid token' });
        res.writeHead(200, { ...cors, 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      return send(404, { message: `non géré: ${req.method} ${url.pathname}` });
    } catch (e) {
      return send(500, { message: String(e.stack ?? e) });
    }
  });
  await new Promise((r) => server.listen(port, r));
  // Équivalent de l'Edge Function `purge`: réclame la file, retire les fichiers du faux Storage, confirme.
  const drain = () => serial(async () => {
    const rows = (await db.query('select * from claim_storage_deletions(500)')).rows;
    for (const r of rows) {
      files.delete(`${r.bucket}/${r.path}`);
      await db.query('delete from storage.objects where bucket_id = $1 and name = $2', [r.bucket, r.path]);
    }
    if (rows.length) await db.query('select complete_storage_deletions($1)', [rows.map((r) => r.id)]);
    return rows.length;
  });
  // Accès direct des tests à la base: placé dans la même file que les requêtes HTTP, pour ne jamais croiser un changement de rôle en cours.
  const direct = { query: (...args) => serial(() => db.query(...args)), exec: (...args) => serial(() => db.exec(...args)), as: asUser };
  return { db: direct, server, log, files, drain, close: () => new Promise((r) => server.close(r)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakeSupabase(Number(process.env.PORT ?? 54321));
  console.log('Faux Supabase (PGlite) sur le port', process.env.PORT ?? 54321);
}

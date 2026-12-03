import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

/** Base PGlite avec toutes les migrations, un faux schéma auth/storage et les helpers de test (identité, erreurs attendues). */
export async function boot(userNames) {
  const dir = new URL('../supabase/migrations', import.meta.url).pathname;
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key default gen_random_uuid());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now(), metadata jsonb);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
    grant usage on schema auth, storage to authenticated, anon;
  `);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try { await db.exec(readFileSync(`${dir}/${f}`, 'utf8').replace('create extension if not exists pgcrypto;', '')); }
    catch (e) { console.log(`MIGRATION ${f} ERROR:`, e.message); process.exit(1); }
  }
  // Équivalent des privilèges par défaut de Supabase
  await db.exec(`
    grant usage on schema public to anon, authenticated, service_role;
    grant all on all tables in schema public to authenticated, service_role;
    grant select on all tables in schema public to anon;
    grant all on all functions in schema public to service_role;
    grant select, insert, update, delete on storage.objects to authenticated;
  `);
  const results = [];
  const check = async (name, fn) => { try { await fn(); results.push(`PASS ${name}`); } catch (e) { results.push(`FAIL ${name}: ${e.message}`); } };
  const expectErr = async (code, fn) => {
    try { await fn(); } catch (e) { if (String(e.message).includes(code)) return; throw new Error(`attendu ${code}, reçu ${e.message}`); }
    throw new Error(`attendu ${code}, aucune erreur`);
  };
  // Exécute une requête avec l'identité d'un utilisateur (rôle authenticated) ou anon.
  const as = async (uid, sql, params) => {
    await db.exec(`select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); set role ${uid ? 'authenticated' : 'anon'}`);
    try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
  };
  const users = {};
  for (const n of userNames) {
    const [{ id }] = (await db.query('insert into auth.users default values returning id')).rows;
    users[n] = id;
  }
  return { db, as, check, expectErr, results, users };
}

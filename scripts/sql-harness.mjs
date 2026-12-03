import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';

/** Schémas minimaux que Supabase fournit (rôles, auth, storage): ni GoTrue ni Storage réels. */
export const SHIM_SQL = `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  create schema auth;
  create table auth.users(id uuid primary key default gen_random_uuid(), aud text, role text, instance_id uuid, is_anonymous boolean default false);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets(id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now(), metadata jsonb);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
  grant usage on schema auth, storage to authenticated, anon;
  -- Privilèges par défaut de Supabase: tout objet créé dans public est ouvert à anon, authenticated et service_role.
  -- Ce sont donc les REVOKE et les politiques RLS des migrations qui ferment l'accès (comme en production).
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  -- pg_cron: simple journal des tâches planifiées (la planification réelle n'est pas exécutée).
  create schema cron;
  create table cron.job(jobname text primary key, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
    insert into cron.job values (n, s, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning 1::bigint $$;
  create function cron.unschedule(n text) returns boolean language plpgsql as $$
    begin delete from cron.job where jobname = n; if not found then raise exception 'could not find job'; end if; return true; end $$;
`;

/** Équivalent des privilèges par défaut de Supabase, appliqué après les migrations. */
export const GRANTS_SQL = `
  grant select, insert, update, delete on storage.objects to authenticated;
`;

/** Migrations à appliquer dans l'ordre. */
export const migrationFiles = () => readdirSync(new URL('../supabase/migrations', import.meta.url).pathname).filter((f) => f.endsWith('.sql')).sort();

/**
 * PGlite par défaut. Avec CHECK_PG_URL (+ SURVIVOR_TEST_DB_CONFIRM) les mêmes contrôles tournent sur un vrai PostgreSQL de TEST:
 * une base jetable `chk_<horodatage>` est créée sur ce serveur puis supprimée (une seule connexion: la concurrence est testée ailleurs).
 */
async function openDb() {
  const admin = process.env.CHECK_PG_URL;
  if (!admin) return { db: new PGlite(), close: async () => {} };
  if (process.env.SURVIVOR_TEST_DB_CONFIRM !== 'oui-cest-une-base-de-test') {
    console.log('Refus: CHECK_PG_URL exige SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test (serveur de test jetable).');
    process.exit(2);
  }
  const name = `chk_${Date.now()}`;
  const a = new pg.Client({ connectionString: admin });
  await a.connect();
  await a.query(`create database ${name}`);
  const u = new URL(admin);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  return {
    db: { exec: (sql) => c.query(sql), query: (sql, params) => c.query(sql, params) },
    close: async () => { await c.end(); await a.query(`drop database ${name} with (force)`); await a.end(); },
  };
}

/** Base PGlite avec toutes les migrations, un faux schéma auth/storage et les helpers de test (identité, erreurs attendues). */
export async function boot(userNames) {
  const dir = new URL('../supabase/migrations', import.meta.url).pathname;
  const { db, close } = await openDb();
  await db.exec(SHIM_SQL);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try { await db.exec(readFileSync(`${dir}/${f}`, 'utf8').replace('create extension if not exists pgcrypto;', '')); }
    catch (e) { console.log(`MIGRATION ${f} ERROR:`, e.message); process.exit(1); }
  }
  await db.exec(GRANTS_SQL);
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
  return { db, as, check, expectErr, results, users, close };
}

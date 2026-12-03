// Prépare une base PostgreSQL de TEST jetable (réelle, avec plusieurs connexions) pour les recettes de concurrence:
// schémas minimaux de Supabase (rôles, auth, storage) puis toutes les migrations. Ce n'est PAS Supabase.
//   SURVIVOR_TEST_DB_URL=postgres://… SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test node scripts/pg-bootstrap.mjs
// Refuse de s'exécuter sans confirmation; ne lit jamais .env.local; à n'utiliser que sur une base vide.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { GRANTS_SQL, SHIM_SQL, migrationFiles } from './sql-harness.mjs';

const url = process.env.SURVIVOR_TEST_DB_URL;
if (!url || process.env.SURVIVOR_TEST_DB_CONFIRM !== 'oui-cest-une-base-de-test') {
  console.log('Refus: définir SURVIVOR_TEST_DB_URL (base de test vide) et SURVIVOR_TEST_DB_CONFIRM=oui-cest-une-base-de-test. Rien n\'a été exécuté.');
  process.exit(2);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
const has = (await client.query("select to_regclass('public.profiles') is not null as x")).rows[0].x;
if (has) {
  console.log('Refus: la base contient déjà des tables (profiles). Utiliser une base vide.');
  process.exit(2);
}
await client.query(SHIM_SQL);
const dir = new URL('../supabase/migrations/', import.meta.url);
for (const f of migrationFiles()) {
  try { await client.query(readFileSync(new URL(f, dir), 'utf8').replace('create extension if not exists pgcrypto;', '')); }
  catch (e) { console.log(`MIGRATION ${f} ERREUR: ${e.message}`); process.exit(1); }
}
await client.query(GRANTS_SQL);
await client.end();
console.log(`OK: ${migrationFiles().length} migrations appliquées sur la base de test.`);

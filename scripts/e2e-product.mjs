// Cases Impro, produit complet dans un navigateur réel (Chromium ou WebKit): accueil, navigation, anciens liens,
// reprise après une base réinitialisée (session devenue invalide), administration. Vraie application (Vite), vrai SQL des
// migrations derrière le FAUX Supabase de scripts/e2e-server.mjs (ce n'est ni GoTrue, ni PostgREST, ni un vrai Supabase).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-product.mjs
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-product';
const PORT = 5196;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const FAKE_PORT = Number(process.env.FAKE_PORT ?? 54323);
const fake = await startFakeSupabase(FAKE_PORT);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: `http://localhost:${FAKE_PORT}`, VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
const T = { timeout: 20_000 };
const seen = (text) => page.getByText(text, { exact: false }).first().waitFor(T);
const body = () => page.locator('body').innerText();
const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]}`);
    await shot(`echec-${results.length}`).catch(() => undefined);
  }
};
const signups = () => fake.log.filter((l) => l === 'POST /auth/v1/signup').length;
const profiles = async () => (await fake.db.query('select id, nickname from profiles order by created_at')).rows;

await step('accueil: la promesse, les trois entrées, les actions rapides, aucune trace des anciens jeux', async () => {
  await page.goto(BASE);
  await seen('CASES IMPRO');
  await seen('Dessine. Improvise. Recommence.');
  for (const name of ['Jouer', 'Mes parties', 'Réglages']) await page.getByRole('link', { name }).first().waitFor(T);
  for (const name of ['Jouer en Solo', 'Ouvrir une salle Multi', 'Rejoindre des amis']) await page.getByRole('button', { name }).waitFor(T);
  const text = await body();
  const old = text.match(/cadavre|survivor|tampon|encre|récompense|succès|laboratoire|boutique|arbitre/i);
  if (old) throw new Error(`mention d'un ancien produit: ${old[0]}`);
  if ((await page.title()) !== 'Cases Impro') throw new Error(`titre: ${await page.title()}`);
  await shot('01-accueil');
});

await step('navigation: Mes parties (vide) et Réglages (pseudonyme, notifications, installation)', async () => {
  await page.getByRole('link', { name: 'Mes parties' }).click();
  await seen('Aucune partie pour l’instant');
  await page.getByRole('link', { name: 'Réglages' }).click();
  await seen('Pseudonyme');
  await seen('Notifications');
  await seen('Installation');
  if (/cadavre/i.test(await body())) throw new Error('ancien nom visible');
  await shot('02-reglages');
});

await step('anciens liens: Cases Impro redirigé, Survivor et jeu classique expliqués, jamais une page vide', async () => {
  await page.goto(`${BASE}#/lab/cases-impro`);
  await page.waitForURL(/#\/$/, T);
  await seen('Dessine. Improvise. Recommence.');
  for (const [hash, text] of [
    ['#/play', 'ancienne version'], ['#/case/abc', 'ancienne version'], ['#/mine', 'ancienne version'],
    ['#/lab/survivor', 'ancienne version'], ['#/lab/survivor/invite/abc123', 'Cette invitation n’est plus valable'],
  ]) {
    await page.goto(`${BASE}${hash}`);
    await seen(text);
    await page.getByRole('link', { name: 'Ouvrir Cases Impro' }).waitFor(T);
  }
  await shot('03-ancien-lien');
  await page.getByRole('link', { name: 'Ouvrir Cases Impro' }).click();
  await seen('Dessine. Improvise. Recommence.');
  await page.goto(`${BASE}#/inconnu/x`);
  await seen('Dessine. Improvise. Recommence.');
});

await step('ancienne invitation Cases Impro (base remise à zéro): message clair, pas de blocage', async () => {
  await page.goto(`${BASE}#/lab/cases-impro/join/${'ab12'.repeat(16)}`);
  await page.waitForURL(/#\/join\//, T);
  await seen('remise à zéro');
  await page.getByRole('link', { name: 'Retour' }).waitFor(T);
  await page.goto(`${BASE}#/game/${crypto.randomUUID()}`);
  await seen('remise à zéro');
});

await step('base réinitialisée, application rechargée: nouvelle session et nouveau profil, sans boucle ni page blanche', async () => {
  await page.goto(`${BASE}#/settings`);
  await seen('Pseudonyme');
  const before = await profiles();
  const signupsBefore = signups();
  if (before.length < 1) throw new Error('aucun profil');
  // Remise à zéro côté serveur: plus aucun compte ni profil, mais le navigateur garde son ancienne session.
  await fake.db.query('delete from auth.users');
  await page.reload();
  await seen('Pseudonyme');
  await page.waitForFunction(() => /Joueur \w{4}/.test(document.querySelector('input.toy-input')?.value ?? ''), null, T);
  const after = await profiles();
  if (after.length !== 1 || before.some((b) => b.id === after[0].id)) throw new Error('profil non recréé');
  const created = signups() - signupsBefore;
  if (created !== 1) throw new Error(`${created} comptes créés (1 attendu, pas de boucle)`);
  await page.goto(`${BASE}#/`);
  await seen('Ensemble, case après case.');
  await shot('04-apres-reinitialisation');
});

await step('base réinitialisée pendant que l\'application est ouverte: l\'action suivante repart sur un compte neuf', async () => {
  await page.goto(BASE);
  await seen('Ensemble, case après case.');
  const signupsBefore = signups();
  await fake.db.query('delete from auth.users');
  await page.getByRole('button', { name: 'Ouvrir une salle Multi' }).click();
  await page.getByRole('button', { name: 'Créer la salle', exact: true }).click();
  await page.waitForURL(/#\/host\//, T);
  const gamesCount = (await fake.db.query('select count(*)::int n from impro_games')).rows[0].n;
  if (gamesCount !== 1) throw new Error(`${gamesCount} parties`);
  if (signups() - signupsBefore !== 1) throw new Error(`${signups() - signupsBefore} comptes créés`);
  await shot('05-reprise-en-cours');
});

await step('Multi asynchrone masqué par défaut: absent de l\'accueil et de Mes parties, mais un lien direct vers une partie existante fonctionne encore', async () => {
  // Une partie asynchrone déjà en base (créée par un autre joueur) et ouverte depuis son lien direct.
  const [{ id: owner }] = (await fake.db.query('select id from profiles limit 1')).rows;
  const g = (await fake.db.as(owner, "select public.impro_create_game('async', 'invite', 'Thème caché', 4, 3, null, null, true, false) r"))[0].r;
  await page.goto(`${BASE}#/`);
  await seen('Ensemble, case après case.');
  for (const name of ['Jouer en Multi asynchrone', 'Partie privée entre amis']) if (await page.getByRole('button', { name }).count()) throw new Error(`« ${name} » visible`);
  if ((await body()).match(/asynchrone|discord/i)) throw new Error('mention publique du Multi asynchrone ou de Discord');
  await page.goto(`${BASE}#/game/${g.game.id}`);
  await seen('On attend les dessinateurs');
  await seen('Thème caché');
  await shot('05b-lien-direct-async');
});

await step('administration: refusée à un joueur, banque de thèmes et maintenance pour un administrateur', async () => {
  await page.goto(`${BASE}#/admin`);
  await seen('Cette page n’existe pas');
  const [{ id }] = (await fake.db.query('select id from profiles limit 1')).rows;
  await fake.db.query('select grant_admin($1)', [id]);
  await page.goto(`${BASE}#/settings`);
  await page.getByRole('link', { name: 'Administration' }).click();
  await seen('Ajouter un thème');
  await page.getByLabel('Ajouter un thème').fill('Le sous-marin vexé');
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await seen('Thème ajouté');
  await seen('Le sous-marin vexé');
  if ((await fake.db.query("select count(*)::int n from themes where text = 'Le sous-marin vexé'")).rows[0].n !== 1) throw new Error('thème absent de la base');
  await shot('06-admin-themes');
  await page.getByRole('tab', { name: 'Maintenance' }).click();
  await seen('NON armée');
  await fake.db.query('select enable_expiry_purge(true)');
  await page.getByRole('button', { name: 'Actualiser' }).click();
  await seen('Armée');
  await shot('07-admin-maintenance');
});

await step('aucune erreur de page, aucun contact avec un vrai Supabase', async () => {
  if (pageErrors.length) throw new Error(pageErrors.slice(0, 2).join(' | '));
  if (fake.log.some((l) => /supabase\.co/.test(l))) throw new Error('requête vers un vrai Supabase');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

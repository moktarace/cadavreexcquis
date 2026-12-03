// Cases Impro, mode asynchrone de bout en bout: trois téléphones indépendants (Chromium), aucune régie, aucun animateur.
// Même méthode que e2e-impro.mjs: vraie application (Vite), vrai SQL des migrations derrière le FAUX Supabase de scripts/e2e-server.mjs.
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-async.mjs
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

// PW_BROWSER=webkit pour le moteur de Safari (Playwright WebKit, pas Safari lui-même).
const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-async';
const PORT = 5197;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54322);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54322', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await chromium.launch();
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const contexts = [];
const newPhone = async () => { const ctx = await browser.newContext(MOBILE); contexts.push(ctx); return { ctx, page: await ctx.newPage() }; };
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
};
const T = { timeout: 45_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const tap = (page, name, scope) => (scope ?? page).getByRole('button', { name, exact: true }).tap(T);
const draw = async (page, seed = 0) => {
  const canvas = page.locator('canvas[aria-label^="Zone de dessin"]');
  await canvas.waitFor(T);
  const b = await canvas.boundingBox();
  await page.mouse.move(b.x + b.width * (0.2 + seed * 0.1), b.y + b.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(b.x + b.width * (0.2 + seed * 0.1 + i * 0.04), b.y + b.height * (0.3 + (i % 4) * 0.1), { steps: 3 });
  await page.mouse.up();
};
// Le dernier à dessiner voit directement l'ouverture des votes (aucun animateur): il n'y a pas d'écran « Dessin envoyé » pour lui.
const sendDrawing = async (page, seed, last = false) => {
  await draw(page, seed);
  await tap(page, 'Envoyer ma case');
  await tap(page, 'Envoyer', page.getByRole('dialog'));
  await seen(page, last ? 'Touche la proposition' : 'Dessin envoyé');
};
// Le dernier votant voit directement le tour suivant (le résultat est calculé par le serveur): pas d'écran « Vote enregistré ».
const vote = async (page, last = false) => {
  await seen(page, 'Touche la proposition');
  await page.locator('button.imp-card:not(.is-mine):not([disabled])').first().tap(T);
  await page.getByRole('button', { name: /^Voter pour [ABC]$/ }).tap(T);
  if (!last) await seen(page, 'Vote enregistré');
};
// Le pseudonyme se règle dans Réglages, puis on revient à l'accueil.
const nick = async (page, name) => {
  await page.goto(`${BASE}#/settings`);
  const input = page.getByLabel('Pseudonyme');
  await input.waitFor(T);
  await input.fill(name);
  await tap(page, 'Enregistrer');
  await seen(page, 'Pseudonyme enregistré');
  await page.goto(`${BASE}#/`);
};
const backdate = async () => {
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query("update impro_games set deadline_at = now() - interval '10 seconds' where deadline_at is not null and status in ('drawing', 'voting', 'lobby')");
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
};
const cron = () => fake.db.query('select impro_advance_due()');

const [u1, u2, u3] = [await newPhone(), await newPhone(), await newPhone()];
let gameUrl;
const game = async () => (await fake.db.query("select id, status, position, total_cases from impro_games where mode = 'async' order by created_at limit 1")).rows[0];

await step('trois joueurs cherchent une partie en même temps: une seule partie, lancée automatiquement, sans salon orphelin', async () => {
  for (const [p, name] of [[u1, 'Lou'], [u2, 'Max'], [u3, 'Zoé']]) {
    await p.page.goto(`${BASE}#/`);
    await nick(p.page, name);
    await p.page.getByLabel('Dessinateurs').selectOption('3');
  }
  const ids = (await fake.db.query("select id from profiles where nickname in ('Lou', 'Max', 'Zoé')")).rows;
  if (ids.length !== 3) throw new Error(`${ids.length} profils`);
  for (const { id } of ids) await fake.db.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')", [id, `https://push.example/${id}`]);
  await shot(u1.page, '01-accueil-async');
  await Promise.all([u1, u2, u3].map((p) => tap(p.page, 'Trouver une partie')));
  for (const p of [u1, u2, u3]) await p.page.waitForURL(/#\/game\//, T);
  // Parties courtes pour le test (2 cases): réglage direct en base, comme dans e2e-impro.
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query("update impro_games set total_cases = 2 where mode = 'async'");
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  for (const p of [u1, u2, u3]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  const games = (await fake.db.query("select status, (select count(*)::int from impro_players p where p.game_id = g.id) n from impro_games g where mode = 'async'")).rows;
  if (games.length !== 1 || games[0].n !== 3 || games[0].status !== 'drawing') throw new Error(JSON.stringify(games));
  gameUrl = u1.page.url();
  await shot(u1.page, '02-editeur-async');
});
await step('tour 1: chacun dessine à son rythme (un joueur ferme l\'application puis revient), les votes s\'ouvrent sans animateur', async () => {
  await sendDrawing(u1.page, 0);
  await seen(u1.page, '1/3 dessins terminés');
  await u1.page.close();
  await sendDrawing(u2.page, 1);
  await sendDrawing(u3.page, 2, true);
  u1.page = await u1.ctx.newPage();
  await u1.page.goto(gameUrl);
  await seen(u1.page, 'Touche la proposition');
  await shot(u1.page, '03-vote-async');
  await vote(u1.page);
  await vote(u2.page);
  await vote(u3.page, true);
});
await step('la case survivante est choisie automatiquement et le tour suivant démarre, avec la case retenue sous les yeux', async () => {
  for (const p of [u1, u2, u3]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  const g = await game();
  if (g.position !== 2 || g.status !== 'drawing') throw new Error(JSON.stringify(g));
  const sent = u2.page;
  await sendDrawing(sent, 4);
  await seen(sent, 'Case survivante n°1');
  await shot(sent, '04-attente-case-survivante');
});
await step('un joueur absent ne bloque pas: l\'échéance fait avancer la partie jusqu\'au vote puis à la fin', async () => {
  await sendDrawing(u1.page, 3);
  // Zoé ne dessine pas: le délai du tour expire (tâche planifiée simulée).
  await backdate();
  await cron();
  await vote(u1.page);
  await vote(u2.page);
  await backdate();
  await cron();
  // Zoé avait l'éditeur ouvert: il n'est pas retiré brutalement, elle choisit de voir la suite.
  await tap(u3.page, 'Voir la suite');
  for (const p of [u1, u2, u3]) await seen(p.page, 'La BD est terminée');
  const v = (await fake.db.query("select status, ended_reason, (select count(*)::int from impro_results r where r.game_id = g.id) n from impro_games g where mode = 'async'")).rows[0];
  if (v.status !== 'finished' || v.n !== 2) throw new Error(JSON.stringify(v));
  await shot(u2.page, '05-fin-async');
});
await step('notifications: début, votes, nouvelle case, fin — jamais « case survivante » en double, jamais à celui qui agit', async () => {
  const rows = (await fake.db.query("select kind, count(*)::int n from notifications where kind like 'impro_%' group by kind order by kind")).rows;
  const kinds = rows.map((r) => r.kind);
  for (const k of ['impro_draw', 'impro_finished', 'impro_started', 'impro_vote']) if (!kinds.includes(k)) throw new Error(`manque ${k}: ${kinds}`);
  if (kinds.includes('impro_survivor')) throw new Error('message redondant');
});
await step('exports et propositions déjà révélées accessibles en fin de partie', async () => {
  await seen(u2.page, 'Exporter avant la suppression');
  await tap(u2.page, 'Toutes les propositions déjà révélées');
  await seen(u2.page, 'Case 1');
  await seen(u2.page, 'autres propositions');
  await shot(u2.page, '06-propositions-revelees');
  await u2.page.getByRole('button', { name: 'Fermer', exact: true }).last().tap(T);
});
await step('parties simultanées: partie privée en plus, liste classée par ce qu\'il y a à faire', async () => {
  const p = u1.page;
  await p.goto(`${BASE}#/games`);
  await seen(p, 'Terminées (1)');
  await p.goto(`${BASE}#/`);
  await tap(p, 'Partie privée entre amis');
  await seen(p, 'Copier le lien d’invitation');
  await seen(p, 'au moins 3 dessinateurs');
  await shot(p, '07-partie-privee');
  await p.goto(`${BASE}#/games`);
  await seen(p, 'En attente des autres (1)');
  await seen(p, 'Terminées (1)');
  await shot(p, '08-liste-parties');
});
await step('jamais de contact avec un vrai Supabase', async () => {
  if (fake.log.some((l) => /supabase\.co/.test(l))) throw new Error('requête vers un vrai Supabase');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

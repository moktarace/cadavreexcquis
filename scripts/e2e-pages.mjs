// Build de production sous le chemin de GitHub Pages (/caseludiaue/): accueil, anciens liens, manifeste PWA installé,
// service worker, absence de toute trace des anciens produits dans les fichiers servis.
//   VITE_BASE=/caseludiaue/ VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_PUBLISHABLE_KEY=fake npx vite build --outDir /tmp/dist-pages --emptyOutDir
//   node scripts/e2e-pages.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeSupabase } from './e2e-server.mjs';
// PW_BROWSER=webkit pour le moteur de Safari (Playwright WebKit, pas Safari lui-même).
const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const DIST = process.env.DIST ?? '/tmp/dist-pages';
const BASE = 'http://localhost:5198/caseludiaue/';
const fake = await startFakeSupabase(54321);
const prev = spawn('npx', ['vite', 'preview', '--outDir', DIST, '--port', '5198', '--strictPort'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, VITE_BASE: '/caseludiaue/' }, stdio: 'ignore' });
for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
const b = await chromium.launch();
const errors = [];
const p = await (await b.newContext()).newPage();
p.on('pageerror', (e) => errors.push(e.message));
p.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('54321')) errors.push(`${r.status()} ${r.url()}`); });
const out = [];
const check = (ok, text) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
const T = { timeout: 15000 };

await p.goto(`${BASE}#/`);
await p.getByRole('button', { name: 'Jouer en Multi asynchrone' }).waitFor(T);
check(true, 'accueil Cases Impro sous /caseludiaue/ (build de production)');
check((await p.title()) === 'Cases Impro', `titre de la page: ${await p.title()}`);

const manifest = await (await fetch(`${BASE}manifest.webmanifest`)).json();
check(manifest.name === 'Cases Impro' && manifest.short_name === 'Cases Impro', `manifeste: nom installé « ${manifest.name} » / « ${manifest.short_name} »`);
check(manifest.start_url === '/caseludiaue/' && manifest.scope === '/caseludiaue/' && manifest.id === '/caseludiaue/', `manifeste: identifiants techniques inchangés (id ${manifest.id}, start_url ${manifest.start_url}, scope ${manifest.scope})`);
check(manifest.icons?.length >= 3, 'manifeste: icônes présentes');

const walk = (d, f = []) => { for (const e of readdirSync(d, { withFileTypes: true })) { const q = join(d, e.name); e.isDirectory() ? walk(q, f) : f.push(q); } return f; };
const served = walk(DIST).filter((f) => /\.(html|js|mjs|css|webmanifest|json)$/.test(f));
const old = /cadavre|survivor_|tampon|casesludique|case-ludique/i;
// Seule exception voulue: l'écran qui explique aux anciens liens que ces jeux n'existent plus.
const explained = 'Cadavre Exquis et Survivor n’existent plus';
const hits = served.filter((f) => old.test(readFileSync(f, 'utf8').replaceAll(explained, ''))).map((f) => f.replace(DIST, ''));
check(hits.length === 0, `aucune trace des anciens produits dans les fichiers servis${hits.length ? `: ${hits.join(', ')}` : ''}`);

await p.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r), null, T).catch(() => undefined);
check(await p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r)), 'service worker enregistré sous le sous-chemin');

await p.goto(`${BASE}#/lab/cases-impro/display/abcdefabcdefabcdefabcdef`);
await p.waitForURL(/#\/display\//, T);
await p.getByText('Connexion à la partie', { exact: false }).or(p.getByText('introuvable')).first().waitFor({ timeout: 10000 });
check(true, 'ancien lien de l\'écran de diffusion redirigé, jeton inconnu refusé proprement');

await p.goto(`${BASE}#/lab/survivor`);
await p.getByText('ancienne version', { exact: false }).first().waitFor(T);
check(true, 'ancien lien Survivor: écran explicite');
await p.goto(`${BASE}#/play`);
await p.getByText('ancienne version', { exact: false }).first().waitFor(T);
check(true, 'ancien lien du jeu classique: écran explicite');
await p.goto(`${BASE}#/`);
await p.getByRole('button', { name: 'Ouvrir une salle live' }).waitFor(T);
check(errors.length === 0, errors.length ? `erreurs: ${errors.slice(0, 3).join(' | ')}` : 'aucune erreur de page ni réponse 4xx/5xx hors faux serveur');
console.log(out.join('\n'));
await b.close(); prev.kill(); await fake.close();
process.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);

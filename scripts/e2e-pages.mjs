// Build de production sous le chemin de GitHub Pages (/caseludiaue/): routes du laboratoire, Survivor et jeu classique.
//   VITE_BASE=/caseludiaue/ VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_PUBLISHABLE_KEY=fake npx vite build --outDir /tmp/dist-pages --emptyOutDir
//   node scripts/e2e-pages.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { startFakeSupabase } from './e2e-server.mjs';
// PW_BROWSER=webkit pour le moteur de Safari (Playwright WebKit, pas Safari lui-même).
const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const DIST = process.env.DIST ?? '/tmp/dist-pages';
const fake = await startFakeSupabase(54321);
const prev = spawn('npx', ['vite', 'preview', '--outDir', DIST, '--port', '5198', '--strictPort'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, VITE_BASE: '/caseludiaue/' }, stdio: 'ignore' });
for (let i = 0; i < 40; i++) { try { if ((await fetch('http://localhost:5198/caseludiaue/')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
const b = await chromium.launch();
const errors = [];
const p = await (await b.newContext()).newPage();
p.on('pageerror', (e) => errors.push(e.message));
p.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('54321')) errors.push(`${r.status()} ${r.url()}`); });
const out = [];
await p.goto('http://localhost:5198/caseludiaue/#/lab/cases-impro');
await p.getByRole('button', { name: 'Créer une salle' }).waitFor({ timeout: 15000 });
out.push('PASS accueil Cases Impro sous /caseludiaue/ (build de production, chunk chargé)');
await p.goto('http://localhost:5198/caseludiaue/#/lab/cases-impro/display/abcdefabcdefabcdefabcdef');
await p.getByText('Connexion à la partie', { exact: false }).or(p.getByText('introuvable')).first().waitFor({ timeout: 10000 });
out.push('PASS écran de diffusion: route et page chargées, jeton inconnu refusé proprement');
await p.goto('http://localhost:5198/caseludiaue/#/lab/survivor');
await p.waitForTimeout(1500);
out.push((await p.locator('body').innerText()).length > 20 ? 'PASS Survivor se charge toujours' : 'FAIL Survivor vide');
await p.goto('http://localhost:5198/caseludiaue/#/');
await p.waitForTimeout(2500);
out.push((await p.locator('body').innerText()).length > 20 ? 'PASS jeu classique se charge toujours' : 'FAIL classique vide');
out.push(errors.length ? `FAIL erreurs: ${errors.slice(0, 3).join(' | ')}` : 'PASS aucune erreur de page ni réponse 4xx/5xx hors faux serveur');
console.log(out.join('\n'));
await b.close(); prev.kill(); await fake.close();

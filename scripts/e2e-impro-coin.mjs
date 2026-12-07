// Cases Impro, pile ou face en Live de bout en bout: régie, écran de diffusion et téléphones indépendants (Chromium ou WebKit), vraie application
// (Vite), vrai SQL des migrations derrière le FAUX Supabase de scripts/e2e-server.mjs (jamais un vrai projet).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-coin.mjs      (PW_BROWSER=webkit pour le moteur de Safari)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-coin';
const PORT = 5203;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54327);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54327', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await engine.launch();
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const TV = { viewport: { width: 1280, height: 720 } };
const contexts = [];
const newPage = async (opts) => { const c = await browser.newContext(opts); contexts.push(c); return { ctx: c, page: await c.newPage() }; };
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
};
const T = { timeout: 30_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const click = (page, name, scope) => (scope ?? page).getByRole('button', { name, exact: true }).click(T);
const draw = async (page, seed = 0) => {
  const canvas = page.locator('canvas[aria-label^="Zone de dessin"]');
  await canvas.waitFor(T);
  const b = await canvas.boundingBox();
  await page.mouse.move(b.x + b.width * (0.2 + seed * 0.1), b.y + b.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(b.x + b.width * (0.2 + seed * 0.1 + i * 0.04), b.y + b.height * (0.3 + (i % 4) * 0.1), { steps: 3 });
  await page.mouse.up();
};
const sendDrawing = async (page, seed) => {
  await draw(page, seed);
  await click(page, 'Envoyer ma case');
  await click(page, 'Envoyer', page.getByRole('dialog'));
  await seen(page, 'Dessin envoyé');
};
const setNickname = async (page, name, inSettings = false) => {
  if (inSettings) await page.goto(`${BASE}#/settings`);
  const input = page.getByLabel('Pseudonyme');
  await input.waitFor(T);
  await input.fill(name);
  await click(page, 'Enregistrer');
  if (inSettings) { await seen(page, 'Pseudonyme enregistré'); await page.goto(`${BASE}#/`); }
  else await page.getByRole('button', { name: 'Enregistré' }).waitFor(T);
};
const q = async (sql, params) => (await fake.db.query(sql, params)).rows;
const verdict = async (gameId, pos) => (await q("select p.label, r.method, r.coin, r.voters, (select count(*)::int from impro_results x where x.game_id = r.game_id and x.position = r.position) n from impro_results r join impro_proposals p on p.id = r.proposal_id where r.game_id = $1 and r.position = $2", [gameId, pos]))[0];

const host = await newPage(DESKTOP);
const p1 = await newPage(MOBILE);
const p2 = await newPage({ ...MOBILE, reducedMotion: 'reduce' });
const tv = await newPage(TV);
let hostPlay, gameId, invite, displayToken;

await step('mise en place: salle live à deux cases, deux joueurs, l\'animateur joue aussi, écran de diffusion', async () => {
  await host.page.goto(`${BASE}#/`);
  await setNickname(host.page, 'Anim', true);
  await click(host.page, 'Ouvrir une salle Multi');
  await click(host.page, 'Créer la salle');
  await host.page.waitForURL(/#\/host\//, T);
  const [g] = await q('select id, invite_token, display_token, max_players, min_players, total_cases from impro_games order by created_at desc limit 1');
  ({ id: gameId, invite_token: invite, display_token: displayToken } = g);
  if (g.max_players !== 4 || g.min_players !== 2 || g.total_cases !== 4) throw new Error(JSON.stringify(g));
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query('update impro_games set total_cases = 2 where id = $1', [gameId]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await host.page.reload();
  await seen(host.page, 'On attend les dessinateurs');
  for (const [p, name] of [[p1, 'Lou'], [p2, 'Max']]) {
    await p.page.goto(`${BASE}#/join/${invite}`);
    await setNickname(p.page, name);
    await click(p.page, 'Rejoindre la partie');
    await seen(p.page, 'dessinateurs');
  }
  const [opened] = await Promise.all([host.ctx.waitForEvent('page'), click(host.page, 'Dessiner (mon écran de joueur)')]);
  hostPlay = { page: opened };
  await seen(opened, 'dessinateurs');
  await tv.page.goto(`${BASE}#/display/${displayToken}`);
  await seen(tv.page, 'Scanne le code');
  await click(host.page, 'Lancer la partie');
  for (const p of [p1, p2, hostPlay]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
});
await step('deux dessins seulement: aucun vote, la régie propose « Lancer la pièce » (jamais « Ouvrir les votes »)', async () => {
  await sendDrawing(p1.page, 0);
  await sendDrawing(p2.page, 1);
  await seen(host.page, '2/3');
  await click(host.page, 'Voir les propositions');
  await seen(tv.page, 'Pile ou face !');
  await seen(tv.page, 'La pièce va décider.');
  await seen(p1.page, 'Pas de vote');
  await seen(host.page, 'pas de vote, la pièce décide');
  if (await host.page.getByRole('button', { name: 'Ouvrir les votes' }).count()) throw new Error('vote proposé avec deux propositions');
  await host.page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
  if ((await tv.page.locator('.imp-display').getAttribute('data-step')) !== 'reveal') throw new Error('le live a avancé tout seul');
  await shot(tv.page, '01-ecran-deux-propositions');
});
await step('lancer: animation sur l\'écran de diffusion et chez les joueurs, puis la case survivante; même verdict partout, enregistré une fois', async () => {
  await click(host.page, 'Lancer la pièce');
  await tv.page.locator('.imp-display .imp-coin').waitFor(T);
  await p1.page.locator('.imp-coin').waitFor(T);
  await shot(tv.page, '02-ecran-piece');
  await tv.page.locator('.imp-d-winner').waitFor(T);
  const label = (await verdict(gameId, 1)).label;
  const v = await verdict(gameId, 1);
  if (v.n !== 1 || v.method !== 'tiebreak' || v.coin.reason !== 'two' || v.voters !== 0) throw new Error(JSON.stringify(v));
  const shown = await tv.page.locator('.imp-d-winner .imp-card__letter').first().innerText();
  if (shown !== label) throw new Error(`écran: ${shown}, base: ${label}`);
  await seen(p1.page, `Case survivante : ${label}`);
  await seen(p2.page, `Case survivante : ${label}`);
  await seen(host.page, `Proposition ${label}`);
  await seen(host.page, 'La pièce a parlé !');
  await shot(tv.page, '03-ecran-verdict');
  await shot(p1.page, '04-verdict-mobile');
  // Mouvement réduit: la pièce affiche son résultat sans animation.
  if ((await p2.page.locator('.imp-coin').getAttribute('data-done')) !== 'oui') throw new Error('mouvement réduit: résultat non immédiat');
  const anim = await p2.page.locator('.toy-coin__disc').first().evaluate((el) => getComputedStyle(el).animationName);
  if (anim !== 'none') throw new Error(`animation ${anim}`);
  // Un second clic est refusé, un rechargement ne change rien.
  await p1.page.reload();
  await seen(p1.page, `Case survivante : ${label}`);
  if ((await verdict(gameId, 1)).label !== label || (await verdict(gameId, 1)).n !== 1) throw new Error('verdict modifié');
  const body = (await Promise.all([tv.page, p1.page, host.page].map((pg) => pg.locator('body').innerText()))).join(' ');
  if (/tirage au sort|au sort/i.test(body)) throw new Error('mention « tirage au sort » restante');
});
await step('case suivante à trois dessins: vote normal; égalité parfaite: la régie lance la pièce, plusieurs lancers', async () => {
  await click(host.page, 'Case suivante');
  // L'animateur n'a pas dessiné la case 1: son éditeur resté ouvert affiche « Voir la suite ».
  await click(hostPlay.page, 'Voir la suite');
  for (const p of [p1, p2, hostPlay]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  await sendDrawing(p1.page, 3); await sendDrawing(p2.page, 4); await sendDrawing(hostPlay.page, 5);
  await seen(host.page, '3/3');
  await click(host.page, 'Voir les propositions');
  await host.page.getByRole('button', { name: 'Ouvrir les votes', exact: true }).waitFor(T);
  await click(host.page, 'Ouvrir les votes');
  const labels = Object.fromEntries((await q("select pr.nickname n, p.label from impro_proposals p join profiles pr on pr.id = p.author_id where p.game_id = $1 and p.position = 2", [gameId])).map((r) => [r.n, r.label]));
  const cycle = [[p1, 'Lou', 'Max'], [p2, 'Max', 'Anim'], [hostPlay, 'Anim', 'Lou']];
  for (const [p, , target] of cycle) {
    await seen(p.page, 'Touche la proposition');
    const touch = p.page.viewportSize().width < 600;
    const card = p.page.locator('button.imp-card', { has: p.page.locator('.imp-card__letter', { hasText: new RegExp(`^${labels[target]}$`) }) }).first();
    await (touch ? card.tap(T) : card.click(T));
    const confirmVote = p.page.getByRole('button', { name: `Voter pour ${labels[target]}`, exact: true });
    await (touch ? confirmVote.tap(T) : confirmVote.click(T));
    await seen(p.page, 'Vote enregistré');
  }
  await click(host.page, 'Clôturer les votes');
  await seen(tv.page, 'Égalité ! Place au pile ou face.');
  await seen(p1.page, 'Égalité ! Place au pile ou face.');
  if (await tv.page.locator('.imp-d-winner').count()) throw new Error('verdict divulgué avant le lancer');
  await host.page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
  await shot(tv.page, '05-ecran-egalite');
  await click(host.page, 'Lancer la pièce');
  await tv.page.locator('.imp-display .imp-coin').waitFor(T);
  const flips = Number(await tv.page.locator('.imp-display .imp-coin').getAttribute('data-flips'));
  if (flips < 2) throw new Error(`${flips} lancer(s) pour trois finalistes`);
  await tv.page.locator('.imp-d-winner').waitFor({ timeout: 60_000 });
  const v = await verdict(gameId, 2);
  if (v.n !== 1 || v.coin.reason !== 'tie' || v.coin.finalists.length !== 3) throw new Error(JSON.stringify(v));
  const shown = await tv.page.locator('.imp-d-winner .imp-card__letter').first().innerText();
  if (shown !== v.label) throw new Error(`écran: ${shown}, base: ${v.label}`);
  await seen(p2.page, `Case survivante : ${v.label}`);
  await shot(tv.page, '06-ecran-verdict-egalite');
  await click(host.page, 'Afficher la BD finale');
  await seen(tv.page, 'La BD est terminée');
  await seen(p1.page, 'La BD est terminée');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

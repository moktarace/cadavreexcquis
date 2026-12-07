// Cases Impro, partie Live à DEUX dessinateurs de la première à la dernière case (aucun vote, pile ou face à chaque case): régie, écran de diffusion et téléphone indépendants (Chromium ou WebKit), vraie application
// (Vite), vrai SQL des migrations derrière le FAUX Supabase de scripts/e2e-server.mjs (jamais un vrai projet).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-live2.mjs      (PW_BROWSER=webkit pour le moteur de Safari)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-live2';
const PORT = 5208;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54328);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54328', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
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
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]} @${(String(e.stack).match(/live2\.mjs:(\d+)/) ?? [])[1]}`);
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
  // Bêta: les Mimo sont masqués dans « Outils » (flag MIMO_ENABLED); les autres outils restent là.
  if (await page.getByRole('button', { name: 'Ajouter un Mimo' }).count()) throw new Error('bouton Mimo visible');
  for (const n of ['Stylo', 'Gomme', 'Ajouter du texte']) if (!(await page.getByRole('button', { name: n }).count())) throw new Error(`outil absent: ${n}`);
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
const tv = await newPage(TV);
let hostPlay, gameId, invite, displayToken, total;
const toCanvas = async (page) => {
  const canvas = page.locator('canvas[aria-label^="Zone de dessin"]');
  const suite = page.getByRole('button', { name: 'Voir la suite', exact: true });
  for (let i = 0; i < 60; i++) {
    if (await canvas.count()) return;
    if (await suite.count()) await suite.click().catch(() => undefined);
    await page.waitForTimeout(500);
  }
  await canvas.waitFor(T);
};

await step('mise en place: salle live à deux dessinateurs (l\'animateur dessine aussi), écran de diffusion', async () => {
  await host.page.goto(`${BASE}#/`);
  await setNickname(host.page, 'Anim', true);
  await click(host.page, 'Ouvrir une salle Multi');
  await click(host.page, 'Créer la salle');
  await host.page.waitForURL(/#\/host\//, T);
  const [g] = await q('select id, invite_token, display_token, max_players, min_players, total_cases from impro_games order by created_at desc limit 1');
  ({ id: gameId, invite_token: invite, display_token: displayToken, total_cases: total } = g);
  if (g.min_players !== 2) throw new Error(JSON.stringify(g));
  // Huit cases par défaut (LIVE_CASES=32 ou 64 pour les formats longs): l'export final donne total/4 images.
  total = Number(process.env.LIVE_CASES ?? 8);
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query('update impro_games set total_cases = $2 where id = $1', [gameId, total]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await host.page.reload();
  await seen(host.page, 'On attend les dessinateurs');
  await p1.page.goto(`${BASE}#/join/${invite}`);
  await setNickname(p1.page, 'Lou');
  await click(p1.page, 'Rejoindre la partie');
  await seen(p1.page, 'dessinateurs');
  const [opened] = await Promise.all([host.ctx.waitForEvent('page'), click(host.page, 'Dessiner (mon écran de joueur)')]);
  hostPlay = { page: opened };
  await seen(opened, 'dessinateurs');
  await tv.page.goto(`${BASE}#/display/${displayToken}`);
  await seen(tv.page, 'Scanne le code');
  await seen(host.page, '2/');
  await click(host.page, 'Lancer la partie');
  for (const pg of [p1.page, hostPlay.page]) await pg.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  if ((await q('select count(*)::int n from impro_players where game_id = $1 and status = \'active\'', [gameId]))[0].n !== 2) throw new Error('deux joueurs attendus');
});

const caseSteps = (pos) => step(`case ${pos}: deux dessins, aucun vote, la régie lance la pièce, même verdict partout, une seule fois`, async () => {
  await toCanvas(p1.page); await toCanvas(hostPlay.page);
  await sendDrawing(p1.page, pos % 5);
  await sendDrawing(hostPlay.page, (pos + 2) % 5);
  await seen(host.page, '2/2');
  await click(host.page, 'Voir les propositions');
  await seen(tv.page, 'Pile ou face !');
  await seen(p1.page, 'Pas de vote');
  await seen(host.page, 'pas de vote, la pièce décide');
  if (await host.page.getByRole('button', { name: 'Ouvrir les votes' }).count()) throw new Error('vote proposé avec deux propositions');
  if ((await tv.page.locator('.imp-display').getAttribute('data-step')) !== 'reveal') throw new Error('le live a avancé tout seul');
  await host.page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
  const watch = (pg) => pg.evaluate(() => { window.__coin = false; new MutationObserver(() => { if (document.querySelector('.imp-coin')) window.__coin = true; }).observe(document.body, { childList: true, subtree: true }); });
  await Promise.all([watch(tv.page), watch(p1.page)]);
  await click(host.page, 'Lancer la pièce');
  await tv.page.locator('.imp-d-winner').waitFor(T);
  await seen(p1.page, 'Case survivante');
  const seenCoin = await Promise.all([tv.page, p1.page].map((pg) => pg.evaluate(() => window.__coin)));
  console.log(`  case ${pos}: pièce vue écran=${seenCoin[0]} joueur=${seenCoin[1]}`);
  if (!seenCoin[1]) throw new Error('animation de la pièce absente chez le joueur');
  const v = await verdict(gameId, pos);
  if (v.n !== 1 || v.coin.reason !== 'two' || v.voters !== 0) throw new Error(JSON.stringify(v));
  if ((await q('select count(*)::int n from impro_votes where game_id = $1 and position = $2', [gameId, pos]))[0].n !== 0) throw new Error('un vote existe');
  const shown = await tv.page.locator('.imp-d-winner .imp-card__letter').first().innerText();
  if (shown !== v.label) throw new Error(`écran: ${shown}, base: ${v.label}`);
  await seen(p1.page, `Case survivante : ${v.label}`);
  await seen(hostPlay.page, `Case survivante : ${v.label}`);
  await seen(host.page, `Proposition ${v.label}`);
  await seen(host.page, 'La pièce a parlé !');
  // Un second « Lancer la pièce » n'existe plus: le bouton suivant est « Case suivante » ou la BD finale.
  if (await host.page.getByRole('button', { name: 'Lancer la pièce', exact: true }).count()) throw new Error('second lancer possible');
  if (pos === 1) await shot(tv.page, '01-ecran-verdict');
  if (pos < total) await click(host.page, 'Case suivante');
  else {
    await click(host.page, 'Afficher la BD finale');
    await seen(tv.page, 'La BD est terminée');
    await seen(p1.page, 'La BD est terminée');
    await seen(hostPlay.page, 'La BD est terminée');
  }
});
for (let pos = 1; pos <= total; pos++) await caseSteps(pos);
await step(`fin de partie: ${total} cases, ${total} pile ou face, aucun vote`, async () => {
  const r = await q("select count(*)::int n, count(*) filter (where coin is not null)::int c from impro_results where game_id = $1", [gameId]);
  if (r[0].n !== total || r[0].c !== total) throw new Error(JSON.stringify([total, r[0]]));
  const [{ status }] = await q('select status from impro_games where id = $1', [gameId]);
  if (status !== 'finished') throw new Error(status);
});

await step(`export de la BD de ${total} cases: ${total / 4} images portrait, récupérées une à une (joueur puis régie), sans archive`, async () => {
  const { readFileSync } = await import('node:fs');
  for (const [who, page] of [['joueur', p1.page], ['régie', host.page]]) {
    await page.getByRole('button', { name: 'Exporter la BD finale (PNG)', exact: true }).click(T);
    await page.getByTestId('sheet-files').waitFor(T);
    const N = total / 4;
    if ((await page.getByTestId('sheet-files').locator('img').count()) !== N) throw new Error(`${who}: ${N} aperçus attendus`);
    for (let k = 1; k <= N; k++) {
      // Chromium (automatisé) abandonne parfois le 11e téléchargement d'une même page: un seul nouvel essai.
      const grab = () => Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByRole('button', { name: `Enregistrer l’image ${k} sur ${N}`, exact: true }).click(T)]);
      const [dl] = await grab().catch(() => grab());
      const pad = (n) => String(n).padStart(2, '0');
      if (!new RegExp(`^[a-z0-9-]+-${pad(k)}-sur-${pad(N)}\\.png$`).test(dl.suggestedFilename())) throw new Error(dl.suggestedFilename());
      const path = `${SHOTS}/${who}-${dl.suggestedFilename()}`;
      await dl.saveAs(path);
      const b = readFileSync(path);
      if (b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(16) !== 1080 || b.readUInt32BE(20) !== 1350) throw new Error(`${path}: pas un PNG 1080×1350`);
    }
  }
  await shot(p1.page, '02-export-images-joueur');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);
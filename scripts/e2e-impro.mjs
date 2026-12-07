// Cases Impro, mode live de bout en bout: vrais navigateurs Chromium (contextes indépendants = appareils distincts), vraie application (Vite),
// vrai SQL des migrations derrière un FAUX Supabase (scripts/e2e-server.mjs). Ne contacte jamais un vrai projet Supabase.
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro.mjs      (npm i playwright && npx playwright install chromium dans PW_DIR)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

// PW_BROWSER=webkit pour le moteur de Safari (Playwright WebKit, pas Safari lui-même).
const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e';
const PORT = 5199;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54321);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54321', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await chromium.launch();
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
    if (process.env.DUMP) for (const c of contexts) for (const pg of c.pages()) console.log(pg.url().slice(0, 60), (await pg.locator('.imp-grid').first().evaluate((n) => n.outerHTML.replace(/src="[^"]+"/g, 'src=…')).catch(() => '-')).slice(0, 700));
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
// Sur l'écran d'invitation, le pseudonyme se règle dans la carte dédiée; sinon dans Réglages.
const setNickname = async (page, name, inSettings = false) => {
  if (inSettings) await page.goto(`${BASE}#/settings`);
  const input = page.getByLabel('Pseudonyme');
  await input.waitFor(T);
  await input.fill(name);
  await click(page, 'Enregistrer');
  if (inSettings) { await seen(page, 'Pseudonyme enregistré'); await page.goto(`${BASE}#/`); }
  else await page.getByRole('button', { name: 'Enregistré' }).waitFor(T);
};
const imgCount = (page) => page.locator('.imp-display img').count();

const host = await newPage(DESKTOP);
const p1 = await newPage(MOBILE);
const p2 = await newPage(MOBILE);
const tv = await newPage(TV);
let hostPlay, popup, gameId, invite, displayToken;

await step('animateur: pseudonyme puis création d\'une salle live (2 cases)', async () => {
  await host.page.goto(`${BASE}#/`);
  await setNickname(host.page, 'Anim', true);
  await click(host.page, 'Ouvrir une salle Multi');
  await host.page.getByPlaceholder('Laisse vide').fill('Pirates en pyjama');
  await shot(host.page, '01-creation');
  await click(host.page, 'Créer la salle');
  await host.page.waitForURL(/#\/host\//, T);
  await seen(host.page, 'On attend les dessinateurs');
  const [g] = (await fake.db.query('select id, invite_token, display_token from impro_games order by created_at desc limit 1')).rows;
  ({ id: gameId, invite_token: invite, display_token: displayToken } = g);
  if (!gameId) throw new Error('aucune partie créée');
});
await step('régie: parties courtes pour le test (2 cases, réglage direct en base)', async () => {
  await host.page.getByLabel('Nombre de cases').last().waitFor(T);
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query('update impro_games set total_cases = 2 where id = $1', [gameId]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await host.page.reload();
  await seen(host.page, 'On attend les dessinateurs');
});
await step('joueurs: pseudonyme puis lien d\'invitation (téléphones indépendants)', async () => {
  for (const [p, name] of [[p1, 'Lou'], [p2, 'Max']]) {
    // Le premier joueur ouvre un ANCIEN lien (#/lab/cases-impro/...): il doit être redirigé vers l'adresse actuelle.
    await p.page.goto(p === p1 ? `${BASE}#/lab/cases-impro/join/${invite}` : `${BASE}#/join/${invite}`);
    if (p === p1) await p.page.waitForURL(/#\/join\//, T);
    await seen(p.page, 'Anim t’invite');
    await setNickname(p.page, name);
    await click(p.page, 'Rejoindre la partie');
    await seen(p.page, 'dessinateurs');
  }
  await shot(p1.page, '02-lobby-joueur');
  await shot(host.page, '02b-regie-lobby');
});
await step('régie: le joueur animateur ouvre son écran de joueur; l\'écran de diffusion s\'ouvre dans un autre onglet', async () => {
  const [opened] = await Promise.all([host.ctx.waitForEvent('page'), click(host.page, 'Dessiner (mon écran de joueur)')]);
  hostPlay = { page: opened };
  await seen(opened, 'dessinateurs');
  [popup] = await Promise.all([host.ctx.waitForEvent('page'), click(host.page, 'Ouvrir l’écran de diffusion')]);
  await seen(popup, 'Scanne le code');
});
await step('écran de diffusion sur un autre appareil: lobby avec QR code et pseudonymes', async () => {
  await tv.page.goto(`${BASE}#/display/${displayToken}`);
  await seen(tv.page, 'Scanne le code');
  await seen(tv.page, 'Lou');
  if (!(await tv.page.locator('svg.imp-qr').count())) throw new Error('pas de QR code');
  const text = await tv.page.locator('body').innerText();
  if (text.includes(displayToken)) throw new Error('jeton d\'affichage visible');
  if ((await tv.page.getByRole('button').allInnerTexts()).some((t) => /lancer|voter|annuler|pause/i.test(t))) throw new Error('commande sur l\'écran de diffusion');
  await shot(tv.page, '03-ecran-lobby');
});
await step('un joueur n\'a pas accès à la régie', async () => {
  await p1.page.goto(`${BASE}#/host/${gameId}`);
  await seen(p1.page, 'Seul l’animateur');
  await p1.page.goto(`${BASE}#/game/${gameId}`);
  await seen(p1.page, 'dessinateurs');
});
await step('lancement par l\'animateur: tous les appareils passent au dessin', async () => {
  await click(host.page, 'Lancer la partie');
  for (const p of [p1, p2, hostPlay]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  await seen(tv.page, 'Dessinez la case 1');
  await shot(p1.page, '04-editeur-mobile');
  await shot(tv.page, '05-ecran-dessin');
});
await step('dessin: envoi définitif, écran d\'attente, aucun dessin visible sur l\'écran de diffusion', async () => {
  await sendDrawing(p1.page, 0);
  await seen(tv.page, '1/3 dessins terminés');
  if (await imgCount(tv.page)) throw new Error('dessin visible avant la révélation');
  await sendDrawing(p2.page, 1);
  await sendDrawing(hostPlay.page, 2);
  await seen(tv.page, '3/3 dessins terminés');
  await seen(host.page, '3/3');
  if ((await host.page.getByRole('button', { name: 'Voir les propositions' }).count()) !== 1) throw new Error('bouton de révélation manquant');
  if ((await tv.page.locator('.imp-display').getAttribute('data-step')) !== 'drawing') throw new Error('le live a avancé tout seul');
  await shot(p1.page, '06-attente-mobile');
});
await step('chronomètre: pause visible partout, puis reprise', async () => {
  await click(host.page, 'Pause');
  await seen(tv.page, 'en pause');
  await shot(tv.page, '07-ecran-pause');
  await host.page.screenshot({ path: `${SHOTS}/07b-regie-pause.png`, fullPage: true });
  await click(host.page, 'Reprendre');
  await tv.page.getByText('en pause').first().waitFor({ state: 'hidden', ...T });
  await click(host.page, '30 s');
});
await step('rechargement d\'un téléphone: l\'état réel est retrouvé (dessin déjà envoyé)', async () => {
  await p1.page.reload();
  await seen(p1.page, 'Dessin envoyé');
});
await step('révélation: propositions anonymes avec lettres sur tous les écrans', async () => {
  await click(host.page, 'Voir les propositions');
  await seen(tv.page, 'Voici les propositions');
  await tv.page.locator('.imp-display img').first().waitFor(T);
  const letters = await tv.page.locator('.imp-card__letter').allInnerTexts();
  if (letters.sort().join('') !== 'ABC') throw new Error(`lettres: ${letters}`);
  const body = await tv.page.locator('body').innerText();
  if (/Lou|Max|Anim/.test(body.replace(/Cases Impro/, ''))) throw new Error('auteur dévoilé avant le résultat');
  await seen(p2.page, 'Découvre les propositions');
  await shot(tv.page, '08-ecran-revelation');
  await shot(p2.page, '09-revelation-mobile');
});
await step('vote: auto-vote impossible, chacun vote, puis attente du résultat', async () => {
  await click(host.page, 'Ouvrir les votes');
  for (const p of [p1, p2, hostPlay]) {
    await seen(p.page, 'Touche la proposition');
    if ((await p.page.locator('button.imp-card.is-mine:disabled').count()) !== 1) throw new Error('on peut voter pour son propre dessin');
    await p.page.locator('button.imp-card:not(.is-mine):not([disabled])').first().click(T);
    await p.page.getByRole('button', { name: /^Voter pour [ABC]$/ }).click(T);
    await seen(p.page, 'Vote enregistré');
  }
  await seen(tv.page, '3/3 votes');
  await shot(tv.page, '10-ecran-vote');
  await shot(p1.page, '11-vote-mobile');
});
await step('clôture puis dévoilement: suspense, case survivante, auteur révélé', async () => {
  await click(host.page, 'Clôturer les votes');
  await seen(tv.page, 'suspense');
  await seen(p1.page, 'Le vote est clos');
  await click(host.page, 'Découvrir la case survivante');
  await seen(tv.page, 'La case survivante');
  await tv.page.locator('.imp-d-winner .imp-card__cap strong').waitFor(T);
  await seen(p2.page, 'Case survivante');
  await shot(tv.page, '12-ecran-resultat');
  await shot(p2.page, '13-resultat-mobile');
});
await step('case suivante: nouvelle phase de dessin, la case retenue est dans la BD', async () => {
  await click(host.page, 'Case suivante');
  await seen(tv.page, 'Dessinez la case 2');
  for (const p of [p1, p2, hostPlay]) await p.page.locator('canvas[aria-label^="Zone de dessin"]').waitFor(T);
  if ((await tv.page.locator('.imp-strip__slot.is-filled').count()) !== 1) throw new Error('case 1 absente de la BD');
});
await step('rechargement de la régie pendant la partie: l\'état est retrouvé', async () => {
  await host.page.reload();
  await seen(host.page, '/3');
  await seen(host.page, 'Dessinez la prochaine case');
});
await step('seconde case jouée jusqu\'à la fin', async () => {
  await sendDrawing(p1.page, 3);
  await sendDrawing(p2.page, 4);
  await sendDrawing(hostPlay.page, 5);
  await click(host.page, 'Voir les propositions');
  await click(host.page, 'Ouvrir les votes');
  for (const p of [p1, p2, hostPlay]) {
    await seen(p.page, 'Touche la proposition');
    // Téléphones: vrais gestes tactiles (tap); ordinateur: clic.
    const touch = p.page.viewportSize().width < 600;
    const card = p.page.locator('button.imp-card:not(.is-mine):not([disabled])').first();
    await (touch ? card.tap(T) : card.click(T));
    const confirmVote = p.page.getByRole('button', { name: /^Voter pour [ABC]$/ });
    await (touch ? confirmVote.tap(T) : confirmVote.click(T));
    await seen(p.page, 'Vote enregistré');
  }
  await click(host.page, 'Clôturer les votes');
  await click(host.page, 'Découvrir la case survivante');
  await click(host.page, 'Afficher la BD finale');
  await seen(tv.page, 'La BD est terminée');
  await seen(tv.page, 'Dessinée par');
  await seen(tv.page, 'seront supprimés');
  await seen(p1.page, 'La BD est terminée');
  if ((await tv.page.locator('.imp-strip__slot.is-filled').count()) !== 2) throw new Error('BD finale incomplète');
  await shot(tv.page, '14-ecran-final');
  await shot(p1.page, '15-final-mobile');
});
const download = async (page, name) => {
  const [d] = await Promise.all([page.waitForEvent('download', T), click(page, name)]);
  const path = `${SHOTS}/${d.suggestedFilename()}`;
  await d.saveAs(path);
  return { path, name: d.suggestedFilename(), bytes: readFileSync(path) };
};
await step('exports de fin de partie: BD finale PNG avec crédits, ZIP de ses propositions, ZIP de toutes les propositions', async () => {
  await seen(p1.page, 'Exporter avant la suppression');
  await seen(p1.page, 'n’autorise ni leur publication ni leur exploitation commerciale');
  await seen(p1.page, 'seront supprimés le');
  const sheet = await download(p1.page, 'Exporter la BD finale (PNG)');
  const png = sheet.bytes;
  if (png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1350) throw new Error(`PNG ${png.readUInt32BE(16)}×${png.readUInt32BE(20)} (1080×1350 attendu)`);
  if (!/^[a-z0-9-]+\.png$/.test(sheet.name) || /-sur-/.test(sheet.name)) throw new Error(`nom ${sheet.name}`);
  const mine = await download(p1.page, 'Mes propositions (ZIP)');
  const listMine = execFileSync('unzip', ['-Z1', mine.path], { encoding: 'utf8' }).trim().split('\n');
  if (listMine.length !== 3 || !listMine.includes('credits.txt') || listMine.filter((f) => /^case-0[12]_[ABC]_(survivante_)?mon-dessin\.png$|^case-0[12]_[ABC](_survivante)?_mon-dessin\.png$/.test(f)).length !== 2) throw new Error(`ZIP perso: ${listMine}`);
  const all = await download(p1.page, 'Toutes les propositions révélées (ZIP)');
  const listAll = execFileSync('unzip', ['-Z1', all.path], { encoding: 'utf8' }).trim().split('\n');
  if (listAll.length !== 7 || listAll.filter((f) => /survivante/.test(f)).length !== 2) throw new Error(`ZIP complet: ${listAll}`);
  execFileSync('unzip', ['-t', all.path]);
  const credits = execFileSync('unzip', ['-p', all.path, 'credits.txt'], { encoding: 'utf8' });
  if (!/Pirates en pyjama/.test(credits) || !/Case 1 — /.test(credits) || !/exploitation commerciale/.test(credits)) throw new Error('crédits incomplets');
  await shot(p1.page, '16-exports-mobile');
  await host.page.reload();
  await seen(host.page, 'Exporter avant la suppression');
});
await step('suppression automatique: fichiers retirés du Storage, liens inutilisables, écrans informés, jamais de récupération', async () => {
  const url = await tv.page.locator('.imp-display img').first().getAttribute('src');
  if (!url || (await fetch(url)).status !== 200) throw new Error('lien de lecture inutilisable avant la suppression');
  const before = [...fake.files.keys()].filter((k) => k.startsWith('impro/')).length;
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query("update impro_games set expires_at = now() - interval '1 second' where id = $1", [gameId]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await fake.db.query('select enable_expiry_purge(true)');
  const r = (await fake.db.query('select impro_purge_due() r')).rows[0].r;
  if (r.purged !== 1) throw new Error(JSON.stringify(r));
  const removed = await fake.drain();
  const left = [...fake.files.keys()].filter((k) => k.startsWith('impro/')).length;
  if (before !== 6 || removed !== 6 || left !== 0) throw new Error(`avant ${before}, retirés ${removed}, restants ${left}`);
  if ((await fetch(url)).status === 200) throw new Error('le lien signé fonctionne encore après suppression');
  await seen(p1.page, 'Dessins supprimés');
  await seen(tv.page, 'Dessins supprimés');
  await seen(host.page, 'Dessins supprimés');
  if (await p1.page.getByText('Exporter avant la suppression').count()) throw new Error('export proposé après suppression');
  await shot(p1.page, '17-supprime-mobile');
});
await step('sécurité de bout en bout: jamais de contact avec un vrai Supabase, un seul résultat par case', async () => {
  const [{ n }] = (await fake.db.query("select (stats ->> 'cases')::int n from impro_games where id = $1", [gameId])).rows;
  if (n !== 2) throw new Error(`${n} résultats`);
  const stray = fake.log.filter((l) => /supabase\.co/.test(l));
  if (stray.length) throw new Error('requête vers un vrai Supabase');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

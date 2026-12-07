// Cases Impro, présentation des règles en Live de bout en bout: UNE régie, UN écran de diffusion 16:9 et plusieurs écrans de dessinateurs
// (téléphone portrait, téléphone paysage, tablette, animateur-joueur). Vraie application (Vite), vrai SQL des migrations derrière le FAUX Supabase
// de scripts/e2e-server.mjs (jamais un vrai projet).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-rules.mjs      (PW_BROWSER=webkit pour le moteur de Safari)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-rules';
const PORT = 5210;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54329);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54329', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await engine.launch();
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const LANDSCAPE = { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 900 } };
const TV = { viewport: { width: 1280, height: 720 } };
const contexts = [];
const newPage = async (opts) => { const c = await browser.newContext(opts); contexts.push(c); return { ctx: c, page: await c.newPage() }; };
const shot = async (page, name) => { await page.waitForTimeout(1900); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
};
const T = { timeout: 30_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const click = (page, name) => page.getByRole('button', { name, exact: true }).click(T);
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

const host = await newPage(DESKTOP);
const p1 = await newPage(MOBILE);
const p2 = await newPage(LANDSCAPE);
const tv = await newPage(TV);
let hostPlay, gameId, invite, displayToken;

const TITLES = ['Une seule BD. Plusieurs dessinateurs.', 'Tout commence par un thème.', 'Chacun dessine sa proposition.', 'Quelle direction va prendre l’histoire ?', 'Votez pour la suite !', 'Tout le monde repart de la case survivante.'];
const deck = (page) => page.locator('[data-testid="rules-deck"]');
const cardOf = async (page) => Number(await deck(page).getAttribute('data-card'));
/** Attend que ce carton s'affiche. */
const onCard = (page, k) => page.locator(`[data-testid="rules-deck"][data-card="${k}"]`).waitFor(T);
const everyone = () => [host.page, tv.page, p1.page, p2.page, hostPlay.page];
const allOn = async (k) => { for (const pg of everyone()) await onCard(pg, k); };
const game = async () => (await q('select status, position, deadline_at, rules_card, rev, max_players, draw_seconds, total_cases, theme_secret from impro_games where id = $1', [gameId]))[0];
const noGameEffects = async () => {
  for (const t of ['impro_proposals', 'impro_votes', 'impro_results']) if ((await q(`select count(*)::int n from ${t} where game_id = $1`, [gameId]))[0].n) throw new Error(`${t} non vide`);
  const g = await game();
  if (g.status !== 'lobby' || g.position !== 0 || g.deadline_at !== null) throw new Error(JSON.stringify(g));
};
/** Modifie les réglages du lobby comme le ferait la régie, puis relance une révision pour que tous les écrans relisent. */
const setConfig = async (sql, params = []) => {
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query(`update impro_games set ${sql} where id = $${params.length + 1}`, [...params, gameId]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await fake.db.query('update impro_games set theme = theme where id = $1', [gameId]);
};

await step('mise en place: salle live à quatre cases, deux joueurs, l\'animateur dessine aussi, écran de diffusion', async () => {
  await host.page.goto(`${BASE}#/`);
  await setNickname(host.page, 'Anim', true);
  await click(host.page, 'Ouvrir une salle Multi');
  await click(host.page, 'Créer la salle');
  await host.page.waitForURL(/#\/host\//, T);
  const [g] = await q('select id, invite_token, display_token from impro_games order by created_at desc limit 1');
  ({ id: gameId, invite_token: invite, display_token: displayToken } = g);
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
  await seen(host.page, 'Expliquer les règles du jeu');
  if (await deck(host.page).count() || await deck(tv.page).count() || await deck(p1.page).count()) throw new Error('présentation ouverte par défaut');
  await shot(host.page, '00-regie-lobby');
});

await step('« Expliquer les règles du jeu »: bouton secondaire, distinct de « Lancer la partie »; sans présentation, le lobby est inchangé', async () => {
  const launch = host.page.getByRole('button', { name: 'Lancer la partie', exact: true });
  const explain = host.page.getByRole('button', { name: 'Expliquer les règles du jeu', exact: true });
  if (!(await launch.isEnabled()) || !(await explain.isVisible())) throw new Error('boutons absents');
  if ((await explain.evaluate((el) => el.className)).includes('toy-btn--primary')) throw new Error('bouton principal');
  await seen(tv.page, 'Scanne le code');
  await seen(p1.page, 'lancera la partie');
});

await step('ouverture: carton 1/6 simultané sur l\'écran de diffusion 16:9, les écrans des dessinateurs et la régie (aperçu + commandes); rien n\'est lancé', async () => {
  await click(host.page, 'Expliquer les règles du jeu');
  await allOn(0);
  for (const pg of everyone()) await seen(pg, TITLES[0]);
  for (const pg of everyone()) if ((await pg.getByTestId('rules-progress').first().innerText()) !== '1/6') throw new Error('progression');
  // Régie: aperçu et commandes; « Précédent » désactivé sur le premier carton; lancement bloqué.
  if (!(await host.page.getByRole('button', { name: 'Précédent', exact: true }).isDisabled())) throw new Error('Précédent actif sur le premier carton');
  for (const n of ['Suivant', 'Quitter la présentation']) await host.page.getByRole('button', { name: n, exact: true }).waitFor(T);
  if (!(await host.page.getByRole('button', { name: 'Lancer la partie', exact: true }).isDisabled())) throw new Error('lancement possible pendant la présentation');
  await noGameEffects();
  // Lecture seule: ni l'écran de diffusion ni les dessinateurs n'ont de commande de navigation.
  for (const pg of [tv.page, p1.page, p2.page, hostPlay.page]) for (const n of ['Suivant', 'Précédent', 'Quitter la présentation', 'Terminer la présentation']) if (await pg.getByRole('button', { name: n }).count()) throw new Error(`commande « ${n} » côté lecture seule`);
  await shot(tv.page, '01-carton-1-ecran-16x9');
  await shot(host.page, '07-regie-pendant-la-presentation');
  await shot(p1.page, '08-carton-1-smartphone-portrait');
});

await step('navigation: Suivant jusqu\'au carton 6/6, tous les écrans au même carton; aucun chronomètre, aucun envoi', async () => {
  for (let k = 1; k <= 5; k++) {
    await click(host.page, 'Suivant');
    await allOn(k);
    for (const pg of everyone()) await seen(pg, TITLES[k]);
    await shot(tv.page, `0${k + 1}-carton-${k + 1}-ecran-16x9`);
  }
  await noGameEffects();
  // Dernier carton: « Suivant » est remplacé par « Terminer la présentation ».
  if (await host.page.getByRole('button', { name: 'Suivant', exact: true }).count()) throw new Error('« Suivant » sur le dernier carton');
  await host.page.getByRole('button', { name: 'Terminer la présentation', exact: true }).waitFor(T);
  await seen(tv.page, 'Prêts à dessiner ?');
  await shot(p2.page, '09-carton-6-smartphone-paysage');
});

await step('carton 5 (quatre dessinateurs): vote, pièce et règles de départage; carton 5 à deux dessinateurs: la pièce décide', async () => {
  await click(host.page, 'Précédent');
  await allOn(4);
  await seen(tv.page, 'Vous ne pouvez pas voter pour votre propre dessin.');
  await seen(tv.page, 'Deux propositions reçues : pile ou face, sans vote.');
  await seen(tv.page, 'Une seule proposition : elle est retenue d’office.');
  await shot(p1.page, '10-carton-5-vote-smartphone');
  await setConfig('max_players = 2');
  await seen(tv.page, 'La pièce décide !');
  await seen(p1.page, 'Deux propositions : pas de vote. Un pile ou face désigne la case survivante.');
  await seen(host.page, 'La pièce décide !');
  if (await tv.page.getByText('Vous ne pouvez pas voter pour votre propre dessin.').count()) throw new Error('texte du vote à deux dessinateurs');
  await shot(tv.page, '11-carton-5-pile-ou-face-ecran-16x9');
  await setConfig('max_players = 4');
  await seen(tv.page, 'Votez pour la suite !');
});

await step('réglages réels: durée de dessin, nombre de cases, thème secret (jamais le vrai thème, jamais 4 cases / 3 minutes par défaut)', async () => {
  await setConfig("draw_seconds = 90, vote_seconds = 45, total_cases = 16, theme_secret = true, theme = 'LE VRAI THEME SECRET'");
  await click(host.page, 'Précédent'); await click(host.page, 'Précédent'); // carton 3
  await allOn(2);
  await seen(tv.page, 'Vous avez 1 min 30 s pour dessiner votre version de la case.');
  await seen(p1.page, '1 min 30 s');
  await click(host.page, 'Suivant'); await click(host.page, 'Suivant'); await click(host.page, 'Suivant'); // carton 6
  await allOn(5);
  if ((await tv.page.locator('.rd-slot').count()) !== 16) throw new Error(`${await tv.page.locator('.rd-slot').count()} cases de planche pour 16`);
  await shot(tv.page, '12-carton-6-planche-16-cases');
  // Formats longs (32 et 64): la planche d'exemple reste un aperçu de huit emplacements, la durée est annoncée, rien ne déborde.
  for (const n of [64, 32]) {
    await setConfig(`total_cases = ${n}`);
    await tv.page.waitForFunction((k) => document.querySelectorAll('.rd-slot').length === k, 8, T);
    const ov = await tv.page.evaluate(() => { const f = document.querySelector('.imp-d-frame').getBoundingClientRect(); return [...document.querySelectorAll('.imp-d-frame *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.bottom > f.bottom + 2 || r.right > f.right + 2); }).length; });
    if (ov) throw new Error(`${ov} éléments débordent du cadre à ${n} cases`);
    await shot(tv.page, `12b-carton-6-planche-${n}-cases`);
  }
  await setConfig('total_cases = 16');
  await tv.page.waitForFunction((k) => document.querySelectorAll('.rd-slot').length === k, 16, T);
  await click(host.page, 'Précédent'); await click(host.page, 'Précédent'); await click(host.page, 'Précédent'); await click(host.page, 'Précédent'); // carton 2
  await allOn(1);
  await seen(tv.page, 'Le vrai thème sera dévoilé au lancement de la partie.');
  // L'animateur connaît son thème (écran de régie et son propre écran de joueur): la présentation, elle, ne le montre à personne.
  const html = (await Promise.all([tv.page, p1.page, p2.page].map((pg) => pg.locator('body').innerText()))).join(' ');
  if (html.includes('LE VRAI THEME SECRET')) throw new Error('thème secret divulgué par la présentation');
  for (const pg of everyone()) if ((await deck(pg).innerText()).includes('LE VRAI THEME SECRET')) throw new Error('le carton cite le vrai thème');
  await shot(tv.page, '13-carton-2-theme-secret');
  await setConfig("draw_seconds = 180, vote_seconds = 60, total_cases = 4, theme_secret = false, theme = 'Un thème de test'");
});

await step('arrivée tardive: un dessinateur (tablette) qui rejoint pendant la présentation arrive directement sur le carton affiché', async () => {
  await click(host.page, 'Suivant'); // carton 3
  await allOn(2);
  const late = await newPage(TABLET);
  await late.page.goto(`${BASE}#/join/${invite}`);
  await setNickname(late.page, 'Zoé');
  await click(late.page, 'Rejoindre la partie');
  await onCard(late.page, 2);
  await seen(late.page, TITLES[2]);
  await shot(late.page, '14-carton-3-tablette-arrivee-tardive');
  // L'animateur avance: la tablette suit.
  await click(host.page, 'Suivant');
  await onCard(late.page, 3);
});

await step('actualisation de la régie, de l\'écran de diffusion et d\'un dessinateur: l\'état réel de la présentation est retrouvé', async () => {
  const k = await cardOf(tv.page);
  for (const pg of [host.page, tv.page, p1.page]) await pg.reload();
  for (const pg of [host.page, tv.page, p1.page]) { await onCard(pg, k); if ((await cardOf(pg)) !== k) throw new Error('carton différent après rechargement'); }
  // La régie retrouve ses commandes.
  await host.page.getByRole('button', { name: 'Suivant', exact: true }).waitFor(T);
  await host.page.getByRole('button', { name: 'Précédent', exact: true }).waitFor(T);
});

await step('retour au carton précédent, interruption au milieu: tous les écrans reviennent au lobby; la partie n\'a pas démarré', async () => {
  await click(host.page, 'Précédent');
  await allOn(2).catch(() => undefined);
  await onCard(tv.page, 2); await onCard(p1.page, 2);
  await click(host.page, 'Quitter la présentation');
  await seen(tv.page, 'Scanne le code');
  await seen(p1.page, 'lancera la partie');
  for (const pg of [tv.page, p1.page, p2.page, hostPlay.page]) await deck(pg).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => { throw new Error('présentation toujours affichée'); });
  await noGameEffects();
  await host.page.getByRole('button', { name: 'Expliquer les règles du jeu', exact: true }).waitFor(T);
  if (!(await host.page.getByRole('button', { name: 'Lancer la partie', exact: true }).isEnabled())) throw new Error('lancement toujours bloqué');
});

await step('relance depuis le début, puis fin de la présentation: retour au lobby, « Lancer la partie » redevient l\'action principale, jamais de démarrage automatique', async () => {
  await click(host.page, 'Expliquer les règles du jeu');
  await allOn(0);
  for (let k = 1; k <= 5; k++) await click(host.page, 'Suivant');
  await allOn(5);
  await click(host.page, 'Terminer la présentation');
  await seen(tv.page, 'Scanne le code');
  for (const pg of [tv.page, p1.page, p2.page, hostPlay.page]) await deck(pg).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => { throw new Error('présentation toujours affichée'); });
  await host.page.waitForTimeout(2500);
  await noGameEffects();
  if (!(await host.page.getByRole('button', { name: 'Lancer la partie', exact: true }).isEnabled())) throw new Error('« Lancer la partie » désactivé');
  // Aucun démarrage possible tant qu'une présentation est ouverte, même hors de la régie (garde-fou serveur).
  await click(host.page, 'Expliquer les règles du jeu');
  await allOn(0);
  let blocked = false;
  try { await fake.db.query("select set_config('request.jwt.claim.sub', (select host_id::text from impro_games where id = $1), false)", [gameId]); await fake.db.query("update impro_games set status = 'drawing' where id = $1", [gameId]); } catch (e) { blocked = /RULES_OPEN/.test(String(e.message)); }
  if (!blocked) throw new Error('le serveur a laissé démarrer la partie pendant la présentation');
  await click(host.page, 'Quitter la présentation');
  await seen(tv.page, 'Scanne le code');
});

await step('lancement normal après l\'explication: la partie démarre, chronomètre réel seulement à ce moment, aucune trace de présentation', async () => {
  await click(host.page, 'Lancer la partie');
  await seen(tv.page, 'Dessinez la case 1');
  const g = await game();
  if (g.status !== 'drawing' || g.position !== 1 || !g.deadline_at || g.rules_card !== null) throw new Error(JSON.stringify(g));
  for (const pg of [tv.page, p1.page]) if (await deck(pg).count()) throw new Error('présentation visible pendant la partie');
  if (await host.page.getByRole('button', { name: 'Expliquer les règles du jeu' }).count()) throw new Error('bouton de présentation pendant la partie');
});

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

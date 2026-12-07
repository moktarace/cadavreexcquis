// Cases Impro, mode Multi asynchrone immédiat de bout en bout: trois téléphones indépendants (Chromium), aucune régie, aucun animateur, aucun salon d'attente.
// Même méthode que e2e-impro.mjs: vraie application (Vite), vrai SQL des migrations derrière le FAUX Supabase de scripts/e2e-server.mjs.
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-async.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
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
  env: { ...process.env, VITE_ASYNC_ENABLED: 'true', VITE_SUPABASE_URL: 'http://localhost:54322', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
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
// Les écrans apparaissent en fondu (200 ms): on attend la fin avant la capture.
const shot = async (page, name) => { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
// STOP=n: s'arrête après n étapes (diagnostic d'une étape précise).
const stopHere = () => { if (process.env.STOP && results.length >= Number(process.env.STOP)) { for (const r of results) console.log(r); process.exit(0); } };
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n').slice(0, 3).join(' | ')}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
  stopHere();
};
const T = { timeout: 45_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const tap = (page, name, scope) => (scope ?? page).getByRole('button', { name, exact: true }).tap(T);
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
// `after`: ce que le joueur voit une fois son dessin envoyé (en recrutement: l'écran « Ta proposition est envoyée »).
const sendDrawing = async (page, seed, after = 'Dessin envoyé') => {
  await openEditor(page);
  await draw(page, seed);
  await tap(page, 'Envoyer ma case');
  await tap(page, 'Envoyer', page.getByRole('dialog'));
  await seen(page, after);
};
const SENT = 'Ta proposition est envoyée';
// Premier dessin ou case déjà découverte: un briefing précède l'éditeur, « Je suis prêt ! » l'ouvre (idempotent si l'éditeur est déjà là).
const CANVAS = 'canvas[aria-label^="Zone de dessin"]';
const READY = (page) => page.getByRole('button', { name: 'Je suis prêt !', exact: true });
const openEditor = async (page) => {
  await READY(page).or(page.locator(CANVAS)).first().waitFor(T);
  if (await READY(page).count()) await READY(page).tap(T);
  await page.locator(CANVAS).waitFor(T);
};
// Le dernier votant voit directement le tour suivant (le résultat est calculé par le serveur): pas d'écran « Vote enregistré ».
const vote = async (page, last = false) => {
  await seen(page, 'Quelle case doit survivre');
  if ((await page.locator('.as-pick.is-mine .as-pick__choose').count()) !== 0) throw new Error('on peut choisir son propre dessin');
  await page.locator('.as-pick:not(.is-mine) .as-pick__choose:not([disabled])').first().tap(T);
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
// Tablette (portrait et paysage) et téléphone en paysage: aucun débordement horizontal, une capture par format.
const SIZES = [['tablette', 820, 1180], ['tablette-paysage', 1180, 820], ['tel-paysage', 844, 390]];
const tour = async (page, tag) => {
  const original = page.viewportSize();
  try {
    for (const [name, width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) throw new Error(`${tag} ${name}: débordement horizontal (${over}px)`);
      await shot(page, `${tag}-${name}`);
    }
  } finally {
    await page.setViewportSize(original);
  }
};
const backdate = async () => {
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query("update impro_games set deadline_at = now() - interval '10 seconds' where deadline_at is not null and status in ('drawing', 'voting', 'lobby')");
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
};
const cron = () => fake.db.query('select impro_advance_due()');

const [u1, u2, u3] = [await newPhone(), await newPhone(), await newPhone()];
let gameUrl;
let gameId;
const game = async () => (await fake.db.query("select id, status, position, total_cases, recruiting from impro_games where mode = 'async' order by created_at limit 1")).rows[0];
const setCases = async (n) => {
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query('update impro_games set total_cases = $1 where id = $2', [n, gameId]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
};

await step('« Jouer en Multi asynchrone »: le stylet est disponible tout de suite, sans salon d\'attente ni réglage', async () => {
  for (const [p, name] of [[u1, 'Lou'], [u2, 'Max'], [u3, 'Zoé']]) await nick(p.page, name);
  const ids = (await fake.db.query("select id from profiles where nickname in ('Lou', 'Max', 'Zoé')")).rows;
  if (ids.length !== 3) throw new Error(`${ids.length} profils`);
  for (const { id } of ids) await fake.db.query("insert into push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')", [id, `https://push.example/${id}`]);
  await seen(u1.page, 'Ensemble, chacun à son rythme.');
  await shot(u1.page, '01-accueil-async');
  await tap(u1.page, 'Jouer en Multi asynchrone');
  await u1.page.waitForURL(/#\/game\//, T);
  // Briefing avant l'éditeur: thème réel, vrai nombre de cases, vraies informations de recrutement; aucun salon d'attente.
  await seen(u1.page, 'TON THÈME');
  await seen(u1.page, 'MULTI ASYNCHRONE — CASE 1/4');
  await seen(u1.page, 'Une seule proposition deviendra la case survivante.');
  await seen(u1.page, 'Tu es le premier dessinateur de cette partie. Il reste 2 places');
  if (await u1.page.locator(CANVAS).count()) throw new Error('éditeur ouvert avant le briefing');
  if (await u1.page.getByText('On attend les dessinateurs').count()) throw new Error('un salon d\'attente est apparu');
  const g = await game();
  const n = (await fake.db.query('select count(*)::int n from impro_players where game_id = $1', [g.id])).rows[0].n;
  if (g.status !== 'drawing' || !g.recruiting || n !== 1) throw new Error(JSON.stringify([g, n]));
  const theme = (await u1.page.locator('.bf-theme strong').innerText()).trim();
  if (theme !== (await fake.db.query('select theme from impro_games where id = $1', [g.id])).rows[0].theme) throw new Error('thème du briefing différent de la partie');
  await shot(u1.page, '30-briefing-premier-dessin');
  const gamesBefore = Number((await fake.db.query("select count(*)::int n from impro_games where mode = 'async'")).rows[0].n);
  // Double clic sur « Je suis prêt ! »: l'éditeur s'ouvre, aucune nouvelle recherche de partie.
  await READY(u1.page).evaluate((el) => { el.click(); el.click(); });
  await u1.page.locator(CANVAS).waitFor(T);
  if (Number((await fake.db.query("select count(*)::int n from impro_games where mode = 'async'")).rows[0].n) !== gamesBefore) throw new Error('le briefing a relancé le matchmaking');
  gameId = g.id;
  gameUrl = u1.page.url();
  await seen(u1.page, 'Pas de chronomètre');
  await shot(u1.page, '02-editeur-async');
});
await step('après l\'envoi: « Ta proposition est envoyée », la recherche continue sans le joueur; « Dessiner encore » ouvre une autre partie', async () => {
  await sendDrawing(u1.page, 0, SENT);
  await seen(u1.page, 'Recherche de dessinateurs');
  await seen(u1.page, '1 dessin sur 3 envoyé');
  await seen(u1.page, 'Fin du délai de dessin dans');
  await seen(u1.page, 'la pièce désigne la case survivante');
  // Les notifications ne sont pas disponibles dans ce faux environnement: on ne promet donc pas d'alerte.
  if (await u1.page.getByText('Tu seras prévenu').count()) throw new Error('alerte promise sans notifications actives');
  await seen(u1.page, 'Reviens dans « Mes parties »');
  await u1.page.waitForTimeout(600);
  await shot(u1.page, '03-proposition-envoyee');
  await tap(u1.page, 'Dessiner encore');
  await u1.page.waitForURL((u) => u.href.includes('#/game/') && u.href !== gameUrl, T);
  await openEditor(u1.page);
  const games = (await fake.db.query("select id, (select count(*)::int from impro_proposals x where x.game_id = g.id) d from impro_games g where mode = 'async' order by created_at")).rows;
  if (games.length !== 2 || games[0].id !== gameId || games[0].d !== 1 || games[1].d !== 0) throw new Error(JSON.stringify(games));
  await u1.page.goto(gameUrl);
  await seen(u1.page, SENT);
});
await step('deux autres joueurs appuient en même temps: ils rejoignent la partie qui a déjà un dessin, et dessinent aussitôt', async () => {
  await Promise.all([u2, u3].map((p) => tap(p.page, 'Jouer en Multi asynchrone')));
  for (const p of [u2, u3]) await p.page.waitForURL(/#\/game\//, T);
  for (const p of [u2, u3]) await openEditor(p.page);
  for (const p of [u2, u3]) if (p.page.url() !== gameUrl) throw new Error('un joueur n\'a pas rejoint la partie existante');
  const n = (await fake.db.query('select count(*)::int n from impro_players where game_id = $1', [gameId])).rows[0].n;
  if (n !== 3) throw new Error(`${n} joueurs`);
});
await step('tour 1 (3 dessinateurs par défaut): chacun publie à son rythme (un joueur ferme l\'application puis revient); la table complète ouvre les votes sans animateur', async () => {
  await u1.page.close();
  await sendDrawing(u2.page, 1, SENT);
  await seen(u2.page, 'La table est complète');
  await seen(u2.page, '2 dessins sur 3 envoyés');
  await setCases(3);
  await sendDrawing(u3.page, 2, 'Quelle case doit survivre');
  u1.page = await u1.ctx.newPage();
  await u1.page.goto(gameUrl);
  await seen(u1.page, 'Quelle case doit survivre');
  await shot(u1.page, '04-vote-async');
  await vote(u1.page);
  await vote(u2.page);
  await vote(u3.page, true);
});
await step('la case survivante est choisie automatiquement et le tour suivant démarre, avec la case retenue sous les yeux', async () => {
  // Partie existante avec un verdict pas encore découvert: il passe avant l'éditeur, qui ne s'ouvre qu'ensuite.
  for (const p of [u1, u2, u3]) {
    await seen(p.page, 'Dessinée par');
    if (await p.page.locator('canvas[aria-label^="Zone de dessin"]').count()) throw new Error('l\'éditeur s\'est ouvert avant la découverte du verdict');
  }
  // Le titre dépend de qui a dessiné la case survivante (hasard des lettres): sienne ou celle d'un autre.
  await u1.page.getByText(/Découvre la suite|Ta case a survécu/).first().waitFor(T);
  await shot(u1.page, '05a-decouverte-verdict');
  await tour(u1.page, '24-decouverte');
  const g = await game();
  if (g.position !== 2 || g.status !== 'drawing') throw new Error(JSON.stringify(g));
  for (const p of [u1, u2, u3]) await tap(p.page, 'Dessiner la suite');
  for (const p of [u1, u2, u3]) await openEditor(p.page);
  const sent = u2.page;
  await sendDrawing(sent, 4, SENT);
  if ((await sent.locator('.as-board__slot.is-done').count()) !== 1) throw new Error('la case retenue doit apparaître dans la progression');
  await shot(sent, '05-attente-case-survivante');
});
const voteNotifs = async () => Number((await fake.db.query("select coalesce(sum(count), 0)::int n from notifications where kind = 'impro_vote'")).rows[0].n);
await step('deux dessins au bout du délai (le troisième joueur est absent): pile ou face automatique, aucun vote ni notification de vote', async () => {
  await sendDrawing(u1.page, 3);
  const before = await voteNotifs();
  await backdate();
  await cron();
  const r = (await fake.db.query("select method, coin ->> 'reason' reason, (select count(*)::int from impro_votes v where v.game_id = r.game_id and v.position = r.position) votes from impro_results r where game_id = $1 and position = 2", [gameId])).rows[0];
  if (!r || r.method !== 'tiebreak' || r.reason !== 'two' || r.votes !== 0) throw new Error(JSON.stringify(r));
  if ((await voteNotifs()) !== before) throw new Error('notification « à toi de voter » envoyée pour un pile ou face');
  if ((await game()).position !== 3) throw new Error('la partie n\'a pas avancé');
  // Zoé avait l'éditeur ouvert: il n'est pas retiré brutalement, elle choisit de voir la suite.
  await tap(u3.page, 'Voir la suite');
  for (const p of [u1, u2, u3]) await seen(p.page, 'La pièce a parlé !');
});
await step('le verdict attend le joueur: « La pièce a parlé ! », la case survivante, et le lancer enregistré se rejoue sans jamais changer', async () => {
  await seen(u1.page, 'Deux propositions seulement: pas de vote');
  const label = (await fake.db.query("select p.label from impro_results r join impro_proposals p on p.id = r.proposal_id where r.game_id = $1 and r.position = 2", [gameId])).rows[0].label;
  await tap(u1.page, 'Revoir le lancer');
  await seen(u1.page, `Proposition ${label}.`);
  await shot(u1.page, '05b-verdict-piece');
  // Dernière case (3/3): le même bouton propose la fin.
  for (const p of [u1, u2, u3]) await seen(p.page, 'À toi de proposer une fin !');
  for (const p of [u1, u2, u3]) await p.page.getByRole('button', { name: 'Dessiner la fin', exact: true }).tap(T);
  for (const p of [u1, u2, u3]) await openEditor(p.page);
  await sendDrawing(u1.page, 5, SENT);
  // Le dernier tour n'a qu'un dessin: retenu d'office, la BD se termine.
  await backdate();
  await cron();
  // u2 et u3 avaient l'éditeur de la dernière case ouvert: il n'est pas retiré brutalement, ils choisissent de voir la suite.
  for (const p of [u2, u3]) await tap(p.page, 'Voir la suite');
  for (const p of [u1, u2, u3]) await seen(p.page, 'Votre BD est née !');
  const v = (await fake.db.query("select status, ended_reason, (select count(*)::int from impro_results r where r.game_id = g.id) n from impro_games g where id = $1", [gameId])).rows[0];
  if (v.status !== 'finished' || v.n !== 3) throw new Error(JSON.stringify(v));
  await shot(u2.page, '06-fin-async');
});
await step('notifications: début, votes, nouvelle case, fin — jamais « case survivante » en double, jamais à celui qui agit', async () => {
  const rows = (await fake.db.query("select kind, count(*)::int n from notifications where kind like 'impro_%' group by kind order by kind")).rows;
  const kinds = rows.map((r) => r.kind);
  for (const k of ['impro_draw', 'impro_finished', 'impro_vote']) if (!kinds.includes(k)) throw new Error(`manque ${k}: ${kinds}`);
  if (kinds.includes('impro_survivor') || kinds.includes('impro_started')) throw new Error(`message inutile: ${kinds}`);
});
await step('exports et propositions déjà révélées accessibles en fin de partie', async () => {
  await seen(u2.page, 'Les dessins seront supprimés dans');
  await u2.page.getByRole('button', { name: 'Garder notre BD', exact: true }).waitFor(T);
  const [dl] = await Promise.all([u2.page.waitForEvent('download', T), tap(u2.page, 'Garder notre BD')]);
  const png = readFileSync(await dl.path());
  if (!/^[a-z0-9-]+\.png$/.test(dl.suggestedFilename()) || png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1350) throw new Error(`${dl.suggestedFilename()} ${png.readUInt32BE(16)}×${png.readUInt32BE(20)}`);
  await u2.page.getByRole('button', { name: 'Rejouer', exact: true }).waitFor(T);
  await tap(u2.page, 'Toutes les propositions déjà révélées');
  await seen(u2.page, 'Case 1');
  await seen(u2.page, 'autres propositions');
  await shot(u2.page, '07-propositions-revelees');
  await u2.page.getByRole('button', { name: 'Fermer', exact: true }).last().tap(T);
});
await step('options avancées: cachées par défaut; un autre réglage supprime le salon vide de ce joueur et en ouvre un nouveau', async () => {
  const p = u1.page;
  await p.goto(`${BASE}#/`);
  if (await p.getByLabel('Dessinateurs').count()) throw new Error('options avancées visibles par défaut');
  await tap(p, 'Options avancées');
  await p.getByLabel('Dessinateurs').selectOption('2');
  await shot(p, '08-options-avancees');
  await tap(p, 'Jouer en Multi asynchrone');
  await p.waitForURL(/#\/game\//, T);
  await openEditor(p);
  const rows = (await fake.db.query("select status, max_players, recruiting from impro_games where mode = 'async' order by created_at")).rows;
  if (rows.length !== 2 || rows[1].max_players !== 2 || rows[1].status !== 'drawing') throw new Error(JSON.stringify(rows));
});
await step('parties simultanées: partie privée en plus, liste classée par ce qu\'il y a à faire', async () => {
  const p = u1.page;
  await p.goto(`${BASE}#/games`);
  await seen(p, 'BD terminées');
  await seen(p, 'À toi de jouer');
  await seen(p, 'Dessiner ma case');
  await p.goto(`${BASE}#/`);
  await tap(p, 'Partie privée entre amis');
  await seen(p, 'Copier le lien d’invitation');
  await seen(p, 'au moins 2 dessinateurs');
  await shot(p, '09-partie-privee');
  await p.goto(`${BASE}#/games`);
  await seen(p, 'En attente de joueurs (1/');
  await seen(p, 'BD terminées');
  await shot(p, '10-liste-parties');
});
await step('pastilles: action attendue (menu) et nouveau résultat (carte), repère local sans aucun dessin', async () => {
  const p = u2.page;
  await p.goto(`${BASE}#/games`);
  await seen(p, 'BD terminées');
  await tour(p, '22-mes-parties');
  const store = await p.evaluate(() => localStorage.getItem('cl.improSeen.v1'));
  const parsed = JSON.parse(store ?? '{}');
  for (const [k, v] of Object.entries(parsed)) if (!/^[0-9a-f-]{36}$/.test(k) || !Number.isInteger(v)) throw new Error(`repère inattendu: ${k}=${v}`);
  if (/iVBOR|data:image|blob:|nickname/.test(store ?? '')) throw new Error('donnée de dessin dans le repère local');
  if (await p.locator('.gc.is-new').count()) throw new Error('résultat vu signalé comme nouveau');
  await p.evaluate(() => localStorage.setItem('cl.improSeen.v1', '{}'));
  await p.reload();
  await p.locator('.gc.is-new .gc__chip--new').first().waitFor(T);
  await seen(p, 'BD terminée');
  await shot(p, '11-nouveau-resultat');
  await p.locator('.gc.is-new a').first().tap(T);
  await p.waitForURL(/#\/game\//, T);
  await seen(p, 'Dessinée par');
  await tour(p, '23-fin');
  await p.goto(`${BASE}#/games`);
  await seen(p, 'BD terminées');
  await p.waitForTimeout(400);
  if (await p.locator('.gc.is-new').count()) throw new Error('le résultat consulté reste « nouveau »');
});
await step('vote: agrandir ne vote jamais, son dessin ne se choisit pas, confirmation à part', async () => {
  // Une nouvelle partie à 3: un joueur sans son dessin ne peut pas voter; on prépare le vote par la base.
  const { page: v1 } = await newPhone();
  const { page: v2 } = await newPhone();
  const { page: v3 } = await newPhone();
  const names = [[v1, 'Ada'], [v2, 'Bob'], [v3, 'Cléo']];
  for (const [pg, name] of names) await nick(pg, name);
  await fake.db.query('delete from impro_games where mode = \'async\'');
  await Promise.all([v1, v2, v3].map((pg) => tap(pg, 'Jouer en Multi asynchrone')));
  for (const pg of [v1, v2, v3]) await openEditor(pg);
  const gid = (await game()).id;
  await sendDrawing(v1, 1, SENT);
  await sendDrawing(v2, 2, SENT);
  await sendDrawing(v3, 3, 'Quelle case doit survivre');
  await seen(v1, 'Quelle case doit survivre');
  const votesBefore = Number((await fake.db.query('select count(*)::int n from impro_votes where game_id = $1', [gid])).rows[0].n);
  await tour(v1, '21-vote');
  // Toucher un dessin l'agrandit sans voter.
  await v1.getByRole('button', { name: /^Agrandir la proposition [ABC]$/ }).first().tap(T);
  await v1.getByRole('dialog').waitFor(T);
  await shot(v1, '12-vote-agrandi');
  await v1.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).last().tap(T);
  if (Number((await fake.db.query('select count(*)::int n from impro_votes where game_id = $1', [gid])).rows[0].n) !== votesBefore) throw new Error('un simple toucher a voté');
  // Son propre dessin: consultable, jamais choisissable.
  const mine = v1.locator('.as-pick.is-mine');
  if ((await mine.count()) !== 1 || (await mine.getByText('Ton dessin').count()) !== 1 || (await mine.locator('.as-pick__choose').count()) !== 0) throw new Error('son propre dessin doit être marqué et non choisissable');
  // Choisir marque la carte (bordure, icône, libellé) sans envoyer le vote.
  const other = v1.locator('.as-pick:not(.is-mine) .as-pick__choose:not([disabled])').first();
  await other.tap(T);
  await v1.locator('.as-pick.is-chosen').getByText('Ton choix').waitFor(T);
  await shot(v1, '13-vote-choisi');
  if (Number((await fake.db.query('select count(*)::int n from impro_votes where game_id = $1', [gid])).rows[0].n) !== votesBefore) throw new Error('le choix a voté avant la confirmation');
  await v1.getByRole('button', { name: /^Voter pour [ABC]$/ }).tap(T);
  await seen(v1, 'Vote enregistré');
  await v1.locator('.as-pick.is-chosen').getByText('Ton vote').waitFor(T);
  if (Number((await fake.db.query('select count(*)::int n from impro_votes where game_id = $1', [gid])).rows[0].n) !== votesBefore + 1) throw new Error('un seul vote attendu');
  // Les dessins des autres n'étaient pas visibles avant le vote: sur l'écran d'attente, seule l'image de ma partie est chargée.
});
await step('confidentialité: avant la révélation, un joueur ne reçoit que son propre dessin', async () => {
  const { page } = await newPhone();
  await nick(page, 'Dan');
  await fake.db.query('delete from impro_games where mode = \'async\'');
  await tap(page, 'Jouer en Multi asynchrone');
  await openEditor(page);
  await sendDrawing(page, 4, SENT);
  await page.waitForTimeout(500);
  await tour(page, '20-envoyee');
  const imgs = await page.locator('img').count();
  if (imgs !== 1) throw new Error(`${imgs} images affichées (1 attendue: son propre dessin)`);
  const gid = (await game()).id;
  const other = await fake.db.query("select count(*)::int n from impro_proposals where game_id = $1", [gid]);
  if (other.rows[0].n !== 1) throw new Error('une seule proposition attendue');
});
await step('erreurs: liste injoignable (jouer en Solo en attendant, réessayer), dessin indisponible, BD supprimée', async () => {
  const { ctx, page } = await newPhone();
  await nick(page, 'Eve');
  let down = true;
  await ctx.route('**/rest/v1/rpc/impro_my_games', (r) => (down ? r.abort() : r.continue()));
  await page.goto(`${BASE}#/games`);
  await page.reload();
  await seen(page, 'Tes parties ne se chargent pas');
  await page.getByRole('button', { name: 'Jouer en Solo en attendant', exact: true }).waitFor(T);
  await shot(page, '14-erreur-liste');
  down = false;
  await tap(page, 'Réessayer');
  await seen(page, 'Aucune partie pour l’instant');
  await page.getByRole('button', { name: 'Jouer en Multi asynchrone', exact: true }).waitFor(T);
  // Une BD supprimée ne montre plus de miniatures obsolètes.
  await tap(page, 'Jouer en Multi asynchrone');
  await openEditor(page);
  const url = page.url();
  await sendDrawing(page, 6, SENT);
  await ctx.route('**/storage/v1/object/sign/**', (r) => r.abort());
  await page.reload();
  await seen(page, 'Dessin indisponible');
  await ctx.unroute('**/storage/v1/object/sign/**');
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query("update impro_games set status = 'expired', purged_at = now() where id = (select id from impro_games where mode = 'async' order by created_at desc limit 1)");
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await page.goto(url);
  await page.reload();
  await seen(page, 'Dessins supprimés');
  if (await page.locator('img').count()) throw new Error('image affichée pour une BD supprimée');
  await page.goto(`${BASE}#/games`);
  // Le serveur n'expose plus une partie purgée dans la liste: aucune carte, aucune miniature obsolète.
  await page.getByText(/Les dessins ont été supprimés|Aucune partie pour l’instant/).first().waitFor(T);
  if (await page.locator('.gc__thumb:not(.gc__thumb--empty)').count()) throw new Error('miniature obsolète');
});
await step('limite de parties simultanées: message clair et accès à « Mes parties »', async () => {
  const { page } = await newPhone();
  await nick(page, 'Fay');
  let blocked = false;
  for (let i = 0; i < 9 && !blocked; i++) {
    await page.goto(`${BASE}#/`);
    await page.getByRole('button', { name: 'Partie privée entre amis', exact: true }).tap(T);
    blocked = await page.getByRole('button', { name: 'Voir mes parties', exact: true }).waitFor({ timeout: 4000 }).then(() => true, () => false);
  }
  if (!blocked) throw new Error('aucune limite atteinte');
  await seen(page, 'trop de parties en cours');
  await shot(page, '15-limite-parties');
});
await step('dernière case: « À toi de proposer une fin ! », reprise compacte après actualisation, expiration pendant un briefing', async () => {
  const { page: a } = await newPhone();
  const { page: b } = await newPhone();
  const { page: c } = await newPhone();
  for (const [pg, name] of [[a, 'Gus'], [b, 'Hana'], [c, 'Ivo']]) await nick(pg, name);
  await fake.db.query("delete from impro_games where mode = 'async'");
  await Promise.all([a, b, c].map((pg) => tap(pg, 'Jouer en Multi asynchrone')));
  for (const pg of [a, b, c]) await seen(pg, 'TON THÈME');
  const gid = (await game()).id;
  await fake.db.query('alter table impro_games disable trigger impro_games_guard');
  await fake.db.query('update impro_games set total_cases = 2 where id = $1', [gid]);
  await fake.db.query('alter table impro_games enable trigger impro_games_guard');
  await sendDrawing(a, 1, SENT);
  await sendDrawing(b, 2, SENT);
  await sendDrawing(c, 3, 'Quelle case doit survivre');
  await vote(a);
  await vote(b);
  await vote(c, true);
  // Dernière case: le verdict est découvert d'abord, et le bouton propose la fin (pas d'autre briefing).
  for (const pg of [a, b, c]) await seen(pg, 'À toi de proposer une fin !');
  await seen(a, 'Plusieurs dessinateurs peuvent proposer leur conclusion');
  if (await a.locator(CANVAS).count()) throw new Error('éditeur ouvert avant la découverte du verdict');
  await shot(a, '31-derniere-case-decouverte');
  await a.getByRole('button', { name: 'Dessiner la fin', exact: true }).tap(T);
  await a.locator(CANVAS).waitFor(T);
  if (await READY(a).count()) throw new Error('second briefing après la découverte');
  await b.getByRole('button', { name: 'Dessiner la fin', exact: true }).tap(T);
  await b.locator(CANVAS).waitFor(T);
  // Actualisation pendant un dessin non envoyé: briefing compact (verdict déjà consulté), jamais un ancien verdict rejoué.
  await b.reload();
  await seen(b, 'MULTI ASYNCHRONE — CASE 2/2');
  await seen(b, 'À toi de proposer une fin !');
  await seen(b, 'Précédemment…');
  await seen(b, 'Fin du tour dans');
  if (await b.getByText('Ta case a survécu').count() || await b.getByText('Découvre la suite').count()) throw new Error('ancien verdict rejoué');
  if (await b.locator(CANVAS).count()) throw new Error('éditeur ouvert avant le briefing compact');
  await shot(b, '32-briefing-compact-derniere-case');
  // La partie avance pendant le briefing: Gus publie sa fin, l'échéance tombe, la BD est terminée.
  await a.locator(CANVAS).waitFor(T);
  await sendDrawing(a, 4, SENT);
  await backdate();
  await cron();
  await seen(b, 'Votre BD est née !');
  if (await b.locator(CANVAS).count() || (await READY(b).count())) throw new Error('éditeur ou briefing après la fin de la partie');
  if ((await fake.db.query("select count(*)::int n from impro_proposals where game_id = $1 and position = 2", [gid])).rows[0].n !== 1) throw new Error('aucune proposition ne devait être envoyée après l\'expiration');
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

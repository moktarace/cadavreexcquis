// Cases Impro, mode Solo de bout en bout (Chromium ou WebKit, téléphone et tablette): vraie application (Vite), aucun serveur nécessaire.
// Le FAUX Supabase de scripts/e2e-server.mjs ne sert qu'à PROUVER qu'une partie Solo n'émet aucune requête (son journal doit rester vide).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-solo.mjs      (PW_BROWSER=webkit pour le moteur de Safari)
// La partie « hors ligne » joue sur un build de production avec service worker (OFFLINE=0 pour l'ignorer).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { startFakeSupabase } from './e2e-server.mjs';

const kind = process.env.PW_BROWSER ?? 'chromium';
const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[kind];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-solo';
const DEV = 5201;
const PREVIEW = 5202;
const BASE = `http://localhost:${DEV}/`;
const PBASE = `http://localhost:${PREVIEW}/caseludiaue/`;
const FAKE_PORT = 54325;
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(FAKE_PORT);
const env = { ...process.env, VITE_SUPABASE_URL: `http://localhost:${FAKE_PORT}`, VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' };
const run = (args, extra = {}) => spawn('npx', args, { cwd: ROOT, env: { ...env, ...extra }, stdio: 'ignore' });
const vite = run(['vite', '--port', String(DEV), '--strictPort', '--host', 'localhost']);
const waitFor = async (url) => { for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).ok) return; } catch { /* pas prêt */ } await new Promise((r) => setTimeout(r, 500)); } };
await waitFor(BASE);

const results = [];
const browser = await engine.launch();
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const contexts = [];
const newPage = async (opts = PHONE) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); contexts.push(ctx); return { ctx, page: await ctx.newPage() }; };
// Les écrans apparaissent en fondu (200 ms): on attend la fin avant la capture.
const shot = async (page, name) => { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
  // Un écran resté ouvert continuerait de lire le serveur (Mes parties): chaque étape referme ses navigateurs.
  await Promise.all(contexts.splice(0).map((c) => c.close().catch(() => undefined)));
};
const T = { timeout: 30_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const tap = (page, name, scope) => (scope ?? page).getByRole('button', { name, exact: true }).tap(T);
const CANVAS = 'canvas[aria-label^="Zone de dessin"]';
const draw = async (page, seed = 0) => {
  const canvas = page.locator(CANVAS);
  await canvas.waitFor(T);
  // Bêta: les Mimo sont masqués dans « Outils » (flag MIMO_ENABLED); les autres outils restent là.
  if (await page.getByRole('button', { name: 'Ajouter un Mimo' }).count()) throw new Error('bouton Mimo visible');
  for (const n of ['Stylo', 'Gomme', 'Ajouter du texte']) if (!(await page.getByRole('button', { name: n }).count())) throw new Error(`outil absent: ${n}`);
  const b = await canvas.boundingBox();
  await page.mouse.move(b.x + b.width * (0.2 + seed * 0.05), b.y + b.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width * (0.2 + seed * 0.05 + i * 0.04), b.y + b.height * (0.3 + (i % 4) * 0.1), { steps: 3 });
  await page.mouse.up();
};
/** Dessine puis valide: `label` est le bouton de validation (« Valider ma case », « Valider Pile »…). */
const validate = async (page, label, seed = 0) => {
  await openEditor(page);
  await draw(page, seed);
  await tap(page, label);
  await tap(page, 'Valider', page.getByRole('dialog'));
  // L'éditeur validé se démonte avant la suite (briefing, contraintes, verdict ou fin).
  await page.locator(CANVAS).waitFor({ state: 'detached', timeout: 30_000 });
};
// Chaque étape de dessin s'ouvre sur un briefing: « Je suis prêt ! » ouvre l'éditeur (idempotent si l'éditeur est déjà là).
const READY = (page) => page.getByRole('button', { name: 'Je suis prêt !', exact: true });
const openEditor = async (page) => {
  await READY(page).or(page.locator(CANVAS)).first().waitFor(T);
  if (await READY(page).count()) await READY(page).tap(T);
  await page.locator(CANVAS).waitFor(T);
};
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const supabaseCalls = () => fake.log.filter((l) => /\/(auth|rest|storage)\//.test(l));

/** Une partie complète. `useJoker`: utiliser le Joker au premier verdict où il est proposé. Renvoie le journal des étapes. */
async function playGame(page, cases, { useJoker = false } = {}) {
  const trace = [];
  let jokersLeft = cases === 16 ? 2 : cases >= 6 ? 1 : 0;
  await openEditor(page);
  await seen(page, 'Voilà ton thème');
  await validate(page, 'Valider ma case', 0);
  const flips = cases - 2;
  for (let i = 0; i < flips; i++) {
    await page.locator('.solo-card__rule').nth(1).waitFor(T);
    const rules = await page.locator('.solo-card__rule').allTextContents();
    if (rules.length !== 2 || rules[0] === rules[1]) throw new Error(`contraintes: ${rules}`);
    trace.push(['rules', rules]);
    await tap(page, 'Commencer par Pile');
    await openEditor(page);
  await seen(page, 'proposition A');
    if (!(await page.locator('.solo-brief__rule').innerText()).includes(rules[0])) throw new Error('contrainte Pile absente de l\'éditeur');
    await validate(page, 'Valider Pile', 1 + i);
    await openEditor(page);
  await seen(page, 'proposition B');
    if (!(await page.locator('.solo-brief__rule').innerText()).includes(rules[1])) throw new Error('contrainte Face absente de l\'éditeur');
    await validate(page, 'Valider Face', 2 + i);
    await page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
    if ((await page.locator('.solo-card img').count()) !== 2) throw new Error('les deux propositions doivent être côte à côte');
    // Double clic: une seule pièce lancée.
    await page.getByRole('button', { name: 'Lancer la pièce', exact: true }).evaluate((el) => { el.click(); el.click(); });
    await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor(T);
    const winner = await page.locator('.solo-versus').getAttribute('data-winner');
    if (await page.getByRole('button', { name: 'Lancer la pièce' }).count()) throw new Error('la pièce peut être relancée');
    if (useJoker && (await page.getByRole('button', { name: 'Utiliser un Joker', exact: true }).count()) && (await page.getByRole('button', { name: 'Utiliser un Joker', exact: true }).isEnabled())) {
      if (jokersLeft === (cases === 16 ? 2 : 1)) await seen(page, 'Un Joker inverse ce verdict');
      await tap(page, 'Utiliser un Joker');
      await page.locator(`.solo-versus[data-winner="${winner === 'pile' ? 'face' : 'pile'}"][data-joker-used="oui"]`).waitFor(T);
      const again = page.getByRole('button', { name: 'Utiliser un Joker' });
      if ((await again.count()) && (await again.isEnabled())) throw new Error('deuxième Joker proposé sur le même verdict');
      jokersLeft -= 1;
      await seen(page, `Jokers restants : ${jokersLeft}`);
      trace.push(['joker', winner]);
      await shot(page, `joker-${cases}`);
    } else if (cases === 4 && (await page.getByText('Joker').count())) {
      throw new Error('Joker mentionné dans une partie de 4 cases');
    }
    const next = (await page.getByRole('button', { name: 'Accepter le verdict', exact: true }).count()) ? 'Accepter le verdict' : (i === flips - 1 ? 'Dernière case' : 'Case suivante');
    await tap(page, next);
    trace.push(['accepted']);
  }
  await openEditor(page);
  await seen(page, 'Trouve-moi une bonne fin');
  if (await page.locator('.solo-badge').count()) throw new Error('pile ou face affiché sur la dernière case');
  await validate(page, 'Valider ma case', 9);
  await seen(page, 'Garder ma BD');
  return trace;
}

const storages = (page) => page.evaluate(async () => {
  const dbs = indexedDB.databases ? await indexedDB.databases() : [];
  const cacheUrls = [];
  for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) cacheUrls.push(r.url);
  return { local: { ...localStorage }, session: { ...sessionStorage }, dbs: dbs.map((d) => d.name), cacheUrls };
});
const ALLOWED_LOCAL = new Set(['cl.editorPrefs.v1', 'cl.mimoHint.v1']);

await step('accueil: trois modes (Solo, Multi asynchrone, Discord / Live), plus aucune mention « asynchrone » seule', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/`);
  for (const name of ['Jouer en Solo', 'Jouer en Multi asynchrone', 'Ouvrir une salle live']) await page.getByRole('button', { name, exact: true }).waitFor(T);
  for (const text of ['CASES IMPRO', 'Dessine. Improvise. Recommence.', 'Toi contre la pièce.', 'Ensemble, chacun à son rythme.', 'Discord / Live']) await seen(page, text);
  const body = await page.locator('body').innerText();
  if (/asynchrone/i.test(body.replace(/Multi asynchrone/g, ''))) throw new Error('« asynchrone » sans « Multi »');
  await shot(page, '01-accueil');
  // Les formats se choisissent derrière un bouton discret, jamais devant.
  if (await page.getByLabel('Format de la BD').count()) throw new Error('format visible par défaut');
  await tap(page, 'Options avancées du Solo');
  const options = await page.getByLabel('Format de la BD').locator('option').allTextContents();
  if (options.length !== 4 || !options[0].startsWith('4 cases · 6 dessins · 2 pile ou face') || !options[3].includes('2 Jokers')) throw new Error(options.join(' | '));
  await shot(page, '02-options-solo');
  // Depuis l'accueil, le bouton lance directement une partie à 4 cases.
  await tap(page, 'Masquer les options avancées du Solo');
  await tap(page, 'Jouer en Solo');
  await page.waitForURL(/#\/solo$/, T);
  await openEditor(page);
  await seen(page, 'Case 1/4');
});

await step('Solo de 4 cases sans compte: 6 dessins, 2 pile ou face, aucune requête, ni Joker, ni stockage de la partie', async () => {
  const { page } = await newPage();
  fake.log.length = 0;
  await page.goto(`${BASE}#/solo`);
  await openEditor(page);
  await seen(page, 'Case 1/4');
  await seen(page, 'À toi de jouer');
  if (await page.locator('.solo-badge').count() || await page.locator('.solo-brief__rule').count()) throw new Error('contrainte sur la première case');
  await shot(page, '03-editeur-intro');
  const trace = await playGame(page, 4);
  await page.waitForTimeout(500);
  if (await page.getByTestId('final-count').innerText() !== '4 cases') throw new Error(await page.getByTestId('final-count').innerText());
  await page.waitForFunction(() => document.querySelectorAll('.solo-sheet img').length === 4, null, T);
  await shot(page, '04-final');
  if (trace.filter(([k]) => k === 'rules').length !== 2) throw new Error('2 pile ou face attendus');
  if (supabaseCalls().length) throw new Error(`requêtes Supabase pendant le Solo: ${supabaseCalls().join(', ')}`);
  const s = await storages(page);
  for (const k of Object.keys(s.local)) if (!ALLOWED_LOCAL.has(k)) throw new Error(`clé locale inattendue: ${k}`);
  for (const v of Object.values(s.local)) if (/iVBOR|data:image|blob:/.test(v)) throw new Error('image dans le stockage local');
  if (Object.keys(s.session).length || s.dbs.length || s.cacheUrls.length) throw new Error(`stockage persistant: ${JSON.stringify({ ...s, local: undefined })}`);
});

await step('export PNG: BD de 4 cases en une seule image portrait 1080 × 1350, en une action, plusieurs fois tant que l\'écran final reste ouvert', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo`);
  await playGame(page, 4);
  for (let n = 0; n < 2; n++) {
    const [dl] = await Promise.all([page.waitForEvent('download', T), tap(page, 'Garder ma BD')]);
    if (!/^[a-z0-9-]+\.png$/.test(dl.suggestedFilename()) || /-sur-/.test(dl.suggestedFilename())) throw new Error(dl.suggestedFilename());
    const buf = readFileSync(await dl.path());
    if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('pas un PNG');
    const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (w !== 1080 || h !== 1350) throw new Error(`image ${w}×${h}`);
    if (await page.getByTestId('sheet-files').count()) throw new Error('liste d\'images affichée pour une seule image');
    await page.getByRole('button', { name: 'Garder ma BD', exact: true }).waitFor(T);
  }
  if (supabaseCalls().length) throw new Error('requêtes Supabase pendant l\'export');
});

// BD de plus de quatre cases: pas de téléchargement automatique; chaque image se récupère seule, dans l'ordre.
const saveSheetImages = async (page, total) => {
  let auto = 0;
  const count = () => { auto += 1; };
  page.on('download', count);
  await tap(page, 'Garder ma BD');
  await page.getByTestId('sheet-files').waitFor(T);
  const imgs = page.getByTestId('sheet-files').locator('img');
  if ((await imgs.count()) !== total) throw new Error(`${await imgs.count()} aperçu(s) pour ${total} images`);
  if (auto) throw new Error('téléchargement automatique d\'une BD de plusieurs images');
  page.off('download', count);
  const names = [];
  for (let k = 1; k <= total; k++) {
    const [dl] = await Promise.all([page.waitForEvent('download', T), tap(page, `Enregistrer l’image ${k} sur ${total}`)]);
    const pad = (n) => String(n).padStart(2, '0');
    if (!new RegExp(`^[a-z0-9-]+-${pad(k)}-sur-${pad(total)}\\.png$`).test(dl.suggestedFilename())) throw new Error(dl.suggestedFilename());
    const path = `${SHOTS}/${dl.suggestedFilename()}`;
    await dl.saveAs(path);
    const buf = readFileSync(path);
    if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(16) !== 1080 || buf.readUInt32BE(20) !== 1350) throw new Error(`${dl.suggestedFilename()}: pas un PNG 1080×1350`);
    names.push(dl.suggestedFilename());
  }
  if ([...names].sort().join() !== names.join()) throw new Error('noms hors ordre');
  if (supabaseCalls().length) throw new Error('requêtes Supabase pendant l\'export');
  return names;
};

await step('Rejouer lance tout de suite une nouvelle partie vierge; Retour à l\'accueil quitte sans rien garder', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo`);
  await playGame(page, 4);
  // BD non gardée: Rejouer demande d'abord confirmation (jamais de perte silencieuse).
  await tap(page, 'Rejouer');
  await seen(page, 'Quitter sans garder ta BD ?');
  await shot(page, '04b-confirmation-sans-export');
  await tap(page, 'Recommencer quand même', page.getByRole('dialog'));
  await openEditor(page);
  await seen(page, 'Case 1/4');
  await openEditor(page);
  await seen(page, 'Voilà ton thème');
  await page.goto(`${BASE}#/solo`);
  await page.reload();
  await openEditor(page);
  await seen(page, 'Case 1/4');
  await openEditor(page);
  await seen(page, 'Voilà ton thème');
});

await step('partie longue (6 cases): Joker expliqué une fois, inverse le verdict sans relancer, consommé; 10 dessins, 4 pile ou face', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo/6`);
  await seen(page, 'Case 1/6');
  await openEditor(page);
  await seen(page, 'Jokers : 1');
  const trace = await playGame(page, 6, { useJoker: true });
  if (trace.filter(([k]) => k === 'rules').length !== 4 || trace.filter(([k]) => k === 'joker').length !== 1) throw new Error(JSON.stringify(trace.map(([k]) => k)));
  if (await page.getByTestId('final-count').innerText() !== '6 cases') throw new Error('6 cases attendues');
  await shot(page, '05-final-6');
});

await step('Solo 6 cases: accepter tous les verdicts garde le Joker intact jusqu\'au bout', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo/6`);
  await openEditor(page);
  await seen(page, 'Jokers : 1');
  await playGame(page, 6);
  if (await page.getByTestId('final-count').innerText() !== '6 cases') throw new Error('6 cases attendues');
  await saveSheetImages(page, 2);
});

await step('Solo 16 cases: quatre images, récupérées une à une, aucune archive', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo/16`);
  await openEditor(page);
  await playGame(page, 16);
  if (await page.getByTestId('final-count').innerText() !== '16 cases') throw new Error('16 cases attendues');
  await saveSheetImages(page, 4);
  if (await page.getByText('.zip').count()) throw new Error('archive proposée');
  await shot(page, '06-final-16-images');
});

await step('abandon: confirmation, « Continuer à jouer » ne perd rien, « Abandonner » ramène à l\'accueil et rien n\'apparaît dans Mes parties', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo`);
  await validate(page, 'Valider ma case', 0);
  await seen(page, 'Deux idées différentes');
  await tap(page, 'Quitter la partie');
  await seen(page, 'Si tu quittes cette partie, ta BD sera définitivement perdue.');
  await tap(page, 'Continuer à jouer');
  await seen(page, 'Deux idées différentes');
  // Le bouton Retour du navigateur demande aussi confirmation.
  await page.goBack();
  await seen(page, 'Si tu quittes cette partie, ta BD sera définitivement perdue.');
  await tap(page, 'Continuer à jouer');
  await tap(page, 'Quitter la partie');
  await tap(page, 'Abandonner la partie');
  await page.waitForURL(/#\/$/, T);
  await seen(page, 'Toi contre la pièce.');
  await page.goto(`${BASE}#/games`);
  await seen(page, 'Mes parties');
  await page.waitForTimeout(800);
  if ((await page.locator('.imp-games').count()) !== 0) throw new Error('une partie Solo apparaît dans Mes parties');
  const s = await storages(page);
  for (const k of Object.keys(s.local)) if (!ALLOWED_LOCAL.has(k) && !/^sb-|supabase/i.test(k)) throw new Error(`clé locale inattendue: ${k}`);
});

if (kind === 'chromium') {
  await step('fermeture ou rechargement en cours de partie: protection du navigateur', async () => {
    const { page } = await newPage();
    await page.goto(`${BASE}#/solo`);
    await validate(page, 'Valider ma case', 0);
    let type = null;
    page.on('dialog', (d) => { type = d.type(); void d.dismiss(); });
    await page.close({ runBeforeUnload: true });
    await new Promise((r) => setTimeout(r, 500));
    if (type !== 'beforeunload') throw new Error(`boîte « ${type} »`);
  });
}

await step('smartphone et tablette: éditeur et écrans sans débordement, grande surface de dessin', async () => {
  for (const [name, opts] of [['tel', PHONE], ['tablette', TABLET]]) {
    const { page } = await newPage(opts);
    await page.goto(`${BASE}#/solo/6`);
    await openEditor(page);
    const box = await page.locator(CANVAS).boundingBox();
    if (box.width < opts.viewport.width * (name === 'tel' ? 0.85 : 0.5)) throw new Error(`${name}: toile de ${Math.round(box.width)} px`);
    if ((await overflow(page)) > 1) throw new Error(`${name}: débordement horizontal de l'éditeur`);
    await shot(page, `06-${name}-editeur`);
    await validate(page, 'Valider ma case', 0);
    await seen(page, 'Deux idées différentes');
    if ((await overflow(page)) > 1) throw new Error(`${name}: débordement des contraintes`);
    await shot(page, `07-${name}-contraintes`);
    await tap(page, 'Commencer par Pile');
    await openEditor(page);
  await seen(page, 'proposition A');
    if ((await overflow(page)) > 1) throw new Error(`${name}: débordement en dessin de proposition`);
    await shot(page, `08-${name}-proposition`);
    await validate(page, 'Valider Pile', 1);
    await openEditor(page);
  await seen(page, 'proposition B');
    await validate(page, 'Valider Face', 2);
    await page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
    if ((await overflow(page)) > 1) throw new Error(`${name}: débordement de l'écran de pièce`);
    await shot(page, `09-${name}-piece`);
    await tap(page, 'Lancer la pièce');
    await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor(T);
    await shot(page, `10-${name}-verdict`);
    if ((await overflow(page)) > 1) throw new Error(`${name}: débordement du verdict`);
  }
});

await step('tour des écrans Solo: accueil, contraintes, verdict, fin, sur téléphone, tablette et ordinateur (portrait et paysage), sans débordement', async () => {
  const devices = [
    ['tel', PHONE], ['tel-paysage', { ...PHONE, viewport: { width: 844, height: 390 } }],
    ['tablette', TABLET], ['tablette-paysage', { ...TABLET, viewport: { width: 1180, height: 820 } }],
    ['bureau', { viewport: { width: 1280, height: 800 } }],
  ];
  for (const [name, opts] of devices) {
    const { page } = await newPage(opts);
    const tapOrClick = (label, scope) => (opts.hasTouch ? tap(page, label, scope) : (scope ?? page).getByRole('button', { name: label, exact: true }).click(T));
    const noOverflow = async (what) => { if ((await overflow(page)) > 1) throw new Error(`${name}: débordement (${what})`); };
    await page.goto(`${BASE}#/`);
    await page.getByRole('button', { name: 'Jouer en Solo', exact: true }).waitFor(T);
    await noOverflow('accueil');
    await shot(page, `12-${name}-accueil`);
    const ready = async () => { await tapOrClick('Je suis prêt !'); await page.locator(CANVAS).waitFor(T); };
    await page.goto(`${BASE}#/solo`);
    await seen(page, 'TON THÈME');
    await noOverflow('briefing de lancement');
    await shot(page, `18-${name}-briefing-lancement`);
    await ready();
    await draw(page, 0);
    await tapOrClick('Valider ma case');
    await tapOrClick('Valider', page.getByRole('dialog'));
    for (let i = 0; i < 2; i++) {
      await page.locator('.solo-card__rule').nth(1).waitFor(T);
      await noOverflow('contraintes');
      if (i === 0) await shot(page, `13-${name}-contraintes`);
      await tapOrClick('Commencer par Pile');
      for (const [label, brief, editor, tag] of [['Valider Pile', 'Proposition Pile (1/2)', 'proposition A', '19-pile'], ['Valider Face', 'Proposition Face (2/2)', 'proposition B', '20-face']]) {
        await seen(page, brief);
        await noOverflow(`briefing ${brief}`);
        if (i === 0) await shot(page, `${tag}-${name}-briefing`);
        await ready();
        await seen(page, editor);
        await draw(page, 1 + i);
        await tapOrClick(label);
        await tapOrClick('Valider', page.getByRole('dialog'));
      }
      await page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
      await noOverflow('avant la pièce');
      if (i === 0) await shot(page, `14-${name}-avant-piece`);
      await tapOrClick('Lancer la pièce');
      await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor(T);
      await noOverflow('verdict');
      if (i === 0) await shot(page, `15-${name}-verdict`);
      await tapOrClick(i === 0 ? 'Case suivante' : 'Dernière case');
    }
    await seen(page, 'À toi de conclure !');
    await noOverflow('briefing de conclusion');
    await shot(page, `21-${name}-briefing-conclusion`);
    await ready();
    await seen(page, 'Trouve-moi une bonne fin');
    await draw(page, 5);
    await tapOrClick('Valider ma case');
    await tapOrClick('Valider', page.getByRole('dialog'));
    await page.waitForFunction(() => document.querySelectorAll('.solo-sheet img').length === 4, null, T);
    await noOverflow('fin');
    await shot(page, `16-${name}-fin`);
    await page.getByRole('button', { name: 'Agrandir la case 1', exact: true }).click(T);
    await page.getByRole('dialog').getByRole('img', { name: 'Case 1' }).waitFor(T);
    await shot(page, `17-${name}-zoom`);
    await page.keyboard.press('Escape');
  }
});

if (process.env.LONG !== '0') {
  await step('format long (16 cases): deux Jokers, progression et planche finale lisibles sur téléphone', async () => {
    const { page } = await newPage();
    await page.goto(`${BASE}#/solo/16`);
    await openEditor(page);
    await seen(page, 'Jokers : 2');
    const trace = await playGame(page, 16, { useJoker: true });
    if (trace.filter(([k]) => k === 'joker').length !== 2) throw new Error('deux Jokers attendus');
    await page.waitForFunction(() => document.querySelectorAll('.solo-sheet img').length === 16, null, T);
    if ((await overflow(page)) > 1) throw new Error('débordement de la planche à 16 cases');
    await shot(page, '18-final-16');
    if (await page.getByTestId('final-count').innerText() !== '16 cases') throw new Error('16 cases attendues');
  });
}

await step('briefings Solo: thème tiré une seule fois, aucun éditeur avant « Je suis prêt ! », Pile et Face repartent de la même case, aucune requête ni stockage', async () => {
  const { page } = await newPage();
  fake.log.length = 0;
  const twice = (loc) => loc.evaluate((el) => { el.click(); el.click(); });
  await page.goto(`${BASE}#/solo`);
  await seen(page, 'TON THÈME');
  await seen(page, 'Case 1/4 — L’introduction');
  await seen(page, 'Aucune contrainte : tu es libre !');
  if (await page.locator(CANVAS).count()) throw new Error('éditeur ouvert avant le briefing de lancement');
  if (await page.locator('.solo-board__slot.is-done').count()) throw new Error('la BD devrait être vide');
  const theme = (await page.locator('.bf-theme strong').innerText()).trim();
  await shot(page, '22-briefing-lancement');
  await twice(READY(page));
  await page.locator(CANVAS).waitFor(T);
  if ((await page.locator('.imp-brief__theme').innerText()).trim() !== theme) throw new Error('le thème a changé à la confirmation');
  await draw(page, 0);
  await tap(page, 'Valider ma case');
  await tap(page, 'Valider', page.getByRole('dialog'));
  await page.locator('.solo-card__rule').nth(1).waitFor(T);
  const rules = await page.locator('.solo-card__rule').allTextContents();
  await shot(page, '23-contraintes');
  await tap(page, 'Commencer par Pile');
  await seen(page, 'Proposition Pile (1/2)');
  if (await page.locator(CANVAS).count()) throw new Error('éditeur ouvert avant le briefing de Pile');
  if ((await page.locator('.bf-constraint .solo-card__rule').innerText()) !== rules[0]) throw new Error('contrainte Pile absente du briefing');
  const recapPile = await page.locator('.bf-recap img').getAttribute('src');
  await seen(page, 'Précédemment…');
  await shot(page, '24-briefing-pile');
  await twice(READY(page));
  await page.locator(CANVAS).waitFor(T);
  await draw(page, 1);
  // Le dessin en cours survit à un retour au premier plan.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(500);
  await tap(page, 'Valider Pile');
  await tap(page, 'Valider', page.getByRole('dialog'));
  await seen(page, 'Proposition Pile validée !');
  await seen(page, 'Elle est verrouillée');
  await seen(page, 'Proposition Face (2/2)');
  if (await page.locator(CANVAS).count()) throw new Error('éditeur ouvert avant le briefing de Face');
  if ((await page.locator('.bf-constraint .solo-card__rule').innerText()) !== rules[1]) throw new Error('contrainte Face absente du briefing');
  if ((await page.locator('.bf-recap img').getAttribute('src')) !== recapPile) throw new Error('Face ne repart pas de la même case survivante que Pile');
  await seen(page, 'Repars de la dernière case survivante');
  await shot(page, '25-briefing-face');
  await twice(READY(page));
  await page.locator(CANVAS).waitFor(T);
  if ((await page.locator('.bf-recap').count()) || (await page.locator('.imp-brief__rule, .solo-brief__rule').innerText()).includes(rules[0])) throw new Error('Face reprend la contrainte de Pile');
  await draw(page, 2);
  await tap(page, 'Valider Face');
  await tap(page, 'Valider', page.getByRole('dialog'));
  // Le verdict suit directement: aucun briefing avant la pièce.
  await page.getByRole('button', { name: 'Lancer la pièce', exact: true }).waitFor(T);
  if (await READY(page).count()) throw new Error('briefing avant le pile ou face');
  await tap(page, 'Lancer la pièce');
  await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor(T);
  await tap(page, 'Case suivante');
  await page.locator('.solo-card__rule').nth(1).waitFor(T);
  if (supabaseCalls().length) throw new Error(`requêtes Supabase pendant les briefings: ${supabaseCalls().join(', ')}`);
  const st = await storages(page);
  for (const k of Object.keys(st.local)) if (!ALLOWED_LOCAL.has(k)) throw new Error(`clé locale inattendue: ${k}`);
  if (Object.keys(st.session).length || st.dbs.length || st.cacheUrls.length) throw new Error('stockage persistant');
});
await step('briefing de conclusion: une seule proposition, aucune contrainte, aucune pièce', async () => {
  const { page } = await newPage();
  await page.goto(`${BASE}#/solo`);
  await validate(page, 'Valider ma case', 0);
  for (let i = 0; i < 2; i++) {
    await page.locator('.solo-card__rule').nth(1).waitFor(T);
    await tap(page, 'Commencer par Pile');
    await validate(page, 'Valider Pile', 1);
    await validate(page, 'Valider Face', 2);
    await tap(page, 'Lancer la pièce');
    await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor(T);
    await tap(page, i === 0 ? 'Case suivante' : 'Dernière case');
  }
  await seen(page, 'À toi de conclure !');
  await seen(page, 'la pièce ne décidera pas à ta place');
  for (const t of ['Une seule proposition', 'Aucune contrainte supplémentaire', 'Aucun pile ou face']) await seen(page, t);
  if (await page.locator(CANVAS).count() || (await page.locator('.solo-badge').count())) throw new Error('éditeur ou contrainte avant le briefing de conclusion');
  if ((await page.locator('.solo-board__slot.is-done').count()) !== 3) throw new Error('trois cases survivantes attendues');
  await shot(page, '26-briefing-conclusion');
  await tap(page, 'Je suis prêt !');
  await seen(page, 'Trouve-moi une bonne fin');
  await draw(page, 5);
  await tap(page, 'Valider ma case');
  await tap(page, 'Valider', page.getByRole('dialog'));
  await seen(page, 'C’est dans la boîte !');
});
await step('mouvement réduit: la pièce révèle le résultat sans animation', async () => {
  const { page } = await newPage({ ...PHONE, reducedMotion: 'reduce' });
  await page.goto(`${BASE}#/solo`);
  await validate(page, 'Valider ma case', 0);
  await seen(page, 'Deux idées différentes');
  await tap(page, 'Commencer par Pile');
  await openEditor(page);
  await seen(page, 'proposition A');
  await validate(page, 'Valider Pile', 1);
  await openEditor(page);
  await seen(page, 'proposition B');
  await validate(page, 'Valider Face', 2);
  await tap(page, 'Lancer la pièce');
  await page.locator('.solo-versus[data-winner="pile"], .solo-versus[data-winner="face"]').waitFor({ timeout: 800 });
  const anim = await page.locator('.toy-coin__disc').evaluate((el) => getComputedStyle(el).animationName);
  if (anim !== 'none') throw new Error(`animation ${anim}`);
});

await step('aucune régression d\'accès: l\'accueil et Mes parties parlent toujours au serveur, pas le Solo', async () => {
  const { page } = await newPage();
  fake.log.length = 0;
  await page.goto(`${BASE}#/`);
  await page.getByRole('button', { name: 'Jouer en Multi asynchrone', exact: true }).waitFor(T);
  await page.waitForTimeout(1500);
  if (!supabaseCalls().length) throw new Error('l\'accueil n\'a contacté aucun serveur (comparaison impossible)');
  fake.log.length = 0;
  await tap(page, 'Jouer en Solo');
  await openEditor(page);
  await validate(page, 'Valider ma case', 0);
  await seen(page, 'Deux idées différentes');
  await page.waitForTimeout(1500);
  if (supabaseCalls().length) throw new Error(`requêtes pendant le Solo lancé depuis l'accueil: ${supabaseCalls().join(', ')}`);
});

if (process.env.OFFLINE !== '0') {
  const dist = '/tmp/dist-solo';
  await new Promise((resolve) => run(['vite', 'build', '--outDir', dist, '--emptyOutDir'], { VITE_BASE: '/caseludiaue/' }).on('exit', resolve));
  const preview = run(['vite', 'preview', '--outDir', dist, '--port', String(PREVIEW), '--strictPort'], { VITE_BASE: '/caseludiaue/' });
  await waitFor(PBASE);
  await step('hors ligne après un premier chargement: une partie Solo complète, sans aucune requête', async () => {
    const { ctx, page } = await newPage();
    const failed = [];
    page.on('requestfailed', (r) => failed.push(r.url()));
    await page.goto(`${PBASE}#/`);
    await page.getByRole('button', { name: 'Jouer en Solo', exact: true }).waitFor(T);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, T);
    await page.waitForTimeout(1500);
    await ctx.setOffline(true);
    await page.goto(`${PBASE}#/solo`);
    // Le journal ne compte que ce qui suit le rechargement hors ligne (une lecture de l'accueil pouvait encore être en vol).
    fake.log.length = 0;
    failed.length = 0;
    await page.reload();
    await openEditor(page);
    await openEditor(page);
  await seen(page, 'Voilà ton thème');
    await playGame(page, 4);
    await shot(page, '11-hors-ligne-final');
    if (supabaseCalls().length || failed.some((u) => u.includes(`:${FAKE_PORT}`))) throw new Error(`requêtes serveur hors ligne: ${[...supabaseCalls(), ...failed].join(', ')}`);
    // L'accueil, lui, prévient que seul le Solo reste jouable.
    await page.goto(`${PBASE}#/`);
    await seen(page, 'Hors connexion : le Solo reste jouable');
  });
  preview.kill();
}

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

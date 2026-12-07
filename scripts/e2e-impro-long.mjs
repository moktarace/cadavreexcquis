// Cases Impro, formats longs en Multi (32 et 64 cases), de bout en bout: vraie application (Vite), vrai SQL des migrations derrière le FAUX
// Supabase de scripts/e2e-server.mjs (jamais un vrai projet).
//  1. création de la salle dans l'interface: options 32 et 64, estimation de durée (exemple 20 à 24 min, deux dessinateurs sans vote),
//     modification des réglages dans le lobby de la régie;
//  2. une partie de 64 cases jouée de la première à la dernière case (quatre dessinateurs avec vote ou pile ou face), la régie, l'écran de
//     diffusion 16:9 et un téléphone observant: progression compacte, jamais plus de quelques images montées, planche paginée, fin de partie,
//     export de la BD en 16 images.
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-long.mjs      (LONG_CASES=32 pour le format 32; PW_BROWSER=webkit)
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { startFakeSupabase } from './e2e-server.mjs';

const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-long';
const PORT = 5210;
const BASE = `http://localhost:${PORT}/`;
const TOTAL = Number(process.env.LONG_CASES ?? 64);
mkdirSync(SHOTS, { recursive: true });

const fake = await startFakeSupabase(54330);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54330', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

/** PNG 320×240 distinct par dessin. */
function png(seed) {
  const w = 320, h = 240;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const stripe = ((x + y * 2 + seed * 37) % 64) < 8;
      raw[o] = stripe ? 40 : (seed * 53 + x / 2) % 256;
      raw[o + 1] = stripe ? 20 : (seed * 29 + y) % 256;
      raw[o + 2] = stripe ? 90 : (seed * 97 + 120) % 256;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const results = [];
const browser = await engine.launch();
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 800 }, acceptDownloads: true };
const TV = { viewport: { width: 1280, height: 720 } };
const contexts = [];
const newPage = async (opts) => {
  const ctx = await browser.newContext({ acceptDownloads: true, ...opts });
  contexts.push(ctx);
  const page = await ctx.newPage();
  // Compte des images montées en même temps et des URL d'objets: preuve que les formats longs ne chargent pas toute la BD.
  await page.addInitScript(() => {
    window.__probe = { maxImgs: 0 };
    setInterval(() => { window.__probe.maxImgs = Math.max(window.__probe.maxImgs, document.images.length); }, 120);
  });
  return { ctx, page };
};
const shot = async (page, name) => { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const step = async (name, fn) => {
  try { await fn(); results.push(`PASS ${name}`); } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split('\n')[0]} @${(String(e.stack).match(/long\.mjs:(\d+)/) ?? [])[1]}`);
    let i = 0;
    for (const c of contexts) for (const pg of c.pages()) await pg.screenshot({ path: `${SHOTS}/echec-${results.length}-${i++}.png` }).catch(() => undefined);
  }
};
const T = { timeout: 30_000 };
const seen = (page, text) => page.getByText(text, { exact: false }).first().waitFor(T);
const click = (page, name, scope) => (scope ?? page).getByRole('button', { name, exact: true }).click(T);
const q = async (sql, params) => (await fake.db.query(sql, params)).rows;
const maxImgs = (page) => page.evaluate(() => window.__probe.maxImgs);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const frameOverflow = (page) => page.evaluate(() => {
  const f = document.querySelector('.imp-d-frame').getBoundingClientRect();
  return [...document.querySelectorAll('.imp-d-frame *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.bottom > f.bottom + 2 || r.right > f.right + 2 || r.left < f.left - 2 || r.top < f.top - 2); }).slice(0, 3).map((el) => `${el.className || el.tagName}`).join(' | ');
});
const setNickname = async (page, name) => {
  const input = page.getByLabel('Pseudonyme');
  await input.waitFor(T);
  await input.fill(name);
  await click(page, 'Enregistrer');
  await page.getByRole('button', { name: 'Enregistré' }).waitFor(T);
};
const fmt = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`; };
const range = (n, players, draw, vote) => {
  const base = draw + (players >= 3 ? vote : 0);
  const low = n * (base + 60); const high = n * (base + 120);
  return Math.round(high / 60) < 60 ? `${Math.round(low / 60)} à ${Math.round(high / 60)} min` : `${fmt(low)} à ${fmt(high)}`;
};

// ───────────── 1. Création et lobby ─────────────
const host = await newPage(DESKTOP);
let gameId, invite, displayToken, hostId;
await step('création Multi dans l\'interface: options 32 et 64 cases, estimation exacte (20 à 24 min par défaut, deux dessinateurs sans vote), plus aucune trace de Discord', async () => {
  await host.page.goto(`${BASE}#/`);
  await click(host.page, 'Ouvrir une salle Multi');
  await host.page.getByLabel('Nombre de cases').waitFor(T);
  const options = await host.page.getByLabel('Nombre de cases').locator('option').allTextContents();
  if (options.join() !== '4 cases,8 cases,16 cases,32 cases,64 cases') throw new Error(options.join());
  const est = () => host.page.getByTestId('duration-range').innerText().then((t) => t.trim());
  if ((await est()) !== '20 à 24 min') throw new Error(`défaut: ${await est()}`);
  await host.page.getByLabel('Dessinateurs au plus').selectOption('2');
  if ((await est()) !== range(4, 2, 180, 60) || range(4, 2, 180, 60) !== '16 à 20 min') throw new Error(`deux dessinateurs: ${await est()}`);
  if (!(await host.page.getByTestId('duration-estimate').innerText()).includes('sans vote')) throw new Error('hypothèse « sans vote » absente');
  await host.page.getByLabel('Dessinateurs au plus').selectOption('4');
  for (const n of [8, 16, 32, 64]) {
    await host.page.getByLabel('Nombre de cases').selectOption(String(n));
    if ((await est()) !== range(n, 4, 180, 60)) throw new Error(`${n} cases: ${await est()}`);
    const long = /Format longue durée/.test(await host.page.getByTestId('duration-estimate').innerText());
    if (long !== (n >= 32)) throw new Error(`${n}: badge longue durée`);
  }
  if ((await est()) !== '5 h 20 à 6 h 24') throw new Error(`64 cases: ${await est()}`);
  if (await host.page.getByTestId('solo-unsaved').count()) throw new Error('rappel Solo affiché en Multi');
  await shot(host.page, '01-creation-64-cases');
  if (/discord/i.test(await host.page.locator('body').innerText())) throw new Error('Discord');
  await host.page.getByLabel('Nombre de cases').selectOption(String(TOTAL));
  await click(host.page, 'Créer la salle');
  await host.page.waitForURL(/#\/host\//, T);
  const [g] = await q('select id, invite_token, display_token, host_id, total_cases from impro_games order by created_at desc limit 1');
  ({ id: gameId, invite_token: invite, display_token: displayToken, host_id: hostId } = g);
  if (g.total_cases !== TOTAL) throw new Error(`${g.total_cases} cases en base`);
  await seen(host.page, 'On attend les dessinateurs');
});

await step('lobby de la régie: durée estimée, modification du nombre de cases (32 puis retour), estimation recalculée', async () => {
  await seen(host.page, 'Durée estimée');
  await host.page.getByLabel('Nombre de cases').selectOption('32');
  await click(host.page, 'Enregistrer les réglages');
  await host.page.getByRole('button', { name: 'Réglages enregistrés' }).waitFor(T);
  if ((await q('select total_cases from impro_games where id = $1', [gameId]))[0].total_cases !== 32) throw new Error('32 cases non enregistrées');
  if ((await host.page.getByTestId('duration-range').innerText()).trim() !== range(32, 4, 180, 60)) throw new Error('estimation du lobby');
  await host.page.getByLabel('Nombre de cases').selectOption(String(TOTAL));
  await click(host.page, 'Enregistrer les réglages');
  await host.page.getByRole('button', { name: 'Réglages enregistrés' }).waitFor(T);
  if ((await q('select total_cases from impro_games where id = $1', [gameId]))[0].total_cases !== TOTAL) throw new Error('retour aux 64 cases');
});

// ───────────── 2. La partie ─────────────
const users = [hostId];
const p1 = await newPage(MOBILE);
const tv = await newPage(TV);
const rpc = async (uid, fn, args = []) => {
  await fake.db.query('delete from rate_limits');
  return (await fake.db.as(uid, `select public.${fn}(${args.map((_, k) => `$${k + 1}`)}) r`, args))[0].r;
};
let seed = 0;
const submit = async (uid, pos) => {
  const sub = crypto.randomUUID();
  const path = `${uid}/${gameId}/${sub}.png`;
  await fake.db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, uid]);
  fake.files.set(`impro/${path}`, png(seed++));
  return rpc(uid, 'impro_submit_proposal', [gameId, pos, sub, path]);
};
const hostStep = (s) => rpc(hostId, 'impro_host_step', [gameId, s]);

await step('mise en place: animateur qui dessine, un téléphone, deux autres dessinateurs, écran de diffusion', async () => {
  await p1.page.goto(`${BASE}#/join/${invite}`);
  await setNickname(p1.page, 'Lou');
  await click(p1.page, 'Rejoindre la partie');
  await seen(p1.page, 'dessinateurs');
  let lou;
  for (let i = 0; i < 40 && !lou; i++) {
    [lou] = await q('select user_id from impro_players where game_id = $1 and user_id <> $2', [gameId, hostId]);
    if (!lou) await new Promise((r) => setTimeout(r, 500));
  }
  users.push(lou.user_id);
  for (const n of ['Max', 'Noa']) {
    const [{ id }] = await q('insert into auth.users default values returning id');
    await q('update profiles set nickname = $1 where id = $2', [n, id]);
    await rpc(id, 'impro_join', [invite]);
    users.push(id);
  }
  if (new Set(users).size !== 4) throw new Error(`${users.length} dessinateurs distincts attendus`);
  await tv.page.goto(`${BASE}#/display/${displayToken}`);
  await seen(tv.page, 'Scanne le code');
  await seen(host.page, '4/');
  await hostStep('lobby');
  await seen(tv.page, 'Dessinez la case 1');
});

let probeDone = false;
const checkpoint = async (pos) => {
  // Case `pos` en cours de dessin: `pos - 1` cases survivantes déjà placées.
  const done = pos - 1;
  const expectCount = `Case ${pos}/${TOTAL}`;
  await tv.page.waitForTimeout(800);
  for (const [who, page] of [['régie', host.page], ['téléphone', p1.page], ['écran', tv.page]]) {
    await seen(page, expectCount);
    // Le téléphone en plein dessin n'a que la bannière « Case N/64 » de l'éditeur et l'accès à la BD jusqu'ici.
    if (who === 'téléphone') await page.getByRole('button', { name: /^La BD jusqu’ici/ }).first().waitFor(T);
    else {
      await page.getByTestId('long-progress').first().waitFor(T);
      if ((await page.getByRole('progressbar', { name: 'Progression de la BD' }).first().getAttribute('aria-valuenow')) !== String(done)) throw new Error(`${who}: barre de progression`);
    }
    const slots = await page.locator('.imp-strip__slot').count();
    if (slots > 0) throw new Error(`${who}: ${slots} cases de la planche montées sans consultation`);
    const imgs = await page.evaluate(() => document.images.length);
    if (imgs > 16) throw new Error(`${who}: ${imgs} images montées`);
  }
  if ((await host.page.locator('.lf__thumb').count()) !== Math.min(4, done)) throw new Error('régie: dernières cases');
  if ((await tv.page.locator('.imp-dlong__tail li').count()) !== Math.min(4, done)) throw new Error('écran: dernières cases');
  { const o = await frameOverflow(tv.page); if (o) throw new Error(`écran: débordement du cadre 16:9: ${o}`); }
  if ((await overflow(p1.page)) > 0 || (await overflow(host.page)) > 0) throw new Error('débordement horizontal');
};

const consult = async (page, pos, label) => {
  // « La BD jusqu'ici » : planche par groupes de 16, une page montée à la fois, retour possible aux pages précédentes.
  await page.getByRole('button', { name: /^La BD jusqu’ici/ }).first().click(T);
  const dlg = page.getByRole('dialog');
  const pager = dlg.getByTestId('page-label').first();
  await pager.waitFor(T);
  const page0 = Math.floor((pos - 2) / 16); // la page de la dernière case retenue
  const from = page0 * 16 + 1;
  const to = Math.min(page0 * 16 + 16, TOTAL);
  if (!(await pager.innerText()).startsWith(`Cases ${from} à ${to} · ${page0 + 1}/${TOTAL / 16}`)) throw new Error(`${label}: ${await pager.innerText()}`);
  if ((await dlg.locator('.imp-strip__slot').count()) !== to - from + 1) throw new Error(`${label}: emplacements de la page`);
  if ((await dlg.locator('.imp-strip__slot img').count()) > 16) throw new Error(`${label}: plus de 16 images`);
  // Page précédente si elle existe, sinon la suivante (la première page n'a pas de « précédentes »).
  const other = page0 > 0 ? page0 : page0 + 2;
  await dlg.getByRole('button', { name: page0 > 0 ? 'Cases précédentes' : 'Cases suivantes' }).click(T);
  if (page0 > 0) await dlg.locator('.imp-strip__slot img').first().waitFor(T);
  if (!(await dlg.getByTestId('page-label').first().innerText()).includes(`${other}/${TOTAL / 16}`)) throw new Error(`${label}: page voisine`);
  await shot(page, `${label}-planche-page-precedente`);
  await dlg.getByRole('button', { name: 'Fermer' }).last().click(T);
  await dlg.waitFor({ state: 'detached', timeout: 30_000 });
};

const votePos = async (pos, names) => {
  for (let i = 0; i < names.length; i++) {
    const target = pos % 2 ? names[(i + 1) % names.length] : names[1 === i ? 2 : 1];
    if (target === names[i]) continue; // jamais son propre dessin
    const [{ id }] = await q('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [gameId, pos, target]);
    await rpc(names[i], 'impro_vote', [gameId, pos, id]);
  }
};

const t0 = Date.now();
await step(`partie de ${TOTAL} cases jouée jusqu'au bout (quatre dessinateurs): ${TOTAL} cases, aucune case manquante, progression compacte aux points de contrôle`, async () => {
  const mids = [3, Math.floor(TOTAL / 2) + 1, TOTAL];
  for (let pos = 1; pos <= TOTAL; pos++) {
    if (mids.includes(pos) && pos > 1) {
      await seen(tv.page, `Dessinez la case ${pos}`);
      await checkpoint(pos);
      if (pos === mids[1]) {
        await consult(host.page, pos, '02-regie');
        await consult(p1.page, pos, '03-telephone');
        await shot(tv.page, '04-ecran-diffusion-dessin');
        await shot(host.page, '05-regie-dessin');
        await shot(p1.page, '06-telephone-dessin');
      }
    }
    for (const u of users) await submit(u, pos);
    await hostStep('drawing');
    await hostStep('reveal');
    if (pos === mids[1]) await shot(tv.page, '07-ecran-diffusion-propositions');
    await votePos(pos, users);
    await hostStep('voting');
    if (pos === mids[1]) await seen(tv.page, 'Égalité').catch(() => undefined);
    await hostStep('result_hidden');
    if (pos === mids[1]) {
      await seen(tv.page, 'La case survivante');
      await tv.page.locator('.imp-dlong--foot').waitFor(T);
      await tv.page.waitForTimeout(1500);
      { const o = await frameOverflow(tv.page); if (o) throw new Error(`écran, verdict: débordement du cadre 16:9: ${o}`); }
      await shot(tv.page, '08-ecran-diffusion-verdict');
    }
    await hostStep('result');
  }
  const [{ status, n }] = await q("select g.status, (select count(*)::int from impro_results r where r.game_id = g.id) n from impro_games g where id = $1", [gameId]);
  if (status !== 'finished' || n !== TOTAL) throw new Error(`${status} ${n}`);
  const pos = (await q('select position from impro_results where game_id = $1 order by position', [gameId])).map((r) => r.position);
  if (pos.join() !== Array.from({ length: TOTAL }, (_, i) => i + 1).join()) throw new Error('ordre des cases');
});
const gameSeconds = ((Date.now() - t0) / 1000).toFixed(0);

await step('fin de partie: écran de diffusion (compteur, barre pleine, huit dernières cases, crédits), régie et téléphone, sans mosaïque de 64 images', async () => {
  // Le téléphone n'a envoyé aucun dessin (tout passe par l'API): « Voir la suite » le ramène à l'état de la partie.
  for (let i = 0; i < 40 && !(await p1.page.getByText('La BD est terminée').count()); i++) {
    await p1.page.getByRole('button', { name: 'Voir la suite', exact: true }).click({ timeout: 1500 }).catch(() => undefined);
    await p1.page.waitForTimeout(400);
  }
  await seen(tv.page, 'La BD est terminée');
  await tv.page.waitForTimeout(900);
  await seen(tv.page, `${TOTAL} cases`);
  if ((await tv.page.locator('.imp-dlong__tail li').count()) !== 8) throw new Error('huit dernières cases attendues');
  { const o = await frameOverflow(tv.page); if (o) throw new Error(`débordement du cadre 16:9: ${o}`); }
  if ((await tv.page.getByRole('progressbar').first().getAttribute('aria-valuenow')) !== String(TOTAL)) throw new Error('barre pleine');
  await seen(tv.page, 'Dessinée par');
  await shot(tv.page, '09-ecran-diffusion-fin');
  for (const page of [host.page, p1.page]) {
    await seen(page, 'La BD est terminée');
    if ((await page.locator('.imp-strip__slot').count()) > 16) throw new Error('mosaïque de 64 cases sur un écran de fin');
  }
  await shot(host.page, '10-regie-fin');
  await shot(p1.page, '11-telephone-fin');
  for (const [who, p] of [['écran', tv.page], ['régie', host.page], ['téléphone', p1.page]]) {
    const m = await maxImgs(p);
    if (m > 40) throw new Error(`${who}: jusqu'à ${m} images montées en même temps`);
    console.log(`  ${who}: ${m} <img> au plus en ${TOTAL} cases`);
  }
});

await step(`export final de ${TOTAL} cases: ${TOTAL / 4} images portrait, récupérées une à une (téléphone puis régie), sans archive, dans l'ordre`, async () => {
  const N = TOTAL / 4;
  const t1 = Date.now();
  for (const [who, page] of [['téléphone', p1.page], ['régie', host.page]]) {
    await page.getByRole('button', { name: 'Exporter la BD finale (PNG)', exact: true }).click(T);
    await page.getByTestId('sheet-files').waitFor(T);
    if ((await page.getByTestId('sheet-files').locator('img').count()) !== N) throw new Error(`${who}: ${N} aperçus attendus`);
    const names = [];
    for (let k = 1; k <= N; k++) {
      // Chromium (automatisé) abandonne parfois le 11e téléchargement d'une même page, même sur une page de test minimale: un seul nouvel essai.
      const grab = () => Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByRole('button', { name: `Enregistrer l’image ${k} sur ${N}`, exact: true }).click(T)]);
      const [dl] = await grab().catch(() => grab()).catch((e) => { throw new Error(`${who}, image ${k}: ${String(e.message).split('\n')[0]}`); });
      const pad = (n) => String(n).padStart(2, '0');
      if (!new RegExp(`^[a-z0-9-]+-${pad(k)}-sur-${pad(N)}\\.png$`).test(dl.suggestedFilename())) throw new Error(dl.suggestedFilename());
      const path = `${SHOTS}/${who}-${dl.suggestedFilename()}`;
      await dl.saveAs(path);
      const b = readFileSync(path);
      if (b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(16) !== 1080 || b.readUInt32BE(20) !== 1350) throw new Error(`${path}: pas un PNG 1080×1350`);
      names.push(dl.suggestedFilename());
    }
    if ([...names].sort().join() !== names.join()) throw new Error('noms hors ordre');
  }
  console.log(`  export ${N} images × 2 appareils: ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  await shot(host.page, '12-export-images');
});

await step('tablette et ordinateur: écran de diffusion final ouvert après coup, compteur et huit dernières cases sans débordement', async () => {
  for (const [name, opts] of [['tablette', TABLET], ['ordinateur', DESKTOP]]) {
    const t = await newPage(opts);
    await t.page.goto(`${BASE}#/display/${displayToken}`);
    await seen(t.page, 'La BD est terminée');
    await t.page.locator('.imp-dlong--final .imp-dlong__tail li').first().waitFor(T);
    await t.page.waitForTimeout(900);
    if ((await t.page.locator('.imp-dlong--final .imp-dlong__tail li').count()) !== 8) throw new Error(`${name}: huit cases attendues`);
    if ((await overflow(t.page)) > 0) throw new Error(`${name}: débordement horizontal`);
    const o = await frameOverflow(t.page);
    if (o) throw new Error(`${name}: débordement du cadre: ${o}`);
    await shot(t.page, `13-ecran-diffusion-fin-${name}`);
  }
});

console.log(`  partie de ${TOTAL} cases (fin de la case 1 à la fin, ${users.length} dessinateurs, navigateurs branchés): ${gameSeconds} s`);
await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

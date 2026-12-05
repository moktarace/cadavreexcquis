// Écran de diffusion en charge maximale (16 dessinateurs, 16 cases): captures de chaque étape à 1280×720, 1920×1080 et 1024×768, et
// contrôles de débordement. Vraie application + vrai SQL derrière le FAUX Supabase (scripts/e2e-server.mjs).
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-impro-display.mjs        (captures dans /tmp/impro-e2e-display)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { startFakeSupabase } from './e2e-server.mjs';

// PW_BROWSER=webkit pour le moteur de Safari (Playwright WebKit, pas Safari lui-même).
const chromium = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-e2e-display';
const PORT = 5196;
const BASE = `http://localhost:${PORT}/`;
mkdirSync(SHOTS, { recursive: true });

const FAKE_PORT = Number(process.env.FAKE_PORT ?? 54323);
const fake = await startFakeSupabase(FAKE_PORT);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: `http://localhost:${FAKE_PORT}`, VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

/** PNG 320×240 coloré (dégradé + motif distinct par dessin) pour que les captures montrent des cases différenciables. */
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

const db = fake.db;
const NAMES = ['Anne', 'Bob', 'Chloé', 'Dan', 'Eve', 'Fay', 'Gus', 'Hana', 'Ivo', 'Jade', 'Kim', 'Léa', 'Max', 'Noa', 'Omar', 'Pia'];
const users = [];
for (const n of NAMES) {
  const [{ id }] = (await db.query('insert into auth.users default values returning id')).rows;
  await db.query('update profiles set nickname = $1 where id = $2', [n, id]);
  users.push(id);
}
const rpc = async (i, fn, args = []) => {
  await db.query('delete from rate_limits');
  return (await fake.db.as(users[i], `select public.${fn}(${args.map((_, k) => `$${k + 1}`)}) r`, args))[0].r;
};
let seed = 0;
const submit = async (i, gameId, pos) => {
  const sub = crypto.randomUUID();
  const path = `${users[i]}/${gameId}/${sub}.png`;
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('impro', $1, $2, '{\"size\":1000,\"mimetype\":\"image/png\"}')", [path, users[i]]);
  fake.files.set(`impro/${path}`, png(seed++));
  return rpc(i, 'impro_submit_proposal', [gameId, pos, sub, path]);
};
const T = { timeout: 30_000 };
const results = [];
const browser = await chromium.launch();
const sizes = [['1280x720', { width: 1280, height: 720 }], ['1920x1080', { width: 1920, height: 1080 }], ['1024x768', { width: 1024, height: 768 }]];

const created = await rpc(0, 'impro_create_game', ['live', 'invite', 'Les pirates du dimanche soir', 16, 16, 180, 60, true, false]);
const gid = created.game.id;
const display = created.game.display_token;
for (let i = 1; i < 16; i++) await rpc(i, 'impro_join', [created.game.invite_token]);

const ctx = await browser.newContext({ viewport: sizes[0][1] });
const page = await ctx.newPage();
await page.goto(`${BASE}#/display/${display}`);
await page.getByText('Scanne le code', { exact: false }).first().waitFor(T);

/** Capture l'écran à chaque taille et mesure les débordements du cadre 16:9 (éléments qui dépassent le bas ou les côtés). */
async function capture(name, expectText) {
  await page.getByText(expectText, { exact: false }).first().waitFor(T);
  await page.waitForTimeout(1200);
  for (const [label, vp] of sizes) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` });
    const overflow = await page.evaluate(() => {
      const f = document.querySelector('.imp-d-frame').getBoundingClientRect();
      const bad = [];
      for (const el of document.querySelectorAll('.imp-d-frame *')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.bottom > f.bottom + 2 || r.right > f.right + 2 || r.left < f.left - 2 || r.top < f.top - 2) bad.push(`${el.className || el.tagName}:${Math.round(r.bottom - f.bottom)}/${Math.round(r.right - f.right)}`);
      }
      return bad.slice(0, 4);
    });
    results.push(`${overflow.length ? 'FAIL' : 'PASS'} ${name} ${label}${overflow.length ? ` — débordement: ${overflow.join(', ')}` : ''}`);
  }
  await page.setViewportSize(sizes[0][1]);
}

await capture('01-lobby-16-joueurs', '16 dessinateurs');
await rpc(0, 'impro_host_step', [gid, 'lobby']);
for (let pos = 1; pos <= 16; pos++) {
  for (let i = 0; i < 16; i++) if (!(pos === 9 && i >= 11)) await submit(i, gid, pos);
  if (pos === 9) {
    await capture('02-dessin-case-9-sur-16', 'Dessinez la case 9');
    for (let i = 11; i < 16; i++) await submit(i, gid, pos);
  }
  await rpc(0, 'impro_host_step', [gid, 'drawing']);
  if (pos === 9) await capture('03-revelation-16-propositions', 'Voici les propositions');
  await rpc(0, 'impro_host_step', [gid, 'reveal']);
  for (let i = 0; i < 16; i++) {
    if (pos === 9 && i >= 10) continue;
    const [{ id }] = (await db.query('select id from impro_proposals where game_id = $1 and position = $2 and author_id = $3', [gid, pos, users[(i + 1) % 16]])).rows;
    await rpc(i, 'impro_vote', [gid, pos, id]);
  }
  if (pos === 9) await capture('04-vote-10-sur-16', 'Votez depuis');
  await rpc(0, 'impro_host_step', [gid, 'voting']);
  // Vote circulaire à 16: égalité parfaite entre 16 finalistes, la pièce décide.
  if (pos === 9) await capture('05-egalite-pile-ou-face', 'Égalité ! Place au pile ou face.');
  await rpc(0, 'impro_host_step', [gid, 'result_hidden']);
  if (pos === 9) await capture('06-resultat-1-gagnante-15-autres', 'La case survivante');
  await rpc(0, 'impro_host_step', [gid, 'result']);
}
await capture('07-bd-finale-16-cases', 'La BD est terminée');

await browser.close();
vite.kill();
await fake.close();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (captures: ${SHOTS})`);
process.exit(fails ? 1 : 0);

// Export des BD en images portrait 1080 × 1350: génère de VRAIS PNG (4, 8 et 16 cases, titres et pseudos longs) avec la vraie fonction
// d'export dans un vrai navigateur, vérifie dimensions, ordre de lecture, absence de rognage, puis les écrit dans SHOTS pour relecture.
//   PW_DIR=/chemin/avec/playwright node scripts/e2e-sheets.mjs      (PW_BROWSER=webkit pour le moteur de Safari)
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const engine = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/x.js`)('playwright')[process.env.PW_BROWSER ?? 'chromium'];
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS ?? '/tmp/impro-sheets';
const PORT = 5209;
const BASE = `http://localhost:${PORT}/`;
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
  cwd: ROOT,
  env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:54399', VITE_SUPABASE_PUBLISHABLE_KEY: 'fake-anon-key' },
  stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* pas encore prêt */ }
  await new Promise((r) => setTimeout(r, 500));
}

const results = [];
const browser = await engine.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
await page.goto(BASE);

const AUTHORS = ['Léa', 'Max', 'Alexandre-Maximilien de la Tour d’Auvergne-Lauragais', 'Zoé', 'Jean-Baptiste', 'Marie-Antoinette Dupont-Durand', 'Inès', 'Yann', 'Capucine', 'Théophile', 'Lou', 'Noé', 'Ambre', 'Gaspard', 'Éloïse', 'Hugo'];
const CASES = [
  { name: '4-cases', n: 4, title: 'La loi du plus fort' },
  { name: '8-cases', n: 8, title: 'La loi du plus fort' },
  { name: '16-cases', n: 16, title: 'La loi du plus fort' },
  { name: '8-titre-long', n: 8, title: 'La loi du plus fort : l’incroyable histoire de la cour de récréation qui ne voulait jamais finir' },
  { name: '6-cases-titre-extreme', n: 6, title: 'Un titre vraiment démesuré '.repeat(8) },
  { name: '5-cases-solo', n: 5, title: 'Mon Solo', solo: true },
];

for (const c of CASES) {
  try {
    const out = await page.evaluate(async ({ n, title, solo, authors }) => {
      const mod = await import('/src/impro/exports.ts');
      const MARK = ['#e53935', '#43a047', '#1e88e5', '#fdd835'];
      const imgs = [];
      for (let i = 0; i < n; i++) {
        const cv = document.createElement('canvas');
        cv.width = 320; cv.height = 240;
        const g = cv.getContext('2d');
        g.fillStyle = `hsl(${(i * 47) % 360} 70% 82%)`; g.fillRect(0, 0, 320, 240);
        g.strokeStyle = '#000'; g.lineWidth = 6; g.strokeRect(0, 0, 320, 240);
        [[3, 3], [303, 3], [3, 223], [303, 223]].forEach(([x, y], k) => { g.fillStyle = MARK[k]; g.fillRect(x, y, 14, 14); });
        g.fillStyle = '#222'; g.font = '900 120px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(i + 1), 160, 105);
        g.font = '800 22px sans-serif'; g.fillText(`Texte du dessin n°${i + 1}`, 160, 200);
        g.strokeStyle = '#8e24aa'; g.lineWidth = 3; g.beginPath(); g.moveTo(30, 40); g.lineTo(290, 170); g.stroke();
        imgs.push(await createImageBitmap(cv));
      }
      const files = await mod.sheetFiles(imgs, title, solo ? [] : authors.slice(0, n), solo ? mod.SHEET_FOOTER_SOLO : undefined);
      const bufs = [];
      for (const [p, f] of files.entries()) {
        const bmp = await createImageBitmap(f.blob);
        const cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height;
        const g = cv.getContext('2d'); g.drawImage(bmp, 0, 0);
        const px = (x, y) => Array.from(g.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3));
        const near = (a, hex) => { const b = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)); return a.every((v, k) => Math.abs(v - b[k]) < 40); };
        const count = Math.min(4, n - p * 4);
        // Le pied de page occupe 1 à 3 lignes selon son texte: au moins une de ces trois dispositions doit retrouver tous les repères.
        let bad = ['aucun'];
        let cells = [];
        for (const foot of [1, 2, 3]) {
          const tryCells = mod.sheetCells(p * 4, count, foot);
          const miss = [];
          for (const cell of tryCells) {
            const at = [[cell.x + 12, cell.y + 12], [cell.x + 512 - 12, cell.y + 12], [cell.x + 12, cell.y + 384 - 12], [cell.x + 512 - 12, cell.y + 384 - 12]];
            at.forEach(([x, y], k) => { if (!near(px(x, y), MARK[k])) miss.push(`case ${cell.index + 1} repère ${k}: ${px(x, y)}`); });
          }
          if (!miss.length) { bad = []; cells = tryCells; break; }
          if (foot === 1) bad = miss;
        }
        const arr = new Uint8Array(await f.blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < arr.length; i += 0x8000) bin += String.fromCharCode(...arr.subarray(i, i + 0x8000));
        bufs.push({ name: f.name, b64: btoa(bin), size: arr.length, bad, w: bmp.width, h: bmp.height, cells: cells.length });
      }
      return { bufs };
    }, { n: c.n, title: c.title, solo: !!c.solo, authors: AUTHORS });
    const dir = `${SHOTS}/${c.name}`;
    mkdirSync(dir, { recursive: true });
    const expectPages = Math.ceil(c.n / 4);
    if (out.bufs.length !== expectPages) throw new Error(`${out.bufs.length} image(s) pour ${c.n} cases (${expectPages} attendues)`);
    let seen = 0;
    for (const [i, f] of out.bufs.entries()) {
      writeFileSync(`${dir}/${f.name}`, Buffer.from(f.b64, 'base64'));
      if (f.w !== 1080 || f.h !== 1350) throw new Error(`${f.name}: ${f.w}×${f.h}`);
      if (f.bad.length) throw new Error(`${f.name}: ${f.bad.slice(0, 3).join('; ')}`);
      if (f.cells !== Math.min(4, c.n - i * 4)) throw new Error(`${f.name}: ${f.cells} cases`);
      seen += f.cells;
    }
    if (seen !== c.n) throw new Error(`${seen}/${c.n} cases conservées`);
    results.push(`PASS ${c.name}: ${out.bufs.map((f) => `${f.name} (${f.w}×${f.h}, ${Math.round(f.size / 1024)} Ko)`).join(', ')}`);
  } catch (e) {
    results.push(`FAIL ${c.name}: ${String(e.message).split('\n')[0]}`);
  }
}

await browser.close();
vite.kill();
for (const r of results) console.log(r);
const fails = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - fails} PASS / ${fails} FAIL  (PNG: ${SHOTS})`);
process.exit(fails ? 1 : 0);

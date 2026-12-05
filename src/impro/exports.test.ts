import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RIGHTS_NOTICE, archivePlan, creditsText, exportScopes, safeName } from './exports';
import type { ImproProposal, ImproView } from './types';
import { crc32, zipStore } from './zip';

const prop = (over: Partial<ImproProposal>): ImproProposal => ({ id: 'p', position: 1, label: 'A', image_path: 'u/g/s.png', mine: false, author: null, votes: null, selected: null, ...over });

/** Lecteur de ZIP indépendant de l'écriture: parcourt le répertoire central et vérifie les sommes de contrôle. */
function readZip(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(dv.getUint32(end, true)).toBe(0x06054b50);
  const count = dv.getUint16(end + 10, true);
  let at = dv.getUint32(end + 16, true);
  const out: Record<string, Uint8Array> = {};
  for (let i = 0; i < count; i++) {
    expect(dv.getUint32(at, true)).toBe(0x02014b50);
    const crc = dv.getUint32(at + 16, true);
    const size = dv.getUint32(at + 24, true);
    const nameLen = dv.getUint16(at + 28, true);
    const local = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    expect(dv.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    out[name] = data;
    at += 46 + nameLen;
  }
  return out;
}

describe('archive ZIP', () => {
  it('calcule le CRC-32 standard', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('se relit à l’identique, noms accentués compris', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250, 251, 252]);
    const files = [{ name: 'case-01_A_Léa.png', data: png }, { name: 'credits.txt', data: new TextEncoder().encode('Crédits ✓') }, { name: 'vide.bin', data: new Uint8Array() }];
    const out = readZip(zipStore(files));
    expect(Object.keys(out)).toEqual(files.map((f) => f.name));
    expect([...out['case-01_A_Léa.png']!]).toEqual([...png]);
    expect(new TextDecoder().decode(out['credits.txt'])).toBe('Crédits ✓');
  });

  it('est acceptée par un outil d’archive du système (unzip -t)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-'));
    const file = join(dir, 'test.zip');
    writeFileSync(file, zipStore([{ name: 'a.png', data: new Uint8Array(5000).map((_, i) => i % 251) }, { name: 'é.txt', data: new TextEncoder().encode('ok') }]));
    let result = '';
    try {
      result = execFileSync('unzip', ['-t', file], { encoding: 'utf8' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    expect(result).toMatch(/No errors detected/);
  });
});

describe('plan d’export', () => {
  const view = {
    theme: 'Pirates / en pyjama',
    expires_at: null,
    proposals: [
      prop({ id: '1', position: 1, label: 'B', author: 'Lou', votes: 2, selected: true, image_path: 'a/g/1.png' }),
      prop({ id: '2', position: 1, label: 'A', author: 'Max', votes: 1, selected: false, mine: true, image_path: 'a/g/2.png' }),
      prop({ id: '3', position: 2, label: 'A', author: null, votes: null, selected: null, image_path: 'a/g/3.png' }),
      prop({ id: '4', position: 2, label: null, mine: true, image_path: 'a/g/4.png' }),
    ],
    cases: [{ position: 1, proposal_id: '1', label: 'B', image_path: 'a/g/1.png', author: 'Lou', votes: 2, method: 'majority' as const, coin: null }],
  };

  it('nomme chaque fichier par case, lettre, issue et auteur (seulement s’il est connu)', () => {
    expect(archivePlan(view, 'all').map((e) => e.name)).toEqual(['case-01_A_Max.png', 'case-01_B_survivante_Lou.png', 'case-02_A.png']);
  });

  it('n’exporte de « mes propositions » que les siennes, même non révélées', () => {
    expect(archivePlan(view, 'mine').map((e) => e.name)).toEqual(['case-01_A_mon-dessin.png', 'case-02_non-revelee_mon-dessin.png']);
  });

  it('joint des crédits et l’avertissement sur les droits', () => {
    const text = creditsText(view, 'all');
    expect(text).toContain('Pirates / en pyjama');
    expect(text).toContain('Case 1 — Lou (proposition B, 2 voix)');
    expect(text).toContain('proposition A par Max');
    expect(text).toContain(RIGHTS_NOTICE);
    expect(RIGHTS_NOTICE).toMatch(/n’autorise ni leur publication ni leur exploitation commerciale/);
    expect(creditsText(view, 'mine')).not.toContain('Autres propositions');
  });

  it('assainit les noms de fichiers', () => {
    expect(safeName('../../etc/passwd')).toBe('etcpasswd');
    expect(safeName('a:b*c?"d<e>f|g')).toBe('abcdefg');
    expect(safeName('  ')).toBe('sans-nom');
    expect(safeName('x'.repeat(100)).length).toBe(32);
    expect(safeName('Léa le Pirate')).toBe('Léa-le-Pirate');
  });
});

describe('ce qui reste exportable', () => {
  const base = { cases: [{}] as ImproView['cases'], proposals: [prop({ mine: true })] };

  it('est ouvert aux parties finies ou interrompues dont les dessins existent encore', () => {
    expect(exportScopes({ ...base, status: 'finished', purged_at: null })).toEqual({ sheet: true, mine: true, all: true });
    expect(exportScopes({ ...base, status: 'abandoned', purged_at: null }).sheet).toBe(true);
  });

  it('se ferme en cours de partie et après la suppression', () => {
    for (const status of ['drawing', 'voting', 'result', 'expired'] as const) expect(Object.values(exportScopes({ ...base, status, purged_at: null }))).toEqual([false, false, false]);
    expect(Object.values(exportScopes({ ...base, status: 'finished', purged_at: '2026-01-01' }))).toEqual([false, false, false]);
  });

  it('ne propose que ce qui existe', () => {
    expect(exportScopes({ status: 'finished', purged_at: null, cases: [], proposals: [] })).toEqual({ sheet: false, mine: false, all: false });
    expect(exportScopes({ status: 'finished', purged_at: null, cases: [], proposals: [prop({ label: 'A' })] })).toEqual({ sheet: false, mine: false, all: true });
  });
});

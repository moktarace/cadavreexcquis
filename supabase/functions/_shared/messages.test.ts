import { describe, expect, it } from 'vitest';
import { buildMessage, safePath, type NotificationKind } from './messages.ts';

const KINDS: NotificationKind[] = ['impro_started', 'impro_draw', 'impro_vote', 'impro_survivor', 'impro_finished', 'impro_expiring'];

describe('messages de notification', () => {
  it('chaque type annonce Cases Impro et ouvre la partie, sans jamais sortir de l’application', () => {
    for (const k of KINDS) {
      const m = buildMessage(k, 1, { url: '/#/game/abc' });
      expect(m.title).toBe('Cases Impro');
      expect(m.url).toBe('/#/game/abc');
      expect(m.tag).toBe('impro:/#/game/abc');
      expect(buildMessage(k, 1, { url: 'https://evil.example' }).url).toBe('/');
    }
  });

  it('rappelle la suppression des dessins et propose de les exporter', () => {
    expect(buildMessage('impro_expiring', 1, {}).body).toMatch(/supprimés demain/);
    expect(buildMessage('impro_finished', 1, {}).body).toMatch(/Exporte-la avant la suppression/);
  });

  it('ne produit jamais de texte invalide quel que soit le compteur', () => {
    for (const n of [0, Number.NaN, 40]) expect(buildMessage('impro_vote', n, {}).body).toMatch(/votes sont ouverts/);
  });

  it('refuse toute URL externe ou ambiguë: on reste dans l’application', () => {
    expect(safePath('https://evil.example')).toBe('/');
    expect(safePath('//evil.example')).toBe('/');
    expect(safePath('/\\evil')).toBe('/');
    expect(safePath(undefined)).toBe('/');
    expect(safePath('/#/game/abc')).toBe('/#/game/abc');
    expect(buildMessage('impro_draw', 1, { url: 'javascript:alert(1)' }).url).toBe('/');
  });
});

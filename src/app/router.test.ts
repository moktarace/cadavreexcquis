import { describe, expect, it } from 'vitest';
import { canonicalHash, hrefOf, parseHash, type Route } from './router';

describe('routes de Cases Impro', () => {
  it.each<[string, Route]>([
    ['', { name: 'home' }],
    ['#/', { name: 'home' }],
    ['#/games', { name: 'games' }],
    ['#/solo', { name: 'solo', cases: 4 }],
    ['#/solo/6', { name: 'solo', cases: 6 }],
    ['#/solo/16', { name: 'solo', cases: 16 }],
    ['#/solo/32', { name: 'solo', cases: 32 }],
    ['#/solo/64', { name: 'solo', cases: 64 }],
    ['#/solo/65', { name: 'solo', cases: 4 }],
    ['#/solo/5', { name: 'solo', cases: 4 }],
    ['#/solo/abc', { name: 'solo', cases: 4 }],
    ['#/settings', { name: 'settings' }],
    ['#/admin', { name: 'admin' }],
    ['#/join/abc123', { name: 'join', token: 'abc123' }],
    ['#/game/7f3a-12', { name: 'game', id: '7f3a-12' }],
    ['#/host/g1', { name: 'host', id: 'g1' }],
    ['#/display/tok_9', { name: 'display', token: 'tok_9' }],
  ])('%s', (hash, route) => expect(parseHash(hash)).toEqual(route));

  it('un identifiant absent ou suspect renvoie à l’accueil, jamais à une page vide', () => {
    for (const h of ['#/join', '#/game/', '#/host/<script>', '#/display/a b', `#/game/${'x'.repeat(65)}`, '#/inconnu', '#/x/y/z']) {
      expect(parseHash(h)).toEqual({ name: 'home' });
    }
  });

  it('chaque route a une adresse qui se relit à l’identique', () => {
    const routes: Route[] = [{ name: 'home' }, { name: 'games' }, { name: 'solo', cases: 4 }, { name: 'solo', cases: 8 }, { name: 'settings' }, { name: 'admin' }, { name: 'join', token: 'a1' }, { name: 'game', id: 'g-2' }, { name: 'host', id: 'g_3' }, { name: 'display', token: 't4' }];
    for (const r of routes) expect(parseHash(hrefOf(r))).toEqual(r);
  });
});

describe('anciens liens', () => {
  it('les adresses du laboratoire Cases Impro sont redirigées vers les adresses actuelles', () => {
    expect(canonicalHash('#/lab/cases-impro')).toBe('#/');
    expect(canonicalHash('#/lab/cases-impro/join/abc123')).toBe('#/join/abc123');
    expect(canonicalHash('#/lab/cases-impro/game/7f3a-12')).toBe('#/game/7f3a-12');
    expect(canonicalHash('#/lab/cases-impro/host/g1')).toBe('#/host/g1');
    expect(canonicalHash('#/lab/cases-impro/display/tok_9')).toBe('#/display/tok_9');
    expect(canonicalHash('#/lab/cases-impro/join')).toBe('#/');
    expect(canonicalHash('#/lab/cases-impro/inconnu/abc')).toBe('#/');
    expect(canonicalHash('#/lab/cases-impro/host/<script>')).toBe('#/');
    expect(canonicalHash('#/game/abc')).toBeNull();
    expect(canonicalHash('#/lab/survivor')).toBeNull();
  });

  it('un ancien lien Cases Impro s’ouvre sur la bonne partie', () => {
    expect(parseHash('#/lab/cases-impro/join/abc123')).toEqual({ name: 'join', token: 'abc123' });
    expect(parseHash('#/lab/cases-impro')).toEqual({ name: 'home' });
  });

  it('les liens de Survivor et du jeu classique ouvrent un écran explicite', () => {
    expect(parseHash('#/lab/survivor')).toEqual({ name: 'old', kind: 'other' });
    expect(parseHash('#/lab/survivor/invite/abc123')).toEqual({ name: 'old', kind: 'invite' });
    expect(parseHash('#/lab/autre')).toEqual({ name: 'old', kind: 'other' });
    for (const h of ['#/play', '#/play/abc', '#/read', '#/browse', '#/case/x', '#/reply/x', '#/finished/x', '#/story/x', '#/tree/x', '#/mine', '#/archives', '#/week/x', '#/draw', '#/draw/x', '#/published/x', '#/continue/x']) {
      expect(parseHash(h)).toEqual({ name: 'old', kind: 'other' });
    }
  });
});

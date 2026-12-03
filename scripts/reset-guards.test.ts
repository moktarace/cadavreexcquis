import { describe, expect, it } from 'vitest';
// @ts-expect-error module JavaScript sans déclaration de types
import { identityOf, isSupabaseIdentity, maskUrl, storageMatchesProject } from './reset-guards.mjs';

const REF = 'abcdefghijklmnopqrst';

describe('identité de la base à remettre à zéro', () => {
  it('reconnaît un projet Supabase par le nom d’hôte direct', () => {
    expect(identityOf(`postgresql://postgres:x@db.${REF}.supabase.co:5432/postgres`)).toBe(REF);
  });
  it('reconnaît un projet Supabase par l’utilisateur du pooler', () => {
    expect(identityOf(`postgresql://postgres.${REF}:x@aws-0-eu-west-3.pooler.supabase.com:6543/postgres`)).toBe(REF);
  });
  it('une base locale a une identité « local: » qui ne peut pas être confondue avec un projet', () => {
    const id = identityOf('postgres://postgres:pw@localhost:54329/impro_test');
    expect(id).toBe('local:localhost:54329/impro_test');
    expect(isSupabaseIdentity(id)).toBe(false);
    expect(isSupabaseIdentity(REF)).toBe(true);
  });
  it('un hôte quelconque, même de la forme supabase.co, n’est pas pris pour un projet', () => {
    expect(isSupabaseIdentity(identityOf('postgres://u:p@db.court.supabase.co:5432/postgres'))).toBe(false);
    expect(isSupabaseIdentity(identityOf(`postgres://u:p@evil.example/${REF}`))).toBe(false);
  });
});

describe('cohérence avec l’API Storage', () => {
  it('l’API doit être celle du même projet', () => {
    expect(storageMatchesProject(REF, `${REF}.supabase.co`)).toBe(true);
    expect(storageMatchesProject(REF, 'zzzzzzzzzzzzzzzzzzzz.supabase.co')).toBe(false);
    expect(storageMatchesProject(REF, 'localhost')).toBe(false);
    expect(storageMatchesProject(REF, `${REF}.evil.example`)).toBe(false);
    expect(storageMatchesProject(REF, `evil.${REF}.supabase.co`)).toBe(false);
  });
  it('une base locale accepte une API locale', () => {
    expect(storageMatchesProject('local:localhost:54329/x', 'localhost')).toBe(true);
  });
});

describe('affichage', () => {
  it('ne montre jamais le mot de passe', () => {
    const masked = maskUrl('postgres://postgres:SuperSecret@db.example:5432/app');
    expect(masked).toBe('postgres://postgres:***@db.example:5432/app');
    expect(masked).not.toContain('SuperSecret');
  });
});

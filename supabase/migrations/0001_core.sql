-- Cases Impro — base commune: profils, administrateurs, limiteur d'appels.
-- Cette série de migrations part d'une base VIDE (Supabase neuf, ou schéma `public` recréé: voir docs/reset-and-rebuild.md).
-- Elle ne dépend d'aucun objet d'un ancien produit.
--
-- Principes de sécurité de toute la série:
--   * les joueurs se connectent en anonyme (Supabase Auth); `auth.uid()` est la seule identité de confiance;
--   * les tables du jeu sont fermées aux clients (RLS activée, aucune politique): tout passe par des fonctions
--     SECURITY DEFINER qui relisent l'identité elles-mêmes;
--   * chaque fonction qui s'exécute avec des droits élevés fixe son `search_path`.

create extension if not exists pgcrypto;

-- ───────────── Profils (un pseudonyme par compte) ─────────────
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  nickname    text not null check (char_length(nickname) between 1 and 24),
  created_at  timestamptz not null default now()
);
alter table public.profiles enable row level security;
-- Un joueur ne lit et ne modifie que son propre profil: les pseudonymes des autres ne transitent que par les
-- fonctions du jeu, et seulement entre joueurs d'une même partie.
create policy profiles_read on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Un profil est créé avec chaque compte.
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, nickname) values (new.id, 'Joueur ' || substr(new.id::text, 1, 4))
  on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Filet de sécurité: un compte valide sans profil (création interrompue, base reconstruite autour de comptes conservés)
-- récupère un profil au lieu de rester bloqué. Idempotent.
create function public.ensure_profile() returns text language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_nick text;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if not exists (select 1 from auth.users where id = v_uid) then raise exception 'NOT_AUTHENTICATED'; end if;
  insert into public.profiles (id, nickname) values (v_uid, 'Joueur ' || substr(v_uid::text, 1, 4)) on conflict do nothing;
  select nickname into v_nick from public.profiles where id = v_uid;
  return v_nick;
end $$;

-- ───────────── Administrateurs ─────────────
-- Aucun administrateur n'existe dans une base neuve: on en désigne un volontairement (grant_admin, depuis l'éditeur SQL
-- ou avec la clé service), jamais depuis l'application.
create table public.admins (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now()
);
alter table public.admins enable row level security;

create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create function public.assert_admin() returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
end $$;

create function public.grant_admin(p_user uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'PROFILE_NOT_FOUND'; end if;
  insert into public.admins (user_id) values (p_user) on conflict do nothing;
end $$;

create function public.revoke_admin(p_user uuid) returns void language sql security definer set search_path = public as $$
  delete from public.admins where user_id = p_user;
$$;

-- ───────────── Outils génériques ─────────────
create function public.forbid_update() returns trigger language plpgsql as $$
begin raise exception 'Table immuable: %', tg_table_name; end $$;

-- Limiteur d'appels (fenêtre fixe par joueur et par clé). Les appels qui échouent annulent leur transaction et ne sont
-- donc pas comptés: la sécurité des liens d'invitation repose sur l'entropie des jetons (256 bits), pas sur ce limiteur.
create table public.rate_limits (
  user_id       uuid not null references public.profiles (id) on delete cascade,
  key           text not null,
  window_start  timestamptz not null default now(),
  hits          int not null default 0,
  primary key (user_id, key)
);
alter table public.rate_limits enable row level security;

create function public.rate_hit(p_uid uuid, p_key text, p_max int, p_secs int) returns void language plpgsql security definer set search_path = public as $$
declare v_hits int;
begin
  -- Un jeton encore valide dont le compte n'existe plus (base réinitialisée pendant que l'application était ouverte) est
  -- refusé proprement: le client rouvre alors une session neuve au lieu d'afficher une erreur de clé étrangère.
  if not exists (select 1 from public.profiles where id = p_uid) then raise exception 'NOT_AUTHENTICATED'; end if;
  insert into public.rate_limits as l (user_id, key, hits) values (p_uid, p_key, 1)
  on conflict (user_id, key) do update
    set hits = case when now() - l.window_start > make_interval(secs => p_secs) then 1 else l.hits + 1 end,
        window_start = case when now() - l.window_start > make_interval(secs => p_secs) then now() else l.window_start end
  returning hits into v_hits;
  if v_hits > p_max then raise exception 'RATE_LIMITED'; end if;
end $$;

-- ───────────── Droits d'exécution ─────────────
revoke all on public.profiles, public.admins, public.rate_limits from anon;
revoke all on public.admins, public.rate_limits from authenticated;
revoke all on function public.handle_new_user(), public.is_admin(), public.assert_admin(), public.ensure_profile(),
  public.grant_admin(uuid), public.revoke_admin(uuid), public.forbid_update(), public.rate_hit(uuid, text, int, int)
  from public, anon, authenticated;
grant execute on function public.is_admin(), public.ensure_profile() to authenticated;

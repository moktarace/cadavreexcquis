-- Cases Impro — banque de thèmes.
-- Une partie reçoit un thème tiré au hasard dans la banque quand son créateur n'en choisit pas. Aucun calendrier: le
-- texte du thème est copié dans la partie (`impro_games.theme`), la banque peut donc être modifiée librement sans
-- jamais toucher aux parties en cours ou terminées.
-- La banque est vide à la création: la charger avec `npm run db:themes` (supabase/themes.json) ou depuis l'écran
-- d'administration (Réglages > Administration > Thèmes).

create table public.themes (
  id          uuid primary key default gen_random_uuid(),
  text        text not null check (char_length(text) between 3 and 60),
  key         text not null,
  source      text not null default 'original' check (source in ('original', 'imported', 'referee')),
  note        text check (char_length(note) <= 200),
  created_at  timestamptz not null default now()
);
-- Pas de doublon, même à l'accent, à la casse ou à l'article près.
create unique index themes_key on public.themes (key);
-- Fermée aux clients: le tirage se fait côté serveur, l'administration passe par des fonctions.
alter table public.themes enable row level security;

-- Clé de comparaison: minuscules, sans accents, ponctuation ni articles (même calcul que src/domain/themeBank.ts).
create function public.theme_key(p text) returns text
language sql immutable as $$
  with n as (
    select string_to_array(btrim(regexp_replace(
      lower(translate(replace(replace(p, 'œ', 'oe'), 'æ', 'ae'),
        'àâäáãåéèêëíìîïóòôöõúùûüýÿçñÀÂÄÁÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÝŸÇÑ',
        'aaaaaaeeeeiiiiooooouuuuyycnaaaaaaeeeeiiiiooooouuuuyycn')),
      '[^a-z0-9]+', ' ', 'g')), ' ') as w
  )
  select coalesce(
    nullif(array_to_string(array(select x from unnest(n.w) x
      where x <> '' and x <> all ('{le,la,les,l,un,une,des,de,du,d,et,a,au,aux,en,ce,cet,cette,ses,son,sa,mes,ma,mon}'::text[])), ' '), ''),
    array_to_string(array(select x from unnest(n.w) x where x <> ''), ' '))
  from n;
$$;

-- Import (sans contrôle d'accès: réservé à la base et aux fonctions d'administration). Les doublons et titres invalides
-- sont rapportés, jamais insérés.
create function public.bank_import(p_items jsonb, p_source text default 'original') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb; v_text text; v_key text; v_src text; v_added int := 0; v_skipped jsonb := '[]'::jsonb; v_ins int;
begin
  if p_source not in ('original', 'imported', 'referee') then raise exception 'INVALID_SOURCE'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_text := btrim(regexp_replace(coalesce(it->>'text', ''), '\s+', ' ', 'g'));
    v_src := coalesce(nullif(it->>'source', ''), p_source);
    if v_src not in ('original', 'imported', 'referee') then v_src := p_source; end if;
    v_key := public.theme_key(v_text);
    if char_length(v_text) < 3 or char_length(v_text) > 60 or v_key = '' then
      v_skipped := v_skipped || jsonb_build_object('text', v_text, 'reason', 'invalid');
      continue;
    end if;
    insert into public.themes (text, key, source, note) values (v_text, v_key, v_src, nullif(left(it->>'note', 200), ''))
    on conflict do nothing;
    get diagnostics v_ins = row_count;
    if v_ins = 1 then v_added := v_added + 1;
    else v_skipped := v_skipped || jsonb_build_object('text', v_text, 'reason', 'duplicate');
    end if;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end $$;

-- Import « base de données »: supabase/themes.json et feuilles de match (npm run db:themes), sans redéploiement.
create function public.import_theme_bank(p_items jsonb, p_source text default 'original') returns jsonb
language sql security definer set search_path = public as $$
  select public.bank_import(p_items, p_source);
$$;

-- ───────────── Administration de la banque ─────────────
create function public.admin_theme_bank(p_search text default null, p_limit int default 50, p_offset int default 0)
returns table (id uuid, text text, source text, note text, created_at timestamptz, total bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.assert_admin();
  return query
  select t.id, t.text, t.source, t.note, t.created_at, count(*) over ()
  from public.themes t
  where nullif(btrim(p_search), '') is null or public.theme_key(t.text) like '%' || public.theme_key(p_search) || '%'
  order by t.text
  limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
end $$;

create function public.admin_theme_add(p_text text, p_source text default 'original', p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_id uuid;
begin
  perform public.assert_admin();
  r := public.bank_import(jsonb_build_array(jsonb_build_object('text', p_text, 'note', p_note)), p_source);
  if (r->>'added')::int = 0 then
    raise exception '%', case when r->'skipped'->0->>'reason' = 'duplicate' then 'THEME_DUPLICATE' else 'THEME_INVALID' end;
  end if;
  select id into v_id from public.themes where key = public.theme_key(p_text);
  return v_id;
end $$;

create function public.admin_theme_import(p_items jsonb, p_source text default 'imported') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_admin();
  return public.bank_import(p_items, p_source);
end $$;

create function public.admin_theme_update(p_id uuid, p_text text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_text text; v_key text;
begin
  perform public.assert_admin();
  v_text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
  v_key := public.theme_key(v_text);
  if char_length(v_text) < 3 or char_length(v_text) > 60 or v_key = '' then raise exception 'THEME_INVALID'; end if;
  if not exists (select 1 from public.themes where id = p_id) then raise exception 'THEME_NOT_FOUND'; end if;
  if exists (select 1 from public.themes where key = v_key and id <> p_id) then raise exception 'THEME_DUPLICATE'; end if;
  update public.themes set text = v_text, key = v_key, note = nullif(left(coalesce(p_note, ''), 200), '') where id = p_id;
end $$;

create function public.admin_theme_remove(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_admin();
  delete from public.themes where id = p_id;
  if not found then raise exception 'THEME_NOT_FOUND'; end if;
end $$;

-- ───────────── Droits d'exécution ─────────────
revoke all on public.themes from anon, authenticated;
revoke all on function public.theme_key(text), public.bank_import(jsonb, text), public.import_theme_bank(jsonb, text),
  public.admin_theme_bank(text, int, int), public.admin_theme_add(text, text, text), public.admin_theme_import(jsonb, text),
  public.admin_theme_update(uuid, text, text), public.admin_theme_remove(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_theme_bank(text, int, int), public.admin_theme_add(text, text, text),
  public.admin_theme_import(jsonb, text), public.admin_theme_update(uuid, text, text), public.admin_theme_remove(uuid)
  to authenticated;
grant execute on function public.import_theme_bank(jsonb, text) to service_role;

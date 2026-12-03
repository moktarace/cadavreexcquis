-- Cases Impro — stockage privé des dessins et file de suppression des fichiers.
-- Un seul bucket, `impro`, PRIVÉ: aucune URL publique, les images sont servies par URL signée de courte durée (10 min)
-- demandée par le client; la lecture est autorisée par `impro_can_read_file`, le dépôt par `impro_can_upload`.
-- Les fichiers ne sont jamais supprimés depuis un client: la suppression passe par la file `storage_deletions`, vidée
-- par l'Edge Function `purge` (clé service).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('impro', 'impro', false, 262144, array['image/png'])
on conflict (id) do nothing;

-- Chemin: <joueur>/<partie>/<soumission>.png. Seul un joueur actif dépose, pendant la phase de dessin, au plus
-- 3 fichiers par case (une proposition par case, avec de la marge pour les relances): au-delà, c'est un abus.
create function public.impro_can_upload(p_name text) returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_game uuid; g public.impro_games;
begin
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$' then return false; end if;
  v_game := (storage.foldername(p_name))[2]::uuid;
  select * into g from public.impro_games where id = v_game;
  return found and (storage.foldername(p_name))[1] = auth.uid()::text and g.status = 'drawing'
     and exists (select 1 from public.impro_players where game_id = v_game and user_id = auth.uid() and status = 'active')
     and (select count(*) from storage.objects o where o.bucket_id = 'impro' and o.name like auth.uid()::text || '/' || v_game::text || '/%') < g.total_cases * 3;
end $$;

-- Lecture: ses propres envois tant que la partie n'est pas purgée, et les propositions déjà révélées d'une partie que
-- l'on peut voir (joueur, animateur, écran).
create function public.impro_can_read_file(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select ((storage.foldername(p_name))[1] = auth.uid()::text
          and exists (select 1 from public.impro_games g where g.id::text = (storage.foldername(p_name))[2] and g.status <> 'expired'))
      or exists (select 1 from public.impro_proposals x where x.image_path = p_name and x.label is not null and public.impro_can_see(x.game_id, auth.uid()))
$$;

-- Ni mise à jour ni suppression par un client: un dessin envoyé est définitif.
create policy storage_impro_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'impro' and public.impro_can_upload(name));
create policy storage_impro_read on storage.objects for select to authenticated
  using (bucket_id = 'impro' and public.impro_can_read_file(name));

revoke all on function public.impro_can_upload(text), public.impro_can_read_file(text) from public, anon, authenticated;
grant execute on function public.impro_can_upload(text), public.impro_can_read_file(text) to authenticated;

-- ───────────── File de suppression des fichiers ─────────────
create table public.storage_deletions (
  id          uuid primary key default gen_random_uuid(),
  bucket      text not null default 'impro',
  path        text not null,
  reason      text not null,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  attempts    int not null default 0,
  last_error  text,
  deleted_at  timestamptz,
  unique (bucket, path)
);
create index storage_deletions_pending on public.storage_deletions (created_at) where deleted_at is null;
alter table public.storage_deletions enable row level security;
revoke all on public.storage_deletions from anon, authenticated;

-- Réserve un lot (SKIP LOCKED: deux exécutions simultanées ne prennent jamais le même fichier). Une réservation
-- non terminée est reprise au bout de 10 minutes; au-delà de 10 tentatives, le fichier reste en erreur visible.
create function public.claim_storage_deletions(p_limit int default 100) returns table (id uuid, bucket text, path text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select s.id from public.storage_deletions s
    where s.deleted_at is null and s.attempts < 10
      and (s.claimed_at is null or s.claimed_at < now() - interval '10 minutes')
    order by s.created_at limit least(greatest(p_limit, 1), 500)
    for update skip locked
  )
  update public.storage_deletions s set claimed_at = now(), attempts = s.attempts + 1
  from due where s.id = due.id
  returning s.id, s.bucket, s.path;
end $$;

create function public.complete_storage_deletions(p_ids uuid[]) returns int language sql security definer set search_path = public as $$
  with done as (
    update public.storage_deletions set deleted_at = now(), claimed_at = null, last_error = null
    where id = any (p_ids) and deleted_at is null returning 1
  ) select count(*)::int from done;
$$;

create function public.fail_storage_deletion(p_id uuid, p_error text) returns void language sql security definer set search_path = public as $$
  update public.storage_deletions set claimed_at = null, last_error = left(p_error, 300)
  where id = p_id and deleted_at is null;
$$;

revoke all on function public.claim_storage_deletions(int), public.complete_storage_deletions(uuid[]), public.fail_storage_deletion(uuid, text)
  from public, anon, authenticated;
grant execute on function public.claim_storage_deletions(int), public.complete_storage_deletions(uuid[]), public.fail_storage_deletion(uuid, text)
  to service_role;

-- Cases Impro — cycle de vie éphémère des dessins, rappels, maintenance et planification.
--
-- Les dessins sont supprimés VRAIMENT (lignes et fichiers) 48 h après la fin d'une partie. Garde-fou: RIEN n'est supprimé
-- tant que la purge n'est pas armée (`select public.enable_expiry_purge(true)`), à faire une fois la base vérifiée.
-- Conservé après purge: la partie (thème, dates, mode), ses joueurs et des compteurs (`impro_games.stats`).
--
-- Tâches planifiées (pg_cron, voir `schedule_jobs`):
--   impro-advance    chaque minute  : fait avancer les parties asynchrones (délais échus, absents, abandon après 7 jours)
--   impro-lifecycle  toutes les 5 min: rappel avant suppression, purge des parties échues
--   impro-orphans    chaque nuit    : met en file les fichiers envoyés mais jamais rattachés à une proposition
--   impro-storage    toutes les 5 min: appelle l'Edge Function `purge` s'il y a des fichiers à retirer
--   impro-dispatch   chaque minute  : appelle l'Edge Function `dispatch` s'il y a des notifications dues

create table public.purge_state (
  id          boolean primary key default true check (id),
  enabled     boolean not null default false,
  enabled_at  timestamptz
);
insert into public.purge_state default values;

create table public.purge_log (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('expiry', 'orphans')),
  game_id     uuid,
  status      text not null check (status in ('ok', 'error')),
  details     jsonb,
  error       text,
  created_at  timestamptz not null default now()
);
create index purge_log_recent on public.purge_log (created_at desc);
alter table public.purge_state enable row level security;
alter table public.purge_log enable row level security;
revoke all on public.purge_state, public.purge_log from anon, authenticated;

create function public.enable_expiry_purge(p_enabled boolean default true) returns void language sql security definer set search_path = public as $$
  update public.purge_state set enabled = p_enabled, enabled_at = case when p_enabled then now() end;
$$;

-- Suppression des dessins des parties dont la date est passée. Idempotente, reprenable: un échec sur une partie (journalisé)
-- laisse cette partie intacte pour le passage suivant; deux exécutions simultanées ne traitent jamais la même partie
-- (verrou, SKIP LOCKED). Les fichiers sont mis en file (`storage_deletions`) dans la même transaction que la suppression des
-- lignes: aucune référence ne disparaît sans que son fichier soit à supprimer.
create function public.impro_purge_due(p_limit int default 50) returns jsonb language plpgsql security definer set search_path = public as $$
declare g record; v_files int; v_purged int := 0; v_errors int := 0;
begin
  if not coalesce((select enabled from public.purge_state), false) then
    return jsonb_build_object('enabled', false, 'purged', 0, 'errors', 0);
  end if;
  for g in select id from public.impro_games
            where purged_at is null and expires_at <= now() and status in ('finished', 'abandoned')
            order by expires_at limit least(greatest(p_limit, 1), 200)
            for update skip locked loop
    begin
      insert into public.storage_deletions (bucket, path, reason)
      select 'impro', x.image_path, 'expiry' from public.impro_proposals x where x.game_id = g.id
      on conflict (bucket, path) do nothing;
      get diagnostics v_files = row_count;
      update public.impro_games
         set stats = jsonb_build_object(
               'players', (select count(*) from public.impro_players where game_id = g.id),
               'proposals', (select count(*) from public.impro_proposals where game_id = g.id),
               'cases', (select count(*) from public.impro_results where game_id = g.id),
               'votes', (select count(*) from public.impro_votes where game_id = g.id)),
             purged_at = now(), status = 'expired'
       where id = g.id;
      delete from public.impro_results where game_id = g.id;
      delete from public.impro_votes where game_id = g.id;
      delete from public.impro_proposals where game_id = g.id;
      insert into public.purge_log (kind, game_id, status, details) values ('expiry', g.id, 'ok', jsonb_build_object('files_queued', v_files));
      v_purged := v_purged + 1;
    exception when others then
      insert into public.purge_log (kind, game_id, status, error) values ('expiry', g.id, 'error', left(sqlerrm, 300));
      v_errors := v_errors + 1;
    end;
  end loop;
  return jsonb_build_object('enabled', true, 'purged', v_purged, 'errors', v_errors);
end $$;

-- Fichiers envoyés mais jamais rattachés à une proposition (envoi interrompu): mis en file après un jour.
create function public.impro_queue_orphans(p_older interval default interval '1 day') returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not coalesce((select enabled from public.purge_state), false) then return 0; end if;
  insert into public.storage_deletions (bucket, path, reason)
  select o.bucket_id, o.name, 'orphan' from storage.objects o
   where o.bucket_id = 'impro' and o.created_at < now() - p_older
     and not exists (select 1 from public.impro_proposals x where x.image_path = o.name)
  on conflict (bucket, path) do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then insert into public.purge_log (kind, status, details) values ('orphans', 'ok', jsonb_build_object('files_queued', v_n)); end if;
  return v_n;
end $$;

-- Rappel unique (environ 24 h avant la suppression) à chaque joueur d'une partie qui a des dessins à exporter. Les
-- notifications suivent les abonnements et les heures de silence (enqueue_notification).
create function public.impro_enqueue_reminders() returns int language plpgsql security definer set search_path = public as $$
declare g record; p record; v_games int := 0;
begin
  for g in select id from public.impro_games x
            where x.reminder_at is null and x.purged_at is null and x.status in ('finished', 'abandoned') and x.expires_at > now()
              and x.expires_at - make_interval(hours => (public.impro_rules() ->> 'reminder_hours')::int) <= now()
              and exists (select 1 from public.impro_proposals y where y.game_id = x.id)
            for update skip locked loop
    for p in select user_id from public.impro_players where game_id = g.id loop
      perform public.enqueue_notification(p.user_id, 'impro_expiring', 'impro:' || g.id || ':expiring', '/#/game/' || g.id, interval '0');
    end loop;
    update public.impro_games set reminder_at = now() where id = g.id;
    v_games := v_games + 1;
  end loop;
  return v_games;
end $$;

-- ───────────── Maintenance (administrateurs) ─────────────
create function public.admin_purge_log(p_limit int default 30)
returns table (id uuid, kind text, game_id uuid, status text, details jsonb, error text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.assert_admin();
  return query
  select l.id, l.kind, l.game_id, l.status, l.details, l.error, l.created_at
  from public.purge_log l order by l.created_at desc limit least(greatest(p_limit, 1), 100);
end $$;

create function public.admin_maintenance() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.assert_admin();
  return jsonb_build_object(
    'purge_armed', coalesce((select enabled from public.purge_state), false),
    'files_pending', (select count(*) from public.storage_deletions where deleted_at is null),
    'files_failing', (select count(*) from public.storage_deletions where deleted_at is null and last_error is not null),
    'notifications_pending', (select count(*) from public.notifications where sent_at is null),
    'games_active', (select count(*) from public.impro_games where status in ('lobby', 'drawing', 'reveal', 'voting', 'result')),
    'games_waiting_purge', (select count(*) from public.impro_games where purged_at is null and status in ('finished', 'abandoned')));
end $$;

-- ───────────── Planification ─────────────
-- À exécuter UNE fois sur la base, avec l'URL de base des fonctions et le secret partagé (jamais dans un fichier versionné):
--   select public.schedule_jobs('https://<ref>.supabase.co/functions/v1', '<DISPATCH_SECRET>');
-- Idempotent: cron.schedule remplace une tâche de même nom. `unschedule_jobs()` les retire toutes.
create function public.schedule_jobs(p_functions_url text, p_secret text) returns void language plpgsql security definer set search_path = public as $$
begin
  if p_functions_url !~ '^https://' or coalesce(p_secret, '') = '' then raise exception 'INVALID_SCHEDULE_ARGS'; end if;
  perform cron.schedule('impro-advance', '* * * * *', 'select public.impro_advance_due()');
  perform cron.schedule('impro-lifecycle', '*/5 * * * *', 'select public.impro_enqueue_reminders(); select public.impro_purge_due()');
  perform cron.schedule('impro-orphans', '23 3 * * *', 'select public.impro_queue_orphans()');
  perform cron.schedule('impro-storage', '*/5 * * * *', format(
    $cmd$select net.http_post(url := %L, headers := jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-secret', %L), body := '{}'::jsonb)
         where exists (select 1 from public.storage_deletions where deleted_at is null)$cmd$,
    rtrim(p_functions_url, '/') || '/purge', p_secret));
  perform cron.schedule('impro-dispatch', '* * * * *', format(
    $cmd$select net.http_post(url := %L, headers := jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-secret', %L), body := '{}'::jsonb)
         where exists (select 1 from public.notifications where sent_at is null and send_after <= now())$cmd$,
    rtrim(p_functions_url, '/') || '/dispatch', p_secret));
end $$;

create function public.unschedule_jobs() returns void language plpgsql security definer set search_path = public as $$
declare n text;
begin
  foreach n in array array['impro-advance', 'impro-lifecycle', 'impro-orphans', 'impro-storage', 'impro-dispatch'] loop
    begin perform cron.unschedule(n); exception when others then null; end;
  end loop;
end $$;

revoke all on function public.enable_expiry_purge(boolean), public.impro_purge_due(int), public.impro_queue_orphans(interval),
  public.impro_enqueue_reminders(), public.admin_purge_log(int), public.admin_maintenance(),
  public.schedule_jobs(text, text), public.unschedule_jobs() from public, anon, authenticated;
grant execute on function public.impro_purge_due(int), public.impro_queue_orphans(interval), public.impro_enqueue_reminders() to service_role;
grant execute on function public.admin_purge_log(int), public.admin_maintenance() to authenticated;

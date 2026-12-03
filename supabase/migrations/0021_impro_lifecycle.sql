-- Cases Impro, chantier C: cycle de vie éphémère des dessins (suppression réelle, rappel, orphelins) et kinds de notification.
-- Migration additive. Réutilise la file `storage_deletions`, l'Edge Function `purge` et le garde-fou `purge_state` du jeu classique:
-- RIEN n'est supprimé tant que la purge n'est pas armée (`select enable_expiry_purge(true)`), comme pour le jeu classique.
-- Ne touche jamais aux fichiers ni aux lignes de Survivor ou du jeu classique (seul le bucket `impro` et les tables `impro_*`).
-- NON DÉPLOYÉE: à valider avec `npm run db:check`, puis sur une base de test (voir README).

alter table public.impro_games add column stats jsonb;

-- Journal de purge et notifications: nouveaux types (le contrôle d'origine est retrouvé par son contenu, son nom pouvant varier).
do $$
declare c text;
begin
  select conname into c from pg_constraint where conrelid = 'public.purge_log'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%drafts%';
  execute format('alter table public.purge_log drop constraint %I', c);
  alter table public.purge_log add constraint purge_log_kind_check check (kind in ('expiry', 'cleanup', 'drafts', 'orphans', 'impro_expiry', 'impro_orphans'));
  select conname into c from pg_constraint where conrelid = 'public.notifications'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%story_completed%';
  execute format('alter table public.notifications drop constraint %I', c);
  alter table public.notifications add constraint notifications_kind_check check (kind in (
    'new_theme', 'continuation', 'new_branch', 'story_completed',
    'impro_started', 'impro_draw', 'impro_vote', 'impro_survivor', 'impro_finished', 'impro_expiring'));
end $$;

-- Lecture d'un fichier: ses propres envois seulement tant que la partie n'est pas purgée, et les propositions révélées (inchangé).
create or replace function public.impro_can_read_file(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select ((storage.foldername(p_name))[1] = auth.uid()::text
          and exists (select 1 from public.impro_games g where g.id::text = (storage.foldername(p_name))[2] and g.status <> 'expired'))
      or exists (select 1 from public.impro_proposals x where x.image_path = p_name and x.label is not null and public.impro_can_see(x.game_id, auth.uid()))
$$;

-- Suppression des dessins des parties dont la date est passée. Idempotente, reprenable: un échec sur une partie (journalisé) laisse
-- cette partie intacte pour le passage suivant; deux exécutions simultanées ne traitent jamais la même partie (verrou, SKIP LOCKED).
-- Les fichiers sont mis en file (`storage_deletions`) dans la même transaction que la suppression des lignes graphiques: aucune
-- référence ne disparaît sans que son fichier soit à supprimer. L'Edge Function `purge` retire ensuite les fichiers du Storage.
-- Conservé: la partie (thème, dates, mode), ses joueurs et écrans (pour afficher « dessins supprimés ») et des compteurs dans `stats`.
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
      select 'impro', x.image_path, 'impro_expiry' from public.impro_proposals x where x.game_id = g.id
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
      insert into public.purge_log (kind, status, details) values ('impro_expiry', 'ok', jsonb_build_object('game', g.id, 'files_queued', v_files));
      v_purged := v_purged + 1;
    exception when others then
      insert into public.purge_log (kind, status, error, details) values ('impro_expiry', 'error', left(sqlerrm, 300), jsonb_build_object('game', g.id));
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
  select o.bucket_id, o.name, 'impro_orphan' from storage.objects o
   where o.bucket_id = 'impro' and o.created_at < now() - p_older
     and not exists (select 1 from public.impro_proposals x where x.image_path = o.name)
  on conflict (bucket, path) do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then insert into public.purge_log (kind, status, details) values ('impro_orphans', 'ok', jsonb_build_object('files_queued', v_n)); end if;
  return v_n;
end $$;

-- Rappel unique (environ 24 h avant la suppression) à chaque joueur d'une partie qui a des dessins à exporter.
-- Les notifications suivent les réglages et les heures de silence existants (enqueue_notification).
create function public.impro_enqueue_reminders() returns int language plpgsql security definer set search_path = public as $$
declare g record; p record; v_games int := 0;
begin
  for g in select id from public.impro_games x
            where x.reminder_at is null and x.purged_at is null and x.status in ('finished', 'abandoned') and x.expires_at > now()
              and x.expires_at - make_interval(hours => (public.impro_rules() ->> 'reminder_hours')::int) <= now()
              and exists (select 1 from public.impro_proposals y where y.game_id = x.id)
            for update skip locked loop
    for p in select user_id from public.impro_players where game_id = g.id loop
      perform public.enqueue_notification(p.user_id, 'impro_expiring', 'impro:' || g.id || ':expiring', '/#/lab/cases-impro/game/' || g.id, interval '0');
    end loop;
    update public.impro_games set reminder_at = now() where id = g.id;
    v_games := v_games + 1;
  end loop;
  return v_games;
end $$;

-- Planification (à exécuter une fois). Le retrait des fichiers du Storage est fait par la tâche `cl-storage` de schedule_expiry
-- (0009): elle doit déjà être planifiée.
create function public.schedule_impro() returns void language plpgsql security definer set search_path = public as $$
begin
  perform cron.schedule('cl-impro-advance', '* * * * *', 'select public.impro_advance_due()');
  perform cron.schedule('cl-impro-lifecycle', '*/5 * * * *', 'select public.impro_enqueue_reminders(); select public.impro_purge_due()');
  perform cron.schedule('cl-impro-orphans', '23 3 * * *', 'select public.impro_queue_orphans()');
end $$;

revoke all on function public.impro_purge_due(int), public.impro_queue_orphans(interval), public.impro_enqueue_reminders(), public.schedule_impro() from public, anon, authenticated;
grant execute on function public.impro_purge_due(int), public.impro_queue_orphans(interval), public.impro_enqueue_reminders() to service_role;

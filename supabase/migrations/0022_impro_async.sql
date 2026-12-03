-- Cases Impro, chantier D (mode asynchrone): matchmaking atomique, limite de parties simultanées, notifications.
-- Migration additive (fonctions remplacées: impro_rules, impro_add_player, impro_notify). NON DÉPLOYÉE: à valider avec `npm run db:check`.
--
-- Choix de conception (sans spécification préalable):
--   * pas de réservation exclusive ni de session de 45 minutes: le seul délai est celui du tour (12/24/48 h), commun à tous; l'éditeur
--     reste éphémère (un dessin non envoyé n'est jamais conservé);
--   * le matchmaking ne réunit que des demandes identiques (cases, joueurs, délai) et sérialise chaque file par un verrou consultatif:
--     deux joueurs simultanés ne créent jamais deux salons à moitié vides;
--   * au plus 6 parties asynchrones en cours par joueur (impro_rules → async.max_active);
--   * notifications (async seulement; le live est joué en présence): début, nouvelle case (qui annonce aussi la case survivante),
--     ouverture des votes, fin de partie; jamais à celui qui vient d'agir, jamais deux messages pour un même événement.

create or replace function public.impro_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'players', jsonb_build_object('async_min', 3, 'async_max', 10, 'async_default', 4, 'live_min', 2, 'live_max', 16, 'live_default', 8),
    'total_cases', jsonb_build_object('options', jsonb_build_array(4, 8, 16), 'default', 4, 'min', 2, 'max', 16),
    'async', jsonb_build_object('hours_options', jsonb_build_array(12, 24, 48), 'draw_hours', 24, 'vote_hours', 24, 'lobby_hours', 24, 'absent_after_rounds', 2, 'max_active', 6),
    'live', jsonb_build_object('draw_seconds', 180, 'vote_seconds', 60, 'draw_min', 30, 'draw_max', 3600, 'vote_min', 15, 'vote_max', 600, 'grace_seconds', 3),
    'empty_rounds_max', 2,
    'retention_hours', 48,
    'reminder_hours', 24,
    'abandon_days', 7,
    'max_viewers', 20,
    'url_ttl_seconds', 600
  )
$$;

-- Même corps que 0019, plus la limite de parties asynchrones en cours (le joueur déjà inscrit n'est jamais bloqué).
create or replace function public.impro_add_player(p_game uuid, p_uid uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; me public.impro_players;
begin
  select * into g from public.impro_games where id = p_game;
  select * into me from public.impro_players where game_id = p_game and user_id = p_uid;
  if found and me.status = 'active' then return; end if;
  if found and g.mode = 'async' then raise exception 'LEFT_GAME'; end if;
  if public.impro_active_count(p_game) >= g.max_players then raise exception 'GAME_FULL'; end if;
  if g.mode = 'async' and (select count(*) from public.impro_players p join public.impro_games x on x.id = p.game_id
       where p.user_id = p_uid and p.status = 'active' and x.mode = 'async' and x.status in ('lobby', 'drawing', 'voting') and x.id <> p_game)
     >= (public.impro_rules() -> 'async' ->> 'max_active')::int then
    raise exception 'ASYNC_LIMIT';
  end if;
  if found then
    update public.impro_players set status = 'active', left_reason = null, left_at = null, idle_rounds = 0 where game_id = p_game and user_id = p_uid;
  else
    insert into public.impro_players (game_id, user_id, seat)
    values (p_game, p_uid, (select coalesce(max(seat), 0) + 1 from public.impro_players where game_id = p_game));
  end if;
end $$;

-- Recherche d'une partie publique: rejoint le plus ancien salon ouvert de même configuration, sinon en crée un. Idempotent (un salon déjà
-- rejoint est renvoyé). La file de chaque configuration est sérialisée (verrou consultatif), puis les salons candidats sont verrouillés
-- sans attendre (SKIP LOCKED): ni salon orphelin créé en double, ni joueur placé deux fois.
create function public.impro_matchmake(p_total int default 4, p_max int default 4, p_hours int default 24) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid; c record; v_created jsonb; v_secs int;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_mm', 30, 60);
  if p_hours is null or p_hours not between 1 and 48 then raise exception 'INVALID_CONFIG'; end if;
  v_secs := p_hours * 3600;
  perform public.impro_validate_config('async', p_total, p_max, v_secs, v_secs);
  perform pg_advisory_xact_lock(hashtextextended('impro:mm:' || p_total || ':' || p_max || ':' || p_hours, 0));

  select g.id into v_id from public.impro_games g join public.impro_players p on p.game_id = g.id and p.user_id = v_uid and p.status = 'active'
   where g.mode = 'async' and g.visibility = 'open' and g.status = 'lobby' and g.total_cases = p_total and g.max_players = p_max and g.draw_seconds = v_secs
   order by g.created_at limit 1;
  if v_id is not null then return public.impro_result('searching', v_id, v_uid); end if;

  for c in select g.id from public.impro_games g
            where g.mode = 'async' and g.visibility = 'open' and g.status = 'lobby' and g.total_cases = p_total and g.max_players = p_max
              and g.draw_seconds = v_secs and g.deadline_at > now() and g.host_id <> v_uid
              and public.impro_active_count(g.id) < g.max_players
            order by g.created_at limit 20
            for update skip locked loop
    perform public.impro_add_player(c.id, v_uid);
    if public.impro_active_count(c.id) >= p_max then perform public.impro_start_locked(c.id); end if;
    return public.impro_result('joined', c.id, v_uid);
  end loop;

  v_created := public.impro_create_game('async', 'open', null, p_total, p_max, v_secs, v_secs, true, false);
  return jsonb_set(v_created, '{outcome}', '"created"');
end $$;

-- Notifications Web Push d'une partie asynchrone (le live se joue en présence: rien). Un seul message par événement et par joueur, jamais
-- à celui qui vient d'agir; la case survivante est annoncée par le message « nouvelle case » (ou par celui de fin de partie).
create or replace function public.impro_notify(p_game uuid, p_kind text) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_kind text; p record;
begin
  select * into g from public.impro_games where id = p_game;
  if not found or g.mode <> 'async' then return; end if;
  v_kind := case p_kind
              when 'drawing' then case when g.position <= 1 then 'impro_started' else 'impro_draw' end
              when 'voting' then 'impro_vote'
              when 'finished' then 'impro_finished'
            end;
  if v_kind is null then return; end if;
  for p in select user_id from public.impro_players where game_id = p_game and status = 'active' and user_id is distinct from auth.uid() loop
    perform public.enqueue_notification(p.user_id, v_kind, 'impro:' || p_game || ':' || v_kind, '/#/lab/cases-impro/game/' || p_game);
  end loop;
end $$;

-- Durcissements (audit): aperçu d'invitation limité en fréquence (anti-abus; les appels qui échouent annulent leur transaction donc ne
-- sont pas comptés: la sécurité des liens repose sur l'entropie des jetons, 256 bits), dépôt de fichiers borné par joueur et par partie
-- (aucune écriture illimitée dans le Storage) et chemin strictement conforme (identifiants au format UUID).
create or replace function public.impro_peek_invite(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_peek', 30, 60);
  select * into g from public.impro_games where invite_token = p_token;
  if not found then raise exception 'INVITE_NOT_FOUND'; end if;
  perform public.impro_tick(g.id);
  select * into g from public.impro_games where id = g.id;
  return jsonb_build_object('mode', g.mode, 'status', g.status,
    'theme', case when g.theme_secret and g.status = 'lobby' then null else g.theme end,
    'from', (select nickname from public.profiles where id = g.host_id),
    'players', public.impro_active_count(g.id), 'max_players', g.max_players, 'total_cases', g.total_cases,
    'mine', g.host_id = v_uid or exists (select 1 from public.impro_players where game_id = g.id and user_id = v_uid),
    'joinable', g.status not in ('finished', 'abandoned', 'expired') and public.impro_active_count(g.id) < g.max_players
                and (g.mode = 'live' or g.status = 'lobby'));
end $$;

create or replace function public.impro_can_upload(p_name text) returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_game uuid; g public.impro_games;
begin
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$' then return false; end if;
  v_game := (storage.foldername(p_name))[2]::uuid;
  select * into g from public.impro_games where id = v_game;
  return found and (storage.foldername(p_name))[1] = auth.uid()::text and g.status = 'drawing'
     and exists (select 1 from public.impro_players where game_id = v_game and user_id = auth.uid() and status = 'active')
     -- Une proposition par case, avec de la marge pour les relances: au-delà, c'est un abus.
     and (select count(*) from storage.objects o where o.bucket_id = 'impro' and o.name like auth.uid()::text || '/' || v_game::text || '/%') < g.total_cases * 3;
end $$;

revoke all on function public.impro_peek_invite(text), public.impro_can_upload(text) from public, anon, authenticated;
grant execute on function public.impro_peek_invite(text), public.impro_can_upload(text) to authenticated;
revoke all on function public.impro_matchmake(int, int, int) from public, anon, authenticated;
grant execute on function public.impro_matchmake(int, int, int) to authenticated;

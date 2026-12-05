-- Cases Impro — jeu asynchrone immédiat. Migration INCRÉMENTALE (aucune suppression d'objet, aucune donnée touchée).
--
-- Avant: « Jouer en asynchrone » mettait le joueur dans un salon d'attente (lobby) jusqu'à ce que les places soient prises.
-- Maintenant: la recherche rejoint ou crée une partie publique EN RECRUTEMENT dans laquelle le joueur dessine tout de suite.
--
-- Règles (le serveur est la seule source de vérité; durées dans `impro_rules() -> 'recruit'`):
--   * partie en recrutement = status 'drawing', case 1, `recruiting = true`, min_players = 2, sans chronomètre au départ;
--   * la fenêtre de recrutement (la durée de dessin, 24 h par défaut) ne démarre qu'à la PUBLICATION du premier dessin;
--   * on peut rejoindre tant que la case 1 est en dessin, qu'il reste une place, et que la fenêtre garantit au nouveau venu au moins
--     la moitié de sa durée (`join_min_ratio`); un salon sans aucun dessin n'accueille plus de nouveaux joueurs au bout de 24 h
--     et est abandonné au bout de 48 h (aucun salon vide n'est laissé à l'abandon);
--   * jamais de proposition visible avant la révélation: la table est « fermée » dès que la révélation a lieu (`recruiting` passe à faux);
--   * table complète dont tout le monde a dessiné: les règles habituelles s'appliquent (révélation immédiate, puis vote);
--   * fin de fenêtre avec 2 dessins ou plus: révélation puis vote avec ceux qui ont réellement dessiné;
--   * fin de fenêtre avec UN seul dessin: aucun vote, aucun participant inventé; la partie attend un deuxième dessinateur sans échéance
--     (abandon après 7 jours d'inactivité, règle existante). Quand il publie, une fenêtre plus courte (`resume_ratio`) laisse finir ceux
--     qui dessinent déjà, puis la partie poursuit. Il n'y a donc au plus que deux fenêtres: pas de prolongation indéfinie;
--   * après la première case survivante, fonctionnement asynchrone habituel.
-- Les parties privées (lobby) et le mode Live ne changent pas.

alter table public.impro_games add column recruiting boolean not null default false;
create index impro_games_recruiting on public.impro_games (created_at) where recruiting and status = 'drawing' and visibility = 'open';

create or replace function public.impro_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'players', jsonb_build_object('async_min', 3, 'async_max', 10, 'async_default', 4, 'live_min', 2, 'live_max', 16, 'live_default', 8),
    'total_cases', jsonb_build_object('options', jsonb_build_array(4, 8, 16), 'default', 4, 'min', 2, 'max', 16),
    'async', jsonb_build_object('hours_options', jsonb_build_array(12, 24, 48), 'draw_hours', 24, 'vote_hours', 24, 'lobby_hours', 24, 'absent_after_rounds', 2, 'max_active', 6),
    'live', jsonb_build_object('draw_seconds', 180, 'vote_seconds', 60, 'draw_min', 30, 'draw_max', 3600, 'vote_min', 15, 'vote_max', 600, 'grace_seconds', 3),
    'recruit', jsonb_build_object('resume_ratio', 0.5, 'join_min_ratio', 0.5, 'empty_join_hours', 24, 'empty_abandon_hours', 48),
    'empty_rounds_max', 2,
    'retention_hours', 48,
    'reminder_hours', 24,
    'abandon_days', 7,
    'max_viewers', 20,
    'url_ttl_seconds', 600
  )
$$;

create or replace function public.impro_games_guard() returns trigger language plpgsql as $$
begin
  if new.id <> old.id or new.mode <> old.mode or new.host_id <> old.host_id or new.visibility <> old.visibility
     or new.created_at <> old.created_at or new.invite_token <> old.invite_token or new.display_token <> old.display_token then
    raise exception 'IMMUTABLE_CONFIG';
  end if;
  if new.recruiting and not old.recruiting then raise exception 'IMMUTABLE_CONFIG'; end if;
  if old.status <> 'lobby' and (new.theme <> old.theme or new.theme_secret <> old.theme_secret or new.total_cases <> old.total_cases
     or new.min_players <> old.min_players or new.max_players <> old.max_players or new.draw_seconds <> old.draw_seconds
     or new.vote_seconds <> old.vote_seconds or new.host_plays <> old.host_plays) then
    raise exception 'IMMUTABLE_CONFIG';
  end if;
  if new.status <> old.status and not (
       (old.status = 'lobby' and new.status in ('drawing', 'abandoned'))
    or (old.status = 'drawing' and new.status in ('reveal', 'voting', 'result', 'finished', 'abandoned'))
    or (old.status = 'reveal' and new.status in ('voting', 'result', 'abandoned'))
    or (old.status = 'voting' and new.status in ('drawing', 'result', 'finished', 'abandoned'))
    or (old.status = 'result' and new.status in ('drawing', 'finished', 'abandoned'))
    or (old.status in ('finished', 'abandoned') and new.status = 'expired')) then
    raise exception 'ILLEGAL_TRANSITION: % -> %', old.status, new.status;
  end if;
  new.rev := old.rev + 1;
  new.last_activity_at := now();
  return new;
end $$;

-- Peut-on rejoindre cette partie en recrutement maintenant? (même règle pour la recherche, le lien d'invitation et l'aperçu)
create function public.impro_recruit_open(g public.impro_games) returns boolean language plpgsql stable security definer set search_path = public as $$
declare r jsonb := public.impro_rules() -> 'recruit';
begin
  if not (g.recruiting and g.mode = 'async' and g.status = 'drawing' and g.position = 1) then return false; end if;
  if public.impro_active_count(g.id) >= g.max_players then return false; end if;
  if not exists (select 1 from public.impro_proposals where game_id = g.id and position = 1) then
    return g.created_at > now() - make_interval(hours => (r ->> 'empty_join_hours')::int);
  end if;
  return g.deadline_at is null
      or g.deadline_at - now() >= make_interval(secs => (g.draw_seconds * (r ->> 'join_min_ratio')::numeric)::int);
end $$;

-- Fin de la fenêtre de recrutement: avec au moins deux dessins on révèle et on vote; sinon la partie attend, sans échéance, un
-- deuxième dessinateur (jamais de vote avec un seul dessin).
create function public.impro_close_recruiting(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_n int;
begin
  select * into g from public.impro_games where id = p_game;
  if not found or g.status <> 'drawing' or not g.recruiting then raise exception 'ILLEGAL_PHASE'; end if;
  select count(*) into v_n from public.impro_proposals where game_id = p_game and position = g.position;
  if v_n >= 2 then
    update public.impro_games set recruiting = false where id = p_game;
    perform public.impro_close_drawing(p_game);
  else
    update public.impro_games set deadline_at = null, phase_at = now() where id = p_game;
  end if;
end $$;

-- Crée une partie publique en recrutement, dans laquelle l'appelant dessine tout de suite (réservé à impro_matchmake).
create function public.impro_create_recruiting(p_total int, p_max int, p_secs int) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  insert into public.impro_games (mode, visibility, host_id, host_plays, theme, theme_secret, total_cases, min_players, max_players, draw_seconds, vote_seconds,
                                  status, position, recruiting, started_at, phase_at, deadline_at)
  values ('async', 'open', v_uid, true, coalesce((select text from public.themes order by random() limit 1), 'Thème libre'), false, p_total, 2, p_max, p_secs, p_secs,
          'drawing', 1, true, now(), now(), null)
  returning id into v_id;
  perform public.impro_add_player(v_id, v_uid);
  return v_id;
end $$;

create or replace function public.impro_due(g public.impro_games) returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if g.status in ('finished', 'abandoned', 'expired') then return false; end if;
  if g.last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int) then return true; end if;
  if g.mode <> 'async' then return false; end if;
  if g.status = 'lobby' then return coalesce(g.deadline_at <= now(), false); end if;
  if g.recruiting and g.status = 'drawing' then
    -- Partie en recrutement: salon vide trop ancien, fin de la fenêtre, ou table complète dont tout le monde a dessiné.
    if not exists (select 1 from public.impro_proposals x where x.game_id = g.id and x.position = g.position)
       and g.created_at < now() - make_interval(hours => (public.impro_rules() -> 'recruit' ->> 'empty_abandon_hours')::int) then return true; end if;
    if g.paused_left is null and coalesce(g.deadline_at <= now(), false) then return true; end if;
    return public.impro_active_count(g.id) >= g.max_players
       and not exists (select 1 from public.impro_players p where p.game_id = g.id and p.status = 'active'
         and not exists (select 1 from public.impro_proposals x where x.game_id = g.id and x.position = g.position and x.author_id = p.user_id));
  end if;
  if public.impro_active_count(g.id) < 2 then return true; end if;
  if g.paused_left is null and coalesce(g.deadline_at <= now(), false) then return true; end if;
  if g.status = 'drawing' then
    return not exists (select 1 from public.impro_players p where p.game_id = g.id and p.status = 'active'
      and not exists (select 1 from public.impro_proposals x where x.game_id = g.id and x.position = g.position and x.author_id = p.user_id));
  end if;
  if g.status = 'voting' then
    return not exists (select 1 from public.impro_players p where p.game_id = g.id and p.status = 'active'
      and not exists (select 1 from public.impro_votes v where v.game_id = g.id and v.position = g.position and v.voter_id = p.user_id));
  end if;
  return false;
end $$;

create or replace function public.impro_step_auto(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_active int;
begin
  select * into g from public.impro_games where id = p_game;
  if g.last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int) then
    perform public.impro_end(p_game, 'abandoned', 'inactive');
    return;
  end if;
  if g.recruiting and g.status = 'drawing' then
    if not exists (select 1 from public.impro_proposals x where x.game_id = p_game and x.position = g.position)
       and g.created_at < now() - make_interval(hours => (public.impro_rules() -> 'recruit' ->> 'empty_abandon_hours')::int) then
      perform public.impro_end(p_game, 'abandoned', 'inactive');
    else
      perform public.impro_close_recruiting(p_game);
    end if;
    return;
  end if;
  v_active := public.impro_active_count(p_game);
  if g.status = 'lobby' then
    if v_active >= g.min_players then perform public.impro_start_locked(p_game);
    else perform public.impro_end(p_game, 'abandoned', 'not_enough_players'); end if;
  elsif v_active < 2 then
    perform public.impro_end(p_game, 'abandoned', 'no_players');
  elsif g.status = 'drawing' then
    perform public.impro_close_drawing(p_game);
  elsif g.status = 'voting' then
    perform public.impro_close_voting(p_game);
  end if;
end $$;

create or replace function public.impro_advance_due(p_limit int default 200) returns int language plpgsql security definer set search_path = public as $$
declare v_id uuid; n int := 0;
begin
  for v_id in select id from public.impro_games
               where status in ('lobby', 'drawing', 'reveal', 'voting', 'result')
                 and ((deadline_at is not null and deadline_at <= now()) or last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int)
                      or (recruiting and status = 'drawing' and created_at < now() - make_interval(hours => (public.impro_rules() -> 'recruit' ->> 'empty_abandon_hours')::int)))
               order by coalesce(deadline_at, last_activity_at) limit least(greatest(p_limit, 1), 500) loop
    begin
      perform public.impro_tick(v_id);
      n := n + 1;
    exception when others then
      null; -- une partie en échec n'empêche pas les autres; elle sera reprise au prochain passage
    end;
  end loop;
  return n;
end $$;

create or replace function public.impro_view(p_game uuid, p_uid uuid, p_public boolean default false) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  g public.impro_games; v_host boolean; v_player boolean; v_role text; v_secs numeric; v_hide_theme boolean;
  v_submitted int; v_voted int; v_active int; v_players jsonb; v_props jsonb; v_cases jsonb; v_mine jsonb; v_vote uuid;
begin
  select * into g from public.impro_games where id = p_game;
  if not found then return null; end if;
  v_host := g.host_id = p_uid;
  v_player := exists (select 1 from public.impro_players where game_id = p_game and user_id = p_uid);
  if not public.impro_can_see(p_game, p_uid) then return null; end if;
  v_role := case when p_public then 'display' when v_host then 'host' when v_player then 'player' else 'display' end;
  v_hide_theme := g.theme_secret and g.status = 'lobby' and (p_public or not v_host);
  v_secs := case when g.paused_left is not null then g.paused_left
                 when g.deadline_at is not null then greatest(0, ceil(extract(epoch from g.deadline_at - now()))) end;
  v_active := public.impro_active_count(p_game);
  select count(*) into v_submitted from public.impro_proposals where game_id = p_game and position = g.position;
  select count(*) into v_voted from public.impro_votes where game_id = p_game and position = g.position;

  select coalesce(jsonb_agg(jsonb_build_object(
           'seat', p.seat, 'nickname', pr.nickname, 'status', p.status, 'is_host', p.user_id = g.host_id,
           'is_me', not p_public and p.user_id = p_uid,
           'done', case g.status
                     when 'drawing' then exists (select 1 from public.impro_proposals x where x.game_id = g.id and x.position = g.position and x.author_id = p.user_id)
                     when 'voting' then exists (select 1 from public.impro_votes v where v.game_id = g.id and v.position = g.position and v.voter_id = p.user_id)
                   end) order by p.seat), '[]'::jsonb)
    into v_players
    from public.impro_players p join public.profiles pr on pr.id = p.user_id where p.game_id = g.id;
  with res as (
    select r.* from public.impro_results r where r.position < g.position or (r.position = g.position and g.result_shown)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'position', x.position, 'label', x.label, 'image_path', x.image_path,
           'mine', not p_public and x.author_id = p_uid,
           'author', case when rv.position is not null then pr.nickname end,
           'votes', case when rv.position is not null then (rv.tally ->> x.id::text)::int end,
           'selected', case when rv.position is not null then rv.proposal_id = x.id end)
           order by x.position, x.shown_order nulls last), '[]'::jsonb)
    into v_props
    from public.impro_proposals x
    join public.profiles pr on pr.id = x.author_id
    left join res rv on rv.position = x.position
   where x.game_id = g.id and (x.label is not null or (not p_public and x.author_id = p_uid));

  select coalesce(jsonb_agg(jsonb_build_object(
           'position', r.position, 'proposal_id', x.id, 'label', x.label, 'image_path', x.image_path, 'author', pr.nickname,
           'votes', (r.tally ->> x.id::text)::int, 'method', r.method) order by r.position), '[]'::jsonb)
    into v_cases
    from public.impro_results r join public.impro_proposals x on x.id = r.proposal_id join public.profiles pr on pr.id = x.author_id
   where r.game_id = g.id and (r.position < g.position or (r.position = g.position and g.result_shown));

  if not p_public then
    select jsonb_build_object('id', x.id, 'position', x.position, 'image_path', x.image_path, 'label', x.label) into v_mine
      from public.impro_proposals x where x.game_id = g.id and x.position = g.position and x.author_id = p_uid;
    select proposal_id into v_vote from public.impro_votes where game_id = g.id and position = g.position and voter_id = p_uid;
  end if;

  return jsonb_build_object(
    'id', g.id, 'mode', g.mode, 'status', g.status, 'step', public.impro_step_of(g), 'visibility', g.visibility, 'recruiting', g.recruiting,
    'theme', case when v_hide_theme then null else g.theme end, 'theme_secret', g.theme_secret,
    'total_cases', g.total_cases, 'position', g.position, 'min_players', g.min_players, 'max_players', g.max_players,
    'draw_seconds', g.draw_seconds, 'vote_seconds', g.vote_seconds, 'host_plays', g.host_plays,
    'host', (select nickname from public.profiles where id = g.host_id),
    'deadline_at', g.deadline_at, 'paused', g.paused_left is not null, 'seconds_left', v_secs, 'server_now', now(), 'rev', g.rev,
    'role', v_role, 'is_host', not p_public and v_host, 'is_player', not p_public and v_player,
    'my_action', case when p_public then 'watch' else public.impro_my_action(g, p_uid) end,
    'invite_token', g.invite_token, 'display_token', case when not p_public and v_host then g.display_token end,
    'counts', jsonb_build_object('players', v_active, 'submitted', v_submitted, 'voted', v_voted,
                                 'proposals', (select count(*) from public.impro_proposals where game_id = g.id and position = g.position and label is not null)),
    'players', v_players, 'proposals', v_props, 'cases', v_cases,
    'my_proposal', v_mine, 'my_vote', v_vote,
    'created_at', g.created_at, 'finished_at', g.finished_at, 'expires_at', g.expires_at, 'purged_at', g.purged_at,
    'ended_reason', g.ended_reason);
end $$;

create or replace function public.impro_my_games() returns setof jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  for g in select x.* from public.impro_games x
            where x.status <> 'expired' and (x.host_id = v_uid or exists (select 1 from public.impro_players p where p.game_id = x.id and p.user_id = v_uid))
            order by x.created_at desc limit 50 loop
    perform public.impro_tick(g.id);
    return next jsonb_build_object('id', g.id, 'mode', g.mode, 'status', g.status, 'step', public.impro_step_of(g), 'theme', g.theme,
      'position', g.position, 'total_cases', g.total_cases, 'is_host', g.host_id = v_uid, 'my_action', public.impro_my_action(g, v_uid),
      'deadline_at', g.deadline_at, 'server_now', now(), 'expires_at', g.expires_at, 'players', public.impro_active_count(g.id),
      'max_players', g.max_players, 'invite_token', g.invite_token, 'created_at', g.created_at, 'recruiting', g.recruiting);
  end loop;
end $$;

create or replace function public.impro_peek_invite(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_peek', 30, 60);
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
                and (g.mode = 'live' or g.status = 'lobby' or public.impro_recruit_open(g)));
end $$;

create or replace function public.impro_join(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; v_id uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_join', 20, 60);
  select id into v_id from public.impro_games where invite_token = p_token;
  if v_id is null then raise exception 'INVITE_NOT_FOUND'; end if;
  select * into g from public.impro_games where id = v_id for update;
  perform public.impro_tick(v_id);
  select * into g from public.impro_games where id = v_id;
  if g.status in ('finished', 'abandoned', 'expired') then raise exception 'GAME_NOT_OPEN'; end if;
  if exists (select 1 from public.impro_players where game_id = v_id and user_id = v_uid and status = 'active') then
    return public.impro_result('joined', v_id, v_uid);
  end if;
  if g.mode = 'async' and g.status <> 'lobby' and not public.impro_recruit_open(g) then raise exception 'GAME_NOT_OPEN'; end if;
  if v_uid = g.host_id and not g.host_plays then raise exception 'HOST_NOT_PLAYING'; end if;
  perform public.impro_add_player(v_id, v_uid);
  if g.mode = 'async' and g.status = 'lobby' and public.impro_active_count(v_id) >= g.max_players then perform public.impro_start_locked(v_id); end if;
  return public.impro_result('joined', v_id, v_uid);
end $$;

create or replace function public.impro_cancel(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.status in ('finished', 'abandoned', 'expired') then return public.impro_result('cancelled', p_game, v_uid); end if;
  -- Async: avant le lancement; une partie en recrutement seulement tant qu'elle est vide (aucun dessin, aucun autre joueur).
  if g.mode = 'async' and g.status <> 'lobby'
     and not (g.recruiting and g.status = 'drawing' and public.impro_active_count(p_game) <= 1
              and not exists (select 1 from public.impro_proposals where game_id = p_game)) then
    raise exception 'ILLEGAL_PHASE';
  end if;
  perform public.impro_end(p_game, 'abandoned', 'cancelled');
  return public.impro_result('cancelled', p_game, v_uid);
end $$;

create or replace function public.impro_submit_proposal(p_game uuid, p_position int, p_submission uuid, p_image text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; o record; v_n int;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_submit', 12, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or not public.impro_can_see(p_game, v_uid) then raise exception 'GAME_NOT_FOUND'; end if;
  if exists (select 1 from public.impro_proposals where game_id = p_game and submission_id = p_submission) then
    if exists (select 1 from public.impro_proposals where game_id = p_game and submission_id = p_submission and author_id = v_uid) then
      return public.impro_result('duplicate', p_game, v_uid);
    end if;
    raise exception 'INVALID_SUBMISSION';
  end if;
  perform public.impro_tick(p_game);
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'drawing' or not public.impro_is_open(g) then raise exception 'PHASE_CLOSED'; end if;
  if p_position is distinct from g.position::int then raise exception 'STALE_POSITION'; end if;
  if not exists (select 1 from public.impro_players where game_id = p_game and user_id = v_uid and status = 'active') then raise exception 'NOT_A_PLAYER'; end if;
  if exists (select 1 from public.impro_proposals where game_id = p_game and position = g.position and author_id = v_uid) then raise exception 'ALREADY_SUBMITTED'; end if;
  if p_image is distinct from v_uid::text || '/' || p_game::text || '/' || p_submission::text || '.png' then raise exception 'INVALID_IMAGE'; end if;
  select * into o from storage.objects where bucket_id = 'impro' and name = p_image;
  if not found then raise exception 'IMAGE_MISSING'; end if;
  if coalesce((o.metadata ->> 'size')::bigint, 0) not between 1 and 262144 or coalesce(o.metadata ->> 'mimetype', '') <> 'image/png' then
    raise exception 'INVALID_IMAGE';
  end if;
  insert into public.impro_proposals (game_id, position, author_id, submission_id, image_path)
  values (p_game, g.position, v_uid, p_submission, p_image);
  -- Recrutement: la fenêtre ne court qu'à partir du premier dessin publié (fenêtre complète). Si elle avait expiré avec un seul
  -- dessin, la publication du deuxième ouvre une fenêtre plus courte, pour que ceux qui dessinent déjà puissent finir.
  if g.recruiting and g.deadline_at is null and g.paused_left is null then
    select count(*) into v_n from public.impro_proposals where game_id = p_game and position = g.position;
    update public.impro_games
       set deadline_at = now() + case when v_n <= 1 then make_interval(secs => draw_seconds)
                                      else make_interval(secs => ceil(draw_seconds * (public.impro_rules() -> 'recruit' ->> 'resume_ratio')::numeric)::int) end,
           phase_at = now()
     where id = p_game;
  end if;
  perform public.impro_tick(p_game);
  return public.impro_result('submitted', p_game, v_uid);
end $$;

-- « Jouer en asynchrone »: rejoint ou crée une partie publique en recrutement; le joueur dessine immédiatement. Paramètres facultatifs
-- (options avancées): sans eux, les valeurs par défaut de `impro_rules()`. Idempotent. Les recherches de même configuration sont
-- sérialisées (verrou consultatif): deux recherches simultanées ne créent jamais deux salons.
--   1. si l'appelant a commencé une partie qu'il n'a pas encore publiée: on la lui rend (aucun salon vide supplémentaire);
--   2. sinon on rejoint la partie ouverte de même configuration qui a déjà un dessin (puis la plus remplie, puis la plus ancienne);
--   3. sinon on en crée une. Une partie à laquelle on participe déjà n'est jamais rejointe une seconde fois.
create or replace function public.impro_matchmake(p_total int default null, p_max int default null, p_hours int default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); r jsonb := public.impro_rules(); v_total int; v_max int; v_hours int; v_secs int;
  v_id uuid; v_g public.impro_games; i int;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_mm', 30, 60);
  v_total := coalesce(p_total, (r -> 'total_cases' ->> 'default')::int);
  v_max := coalesce(p_max, (r -> 'players' ->> 'async_default')::int);
  v_hours := coalesce(p_hours, (r -> 'async' ->> 'draw_hours')::int);
  if v_hours not between 1 and 48 then raise exception 'INVALID_CONFIG'; end if;
  v_secs := v_hours * 3600;
  perform public.impro_validate_config('async', v_total, v_max, v_secs, v_secs);
  perform pg_advisory_xact_lock(hashtextextended('impro:mm:' || v_total || ':' || v_max || ':' || v_hours, 0));

  -- Une partie vide que l'appelant a ouverte avec une AUTRE configuration est supprimée (il change d'avis, pas de salon fantôme).
  for v_id in select g.id from public.impro_games g join public.impro_players p on p.game_id = g.id and p.user_id = v_uid and p.status = 'active'
               where g.recruiting and g.status = 'drawing' and g.mode = 'async'
                 and (g.total_cases <> v_total or g.max_players <> v_max or g.draw_seconds <> v_secs)
                 and public.impro_active_count(g.id) = 1
                 and not exists (select 1 from public.impro_proposals x where x.game_id = g.id)
               for update of g loop
    delete from public.impro_games where id = v_id;  -- vide (ni dessin ni autre joueur): rien à conserver, rien à afficher
  end loop;

  select g.id into v_id from public.impro_games g join public.impro_players p on p.game_id = g.id and p.user_id = v_uid and p.status = 'active'
   where g.recruiting and g.status = 'drawing' and g.mode = 'async'
     and g.total_cases = v_total and g.max_players = v_max and g.draw_seconds = v_secs
     and not exists (select 1 from public.impro_proposals x where x.game_id = g.id and x.author_id = v_uid)
   order by g.created_at limit 1;
  if v_id is not null then
    perform public.impro_tick(v_id);
    select * into v_g from public.impro_games where id = v_id;
    if v_g.status = 'drawing' then return public.impro_result('searching', v_id, v_uid); end if;
  end if;

  for i in 1 .. 3 loop
    select g.id into v_id from public.impro_games g
     where g.recruiting and g.status = 'drawing' and g.mode = 'async' and g.visibility = 'open'
       and g.total_cases = v_total and g.max_players = v_max and g.draw_seconds = v_secs
       and public.impro_recruit_open(g)
       and not exists (select 1 from public.impro_players p where p.game_id = g.id and p.user_id = v_uid)
     order by exists (select 1 from public.impro_proposals x where x.game_id = g.id) desc, public.impro_active_count(g.id) desc, g.created_at
     limit 1
     for update of g;
    exit when v_id is null;
    select * into v_g from public.impro_games where id = v_id;
    if public.impro_recruit_open(v_g) then
      perform public.impro_add_player(v_id, v_uid);
      return public.impro_result('joined', v_id, v_uid);
    end if;
  end loop;

  v_id := public.impro_create_recruiting(v_total, v_max, v_secs);
  return public.impro_result('created', v_id, v_uid);
end $$;

-- Fonctions internes: jamais appelables par un client (les fonctions remplacées gardent leurs droits d'origine).
revoke all on function public.impro_recruit_open(public.impro_games), public.impro_close_recruiting(uuid), public.impro_create_recruiting(int, int, int)
  from public, anon, authenticated;

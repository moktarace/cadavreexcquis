-- Cases Impro — formats 32 et 64 cases (Multi `live` et Multi asynchrone). Migration CIBLÉE: deux contraintes CHECK élargies (les lignes existantes
-- restent valides, rien n'est supprimé ni modifié) et `impro_rules()` remplacée par sa version précédente avec les options 32 et 64.
-- Rien d'autre ne change: règles de sélection, durées et nombres de joueurs par défaut, politiques Storage (la limite de 3 fichiers par joueur
-- et par case suit déjà `total_cases`), validations (`impro_validate_config` lit les bornes de `impro_rules()`), fin de partie
-- (`impro_after_result` compare `position` à `total_cases` pour terminer la partie).
--   impro_games.total_cases        2..16  → 2..64
--   impro_proposals.position       1..16  → 1..64
-- (`impro_results.position` et `impro_votes.position` n'ont aucune borne.)
-- `impro_view` est aussi remplacée (version 0009 + deux changements): (1) formats > 16 cases allégés; (2) CORRECTION d'un défaut existant depuis 0003:
-- la sous-requête `res` ne filtrait pas sur la partie (`r.game_id = g.id`), si bien que les résultats des AUTRES parties à la même position
-- dupliquaient des propositions et révélaient auteur et voix de propositions non tranchées. Sans effet visible tant qu'une seule partie existe.

alter table public.impro_games drop constraint if exists impro_games_total_cases_check;
alter table public.impro_games add constraint impro_games_total_cases_check check (total_cases between 2 and 64);
alter table public.impro_proposals drop constraint if exists impro_proposals_position_check;
alter table public.impro_proposals add constraint impro_proposals_position_check check (position between 1 and 64);

create or replace function public.impro_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'players', jsonb_build_object('async_min', 2, 'async_max', 10, 'async_default', 3, 'live_min', 2, 'live_max', 16, 'live_default', 4),
    'total_cases', jsonb_build_object('options', jsonb_build_array(4, 8, 16, 32, 64), 'default', 4, 'min', 2, 'max', 64),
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
    select r.* from public.impro_results r where r.game_id = g.id and (r.position < g.position or (r.position = g.position and g.result_shown))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'position', x.position, 'label', x.label, 'image_path', x.image_path,
           'mine', not p_public and x.author_id = p_uid,
           'author', case when rv.position is not null then pr.nickname end,
           'votes', case when rv.position is not null and rv.coin ->> 'reason' is distinct from 'two' then (rv.tally ->> x.id::text)::int end,
           'selected', case when rv.position is not null then rv.proposal_id = x.id end)
           order by x.position, x.shown_order nulls last), '[]'::jsonb)
    into v_props
    from public.impro_proposals x
    join public.profiles pr on pr.id = x.author_id
    left join res rv on rv.position = x.position
   where x.game_id = g.id and (x.label is not null or (not p_public and x.author_id = p_uid))
     -- Formats longs (> 16 cases): la vue n'embarque plus toutes les propositions déjà révélées (jusqu'à 64 cases × 16 dessinateurs, plus d'un Mo
     -- à chaque sondage). Elle garde la case en cours, les cases retenues et les propres dessins du lecteur; les formats courts sont inchangés.
     and (g.total_cases <= 16 or x.position = g.position or rv.proposal_id = x.id or (not p_public and x.author_id = p_uid));

  select coalesce(jsonb_agg(jsonb_build_object(
           'position', r.position, 'proposal_id', x.id, 'label', x.label, 'image_path', x.image_path, 'author', pr.nickname,
           'votes', case when r.coin ->> 'reason' = 'two' then null else (r.tally ->> x.id::text)::int end,
           'method', case when r.coin is not null then 'coin' else r.method end,
           'coin', case when r.coin is null then null else jsonb_build_object('reason', r.coin ->> 'reason', 'rounds', r.coin -> 'rounds',
             'finalists', (select coalesce(jsonb_agg(f.label order by t.ord), '[]'::jsonb)
                             from jsonb_array_elements_text(r.coin -> 'finalists') with ordinality as t(id, ord)
                             join public.impro_proposals f on f.id = t.id::uuid)) end) order by r.position), '[]'::jsonb)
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
    'ended_reason', g.ended_reason, 'phase_at', g.phase_at,
    'rules_card', case when g.status = 'lobby' then g.rules_card end,
    'coin_pending', g.status = 'result' and not g.result_shown
                    and exists (select 1 from public.impro_results r where r.game_id = g.id and r.position = g.position and r.coin is not null));
end $$;

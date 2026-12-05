-- Cases Impro — le pile ou face remplace le vote inutile et tous les tirages au sort. Migration INCRÉMENTALE: aucune suppression d'objet,
-- aucune donnée modifiée, aucun paramètre rétroactif (les parties déjà créées gardent leurs réglages et leurs résultats).
--
-- Sélection de la case survivante, d'après le nombre RÉEL de propositions reçues (jamais le nombre d'inscrits):
--   0 proposition  → règles d'inactivité existantes (case rejouée, puis abandon);
--   1 proposition  → retenue d'office (méthode 'sole'); en recrutement asynchrone, une première proposition isolée n'est jamais retenue (0007);
--   2 propositions → AUCUN vote (deux auteurs voteraient forcément l'un pour l'autre): pile ou face, A = Pile, B = Face;
--   3 ou plus      → vote (inchangé); un seul vainqueur en tête = majorité; égalité en tête ou aucun vote = pile ou face entre les ex æquo.
-- Pile ou face à k candidats: m = ceil(log2 k) lancers par essai lus comme un nombre binaire; hors plage (>= k) l'essai est rejeté et
-- recommencé. Chaque candidat a donc exactement 1/k de chances, sans tournoi (un tournoi à nombre impair avantagerait certains).
-- Le résultat (finalistes, lancers de chaque essai) est enregistré avec la case dans `impro_results.coin` et rejoué à l'identique par les
-- clients: ils ne tirent jamais rien. Les anciennes méthodes ('tiebreak' sans pièce, 'fallback') restent lisibles pour l'historique.
-- Live: avec 2 propositions la régie propose « Lancer la pièce » au lieu d'ouvrir les votes; une égalité après vote est départagée au
-- moment où la régie dévoile la case. Aucun chronomètre ne déclenche le lancer.
-- Valeurs par défaut: Multi asynchrone 3 dessinateurs (2 au minimum), Live 4 (2 au minimum).

alter table public.impro_results add column coin jsonb;

create or replace function public.impro_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'players', jsonb_build_object('async_min', 2, 'async_max', 10, 'async_default', 3, 'live_min', 2, 'live_max', 16, 'live_default', 4),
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

-- Un lancer de pièce: un bit tiré du générateur cryptographique de la base (jamais du client).
create function public.impro_coin_bit() returns int language sql volatile as $$
  select get_byte(uuid_send(gen_random_uuid()), 0) & 1
$$;

-- Choisit un candidat parmi `p_ids` (au moins 2) avec exactement 1/k de chances chacun: essais de m = ceil(log2 k) lancers lus comme un
-- nombre binaire, rejetés s'ils sortent de la plage. Renvoie le gagnant et les lancers de CHAQUE essai (rejetés compris).
-- `p_script`: bits imposés, réservé aux tests (la fonction n'est exécutable par aucun client).
create function public.impro_coin_pick(p_ids uuid[], p_script int[] default null) returns jsonb language plpgsql volatile as $$
declare k int := coalesce(array_length(p_ids, 1), 0); m int := 0; v int; b int; i int; t int := 0; used int := 0; rounds jsonb := '[]'::jsonb; bits jsonb;
begin
  if k < 2 then raise exception 'ILLEGAL_PHASE'; end if;
  while (1 << m) < k loop m := m + 1; end loop;
  loop
    v := 0; bits := '[]'::jsonb;
    for i in 1 .. m loop
      if p_script is not null then used := used + 1; b := p_script[used]; else b := public.impro_coin_bit(); end if;
      v := v * 2 + b;
      bits := bits || to_jsonb(b);
    end loop;
    rounds := rounds || jsonb_build_array(bits);
    t := t + 1;
    exit when v < k;
    if t >= 200 then raise exception 'COIN_FAILURE'; end if;
  end loop;
  return jsonb_build_object('winner', p_ids[v + 1], 'rounds', rounds);
end $$;

-- Live, deux propositions: la régie lance la pièce (au lieu d'ouvrir un vote inutile). Résultat enregistré une seule fois, dévoilé tout de
-- suite; `phase_at` marque le début de l'animation sur tous les écrans.
create function public.impro_toss(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'reveal' then raise exception 'ILLEGAL_PHASE'; end if;
  perform public.impro_resolve(p_game);
  update public.impro_games set status = 'result', result_shown = true, deadline_at = null, paused_left = null, phase_at = now() where id = p_game;
end $$;

-- Calcule et enregistre (une seule fois) la case survivante de la case en cours. Seul moteur de sélection: le pile ou face passe par ici.
create or replace function public.impro_resolve(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare
  g public.impro_games; v_n int; v_max int; v_win uuid; v_method text; v_tally jsonb; v_coin jsonb; v_final uuid[]; v_reason text; v_pick jsonb;
begin
  select * into g from public.impro_games where id = p_game;
  if exists (select 1 from public.impro_results where game_id = p_game and position = g.position) then return; end if;
  select count(*) into v_n from public.impro_proposals where game_id = p_game and position = g.position;
  if v_n = 0 then raise exception 'NO_PROPOSAL'; end if;
  select coalesce(jsonb_object_agg(t.id::text, t.n), '{}'::jsonb), coalesce(max(t.n), 0) into v_tally, v_max from (
    select x.id, (select count(*) from public.impro_votes v where v.proposal_id = x.id)::int as n
      from public.impro_proposals x where x.game_id = p_game and x.position = g.position) t;
  if v_n = 1 then
    select id into v_win from public.impro_proposals where game_id = p_game and position = g.position;
    v_method := 'sole';
  else
    if v_max = 0 then
      -- Deux propositions (pas de vote) ou scrutin sans aucune voix: tous les candidats sont à égalité.
      select array_agg(x.id order by x.shown_order) into v_final from public.impro_proposals x where x.game_id = p_game and x.position = g.position;
      v_reason := case when v_n = 2 then 'two' else 'no_votes' end;
    else
      select array_agg(x.id order by x.shown_order) into v_final from public.impro_proposals x
       where x.game_id = p_game and x.position = g.position and (select count(*) from public.impro_votes v where v.proposal_id = x.id) = v_max;
      v_reason := 'tie';
    end if;
    if array_length(v_final, 1) = 1 then
      v_win := v_final[1];
      v_method := 'majority';
    else
      v_pick := public.impro_coin_pick(v_final);
      v_win := (v_pick ->> 'winner')::uuid;
      v_method := 'tiebreak';
      v_coin := jsonb_build_object('reason', v_reason, 'finalists', to_jsonb(v_final), 'rounds', v_pick -> 'rounds');
    end if;
  end if;
  insert into public.impro_results (game_id, position, proposal_id, method, tally, voters, coin)
  values (p_game, g.position, v_win, v_method, v_tally,
          (select count(*) from public.impro_votes where game_id = p_game and position = g.position), v_coin)
  on conflict do nothing;

  -- Présence: ni dessin ni vote ce tour-ci = on s'éloigne. Sans vote (pile ou face), avoir dessiné suffit: l'absence de vote n'est jamais une inactivité.
  update public.impro_players p
     set idle_rounds = case when exists (select 1 from public.impro_proposals x where x.game_id = p.game_id and x.position = g.position and x.author_id = p.user_id)
                              or exists (select 1 from public.impro_votes v where v.game_id = p.game_id and v.position = g.position and v.voter_id = p.user_id)
                            then 0 else p.idle_rounds + 1 end
   where p.game_id = p_game and p.status = 'active';
  if g.mode = 'async' then
    update public.impro_players set status = 'left', left_reason = 'absent', left_at = now()
     where game_id = p_game and status = 'active' and idle_rounds >= (public.impro_rules() -> 'async' ->> 'absent_after_rounds')::int;
  end if;
end $$;

create or replace function public.impro_close_drawing(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_n int;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'drawing' then raise exception 'ILLEGAL_PHASE'; end if;
  select count(*) into v_n from public.impro_proposals where game_id = p_game and position = g.position;
  if v_n = 0 then
    if g.empty_rounds + 1 >= (public.impro_rules() ->> 'empty_rounds_max')::int then
      perform public.impro_end(p_game, 'abandoned', 'inactive');
    else
      update public.impro_games set empty_rounds = empty_rounds + 1, phase_at = now(), paused_left = null,
             deadline_at = now() + make_interval(secs => draw_seconds) where id = p_game;
    end if;
    return;
  end if;
  with o as (select id, row_number() over (order by random()) as rn from public.impro_proposals where game_id = p_game and position = g.position)
  update public.impro_proposals p set shown_order = o.rn, label = chr(64 + o.rn::int) from o where p.id = o.id;
  -- Une proposition: retenue d'office. Deux en asynchrone: pile ou face tout de suite (aucun vote inutile). Live: la régie lance la pièce.
  if v_n = 1 or (v_n = 2 and g.mode = 'async') then
    perform public.impro_conclude(p_game);
  elsif g.mode = 'live' then
    update public.impro_games set status = 'reveal', deadline_at = null, paused_left = null, phase_at = now() where id = p_game;
  else
    update public.impro_games set status = 'voting', phase_at = now(), deadline_at = now() + make_interval(secs => vote_seconds) where id = p_game;
    perform public.impro_notify(p_game, 'voting');
  end if;
end $$;

create or replace function public.impro_open_voting(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'reveal' then raise exception 'ILLEGAL_PHASE'; end if;
  -- Deux propositions: jamais de vote (voir impro_toss).
  if (select count(*) from public.impro_proposals where game_id = p_game and position = g.position) = 2 then raise exception 'ILLEGAL_PHASE'; end if;
  update public.impro_games set status = 'voting', phase_at = now(), paused_left = null, deadline_at = now() + make_interval(secs => vote_seconds) where id = p_game;
end $$;

create or replace function public.impro_host_step(p_game uuid, p_step text, p_position int default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_host', 60, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.mode <> 'live' then raise exception 'NOT_LIVE'; end if;
  if p_step is distinct from public.impro_step_of(g) or (p_position is not null and p_position <> g.position) then raise exception 'STALE_STEP'; end if;
  case p_step
    when 'lobby' then perform public.impro_start_locked(p_game);
    when 'drawing' then perform public.impro_close_drawing(p_game);
    when 'reveal' then
      if (select count(*) from public.impro_proposals where game_id = p_game and position = g.position) = 2 then perform public.impro_toss(p_game);
      else perform public.impro_open_voting(p_game); end if;
    when 'voting' then perform public.impro_close_voting(p_game);
    when 'result_hidden' then update public.impro_games set result_shown = true, phase_at = now() where id = p_game;
    when 'result' then perform public.impro_after_result(p_game);
    else raise exception 'ILLEGAL_PHASE';
  end case;
  return public.impro_result('stepped', p_game, v_uid);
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
           'votes', case when rv.position is not null and rv.coin ->> 'reason' is distinct from 'two' then (rv.tally ->> x.id::text)::int end,
           'selected', case when rv.position is not null then rv.proposal_id = x.id end)
           order by x.position, x.shown_order nulls last), '[]'::jsonb)
    into v_props
    from public.impro_proposals x
    join public.profiles pr on pr.id = x.author_id
    left join res rv on rv.position = x.position
   where x.game_id = g.id and (x.label is not null or (not p_public and x.author_id = p_uid));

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
    'coin_pending', g.status = 'result' and not g.result_shown
                    and exists (select 1 from public.impro_results r where r.game_id = g.id and r.position = g.position and r.coin is not null));
end $$;

-- Internes: jamais appelables par un client (le verdict ne se choisit ni ne se relance depuis l'extérieur).
revoke all on function public.impro_coin_bit(), public.impro_coin_pick(uuid[], int[]), public.impro_toss(uuid) from public, anon, authenticated;

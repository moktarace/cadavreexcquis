-- Cases Impro — présentation des règles en Live (Expliquer les règles du jeu). Migration INCRÉMENTALE: une colonne ajoutée, une fonction
-- ajoutée, deux fonctions remplacées par leur version précédente + une ligne. Aucune donnée modifiée ni supprimée, aucun paramètre ajouté.
--
-- La présentation est un état AUXILIAIRE du lobby Live, indépendant des phases du jeu: `impro_games.rules_card` vaut NULL (pas de présentation)
-- ou l'indice du carton affiché (0 à 5). Seule la régie (l'animateur de la partie) l'écrit, par `impro_host_rules`. La vue de la partie
-- (`impro_view`, donc régie, joueurs ET écran de diffusion, y compris un joueur qui arrive en retard ou se reconnecte) renvoie `rules_card`
-- tant que la partie est au lobby; `rev` évolue à chaque changement, comme pour tout état visible, et les clients le relisent par le sondage
-- habituel. Rien n'est lancé par la présentation: aucun chronomètre, aucune proposition, aucun vote, aucun résultat.
-- Garde-fou: tant qu'une présentation est ouverte, le lobby ne peut pas passer à « drawing » (RULES_OPEN), quel que soit le chemin.

alter table public.impro_games add column rules_card smallint check (rules_card between 0 and 5);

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
  -- Présentation des règles ouverte: la partie ne démarre pas (même par un autre chemin que la régie).
  if old.status = 'lobby' and new.status <> 'lobby' then
    if old.rules_card is not null and new.status = 'drawing' then raise exception 'RULES_OPEN'; end if;
    new.rules_card := null;
  end if;
  new.rev := old.rev + 1;
  new.last_activity_at := now();
  return new;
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
    'rules_card', case when g.status = 'lobby' then g.rules_card end,
    'coin_pending', g.status = 'result' and not g.result_shown
                    and exists (select 1 from public.impro_results r where r.game_id = g.id and r.position = g.position and r.coin is not null));
end $$;

-- Régie live: ouvre, fait avancer ou ferme la présentation (p_card NULL = fermer). Lobby seulement.
create function public.impro_host_rules(p_game uuid, p_card int) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.rate_hit(v_uid, 'impro_rules', 120, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.mode <> 'live' then raise exception 'NOT_LIVE'; end if;
  if g.status <> 'lobby' then raise exception 'ILLEGAL_PHASE'; end if;
  if p_card is not null and p_card not between 0 and 5 then raise exception 'INVALID_CONFIG'; end if;
  if g.rules_card is distinct from p_card then update public.impro_games set rules_card = p_card where id = p_game; end if;
  return public.impro_result('rules', p_game, v_uid);
end $$;

revoke all on function public.impro_host_rules(uuid, int) from public, anon, authenticated;
grant execute on function public.impro_host_rules(uuid, int) to authenticated;

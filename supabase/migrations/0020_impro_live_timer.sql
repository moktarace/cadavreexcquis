-- Cases Impro, chantier B (Live): chronomètre de la régie (pause, reprise, temps ajouté) et lecture légère par révision.
-- Migration additive: deux fonctions, aucune table modifiée. NON DÉPLOYÉE: à valider avec `npm run db:check`, puis sur une base de test.

-- Régie live: met le chronomètre de l'étape en pause, le reprend, ou ajoute du temps (même s'il est écoulé: les envois et les votes
-- rouvrent alors). Le chronomètre ne change jamais d'étape à lui seul: c'est l'animateur qui décide (impro_host_step).
create function public.impro_host_timer(p_game uuid, p_action text, p_seconds int default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; v_left int;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_host', 60, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.mode <> 'live' then raise exception 'NOT_LIVE'; end if;
  if p_action not in ('pause', 'resume', 'add') then raise exception 'INVALID_CONFIG'; end if;
  if g.status not in ('drawing', 'voting') then raise exception 'ILLEGAL_PHASE'; end if;

  if p_action = 'pause' then
    if g.paused_left is null then
      v_left := greatest(0, ceil(extract(epoch from g.deadline_at - now()))::int);
      update public.impro_games set paused_left = v_left, deadline_at = null where id = p_game;
    end if;
  elsif p_action = 'resume' then
    if g.paused_left is not null then
      update public.impro_games set deadline_at = now() + make_interval(secs => g.paused_left), paused_left = null where id = p_game;
    end if;
  else
    if p_seconds is null or p_seconds not between 10 and 600 then raise exception 'INVALID_CONFIG'; end if;
    if g.paused_left is not null then
      update public.impro_games set paused_left = g.paused_left + p_seconds where id = p_game;
    else
      -- Un chronomètre écoulé repart de maintenant; sinon le temps s'ajoute à ce qui reste.
      update public.impro_games set deadline_at = greatest(deadline_at, now()) + make_interval(secs => p_seconds) where id = p_game;
    end if;
  end if;
  return public.impro_result('timer', p_game, v_uid);
end $$;

-- Lecture par révision: si la partie n'a pas changé depuis `p_rev`, seule l'horloge du serveur est renvoyée (les clients
-- interrogent souvent et ne retéléchargent la vue que si elle a évolué). `p_public`: écran de diffusion.
create function public.impro_poll(p_game uuid, p_rev bigint default null, p_public boolean default false) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_rev bigint;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_get', 240, 60);
  if p_public then
    if not (exists (select 1 from public.impro_viewers where game_id = p_game and user_id = v_uid)
            or exists (select 1 from public.impro_games where id = p_game and host_id = v_uid)) then
      raise exception 'GAME_NOT_FOUND';
    end if;
  elsif not public.impro_can_see(p_game, v_uid) then
    raise exception 'GAME_NOT_FOUND';
  end if;
  perform public.impro_tick(p_game);
  select rev into v_rev from public.impro_games where id = p_game;
  if p_rev is not null and p_rev = v_rev then
    return jsonb_build_object('unchanged', true, 'rev', v_rev, 'server_now', now());
  end if;
  return public.impro_view(p_game, v_uid, p_public);
end $$;

revoke all on function public.impro_host_timer(uuid, text, int), public.impro_poll(uuid, bigint, boolean) from public, anon, authenticated;
grant execute on function public.impro_host_timer(uuid, text, int), public.impro_poll(uuid, bigint, boolean) to authenticated;

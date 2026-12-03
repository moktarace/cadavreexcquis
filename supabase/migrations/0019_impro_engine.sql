-- Cases Impro (laboratoire): moteur commun aux modes Asynchrone et Live (Discord). Migration additive: aucune table existante
-- n'est modifiée; tout est préfixé `impro_`. Dépendances: `profiles`, `themes`, `survivor_hit` (limiteur d'appels).
-- Le serveur est l'autorité: tables fermées aux clients (RLS sans politique, aucun droit), toute lecture et écriture passe par
-- des RPC SECURITY DEFINER qui lisent l'identité dans auth.uid(). Les délais utilisent now() (heure serveur).
--
-- Cycle d'une case:  drawing → (reveal) → voting → (result) → drawing (case suivante) | finished
--   Async: drawing → voting → case suivante, sans étapes `reveal` ni `result` (tout avance seul, par délai ou par complétion).
--   Live : chaque étape est déclenchée par l'animateur (impro_host_step); le minuteur borne les envois et les votes
--          mais ne change jamais d'étape à lui seul.
-- Règles de secours (documentées dans le README):
--   * aucune proposition: la case est rejouée (nouveau délai); deux tours vides consécutifs → partie abandonnée;
--   * une seule proposition: retenue d'office (méthode 'sole');
--   * plusieurs propositions et aucun vote: la proposition affichée en premier (lettre A) est retenue (méthode 'fallback'), l'ordre
--     d'affichage étant tiré une fois au hasard côté serveur;
--   * égalité: tirage au sort côté serveur parmi les premières (méthode 'tiebreak'), enregistré une seule fois;
--   * async: un joueur qui ne dessine ni ne vote pendant deux tours consécutifs est considéré absent et ne bloque plus personne;
--   * async: moins de deux joueurs actifs → partie abandonnée; aucune activité pendant 7 jours → abandonnée.
-- NON DÉPLOYÉ: à valider avec `npm run db:check` puis sur une base de test (voir README).

-- ───────────── Paramètres (source unique, lus par le client via impro_rules()) ─────────────
create function public.impro_rules() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'players', jsonb_build_object('async_min', 3, 'async_max', 10, 'async_default', 4, 'live_min', 2, 'live_max', 16, 'live_default', 8),
    'total_cases', jsonb_build_object('options', jsonb_build_array(4, 8, 16), 'default', 4, 'min', 2, 'max', 16),
    'async', jsonb_build_object('hours_options', jsonb_build_array(12, 24, 48), 'draw_hours', 24, 'vote_hours', 24, 'lobby_hours', 24, 'absent_after_rounds', 2),
    'live', jsonb_build_object('draw_seconds', 180, 'vote_seconds', 60, 'draw_min', 30, 'draw_max', 3600, 'vote_min', 15, 'vote_max', 600, 'grace_seconds', 3),
    'empty_rounds_max', 2,
    'retention_hours', 48,
    'reminder_hours', 24,
    'abandon_days', 7,
    'max_viewers', 20,
    'url_ttl_seconds', 600
  )
$$;

-- ───────────── Tables ─────────────
create table public.impro_games (
  id             uuid primary key default gen_random_uuid(),
  mode           text not null check (mode in ('async', 'live')),
  status         text not null default 'lobby' check (status in ('lobby', 'drawing', 'reveal', 'voting', 'result', 'finished', 'abandoned', 'expired')),
  visibility     text not null check (visibility in ('open', 'invite')),
  host_id        uuid not null references public.profiles (id) on delete cascade,
  -- Live: l'animateur dessine-t-il lui-même (sans voix supplémentaire)? Async: toujours vrai (le créateur est un joueur).
  host_plays     boolean not null default true,
  theme          text not null check (char_length(theme) between 1 and 120),
  theme_secret   boolean not null default false,
  total_cases    smallint not null check (total_cases between 2 and 16),
  min_players    smallint not null check (min_players between 2 and 16),
  max_players    smallint not null check (max_players between 2 and 16),
  draw_seconds   int not null check (draw_seconds between 30 and 172800),
  vote_seconds   int not null check (vote_seconds between 15 and 172800),
  -- Case en cours (0 au lobby), étape de présentation du résultat, tours vides consécutifs.
  position       smallint not null default 0,
  result_shown   boolean not null default false,
  empty_rounds   smallint not null default 0,
  -- Fin de l'étape (async: lobby, dessin, vote; live: dessin, vote). Chronomètre en pause (live): deadline_at nul et paused_left renseigné.
  deadline_at    timestamptz,
  paused_left    int check (paused_left >= 0),
  phase_at       timestamptz,
  -- Incrémenté à chaque changement visible (déclencheurs): les clients ne rechargent la partie que si elle change.
  rev            bigint not null default 0,
  invite_token   text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  -- Jeton de l'écran de diffusion: lecture publique seulement, jamais de commande.
  display_token  text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,
  -- Date de suppression des dessins (fixée à la fin de la partie, durée dans impro_rules()).
  expires_at     timestamptz,
  reminder_at    timestamptz,
  purged_at      timestamptz,
  ended_reason   text check (ended_reason in ('completed', 'cancelled', 'inactive', 'no_players', 'not_enough_players')),
  last_activity_at timestamptz not null default now(),
  check (min_players <= max_players),
  check (mode = 'async' or visibility = 'invite'),
  check (mode = 'live' or host_plays)
);
create index impro_games_due on public.impro_games (deadline_at) where status in ('lobby', 'drawing', 'voting');
create index impro_games_open on public.impro_games (created_at) where mode = 'async' and status = 'lobby' and visibility = 'open';
create index impro_games_expiry on public.impro_games (expires_at) where purged_at is null and expires_at is not null;
create index impro_games_host on public.impro_games (host_id);

create table public.impro_players (
  game_id     uuid not null references public.impro_games (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  seat        smallint not null check (seat >= 1),
  status      text not null default 'active' check (status in ('active', 'left')),
  left_reason text check (left_reason in ('quit', 'absent')),
  -- Tours consécutifs sans dessin ni vote.
  idle_rounds smallint not null default 0,
  joined_at   timestamptz not null default now(),
  left_at     timestamptz,
  primary key (game_id, user_id),
  unique (game_id, seat)
);
create index impro_players_user on public.impro_players (user_id);

create table public.impro_proposals (
  id            uuid primary key default gen_random_uuid(),
  game_id       uuid not null references public.impro_games (id) on delete cascade,
  position      smallint not null check (position between 1 and 16),
  author_id     uuid not null references public.profiles (id) on delete cascade,
  submission_id uuid not null,
  image_path    text not null,
  -- Lettre et ordre d'affichage tirés au sort à la révélation; une proposition sans lettre n'est pas révélée.
  label         text check (char_length(label) = 1),
  shown_order   smallint,
  created_at    timestamptz not null default now(),
  unique (game_id, position, author_id),
  unique (game_id, submission_id),
  unique (image_path)
);

create table public.impro_votes (
  game_id     uuid not null references public.impro_games (id) on delete cascade,
  position    smallint not null,
  voter_id    uuid not null references public.profiles (id) on delete cascade,
  proposal_id uuid not null references public.impro_proposals (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (game_id, position, voter_id)
);
create index impro_votes_proposal on public.impro_votes (proposal_id);

-- Résultat d'une case: calculé et enregistré une seule fois (clé primaire), jamais recalculé.
create table public.impro_results (
  game_id     uuid not null references public.impro_games (id) on delete cascade,
  position    smallint not null,
  proposal_id uuid not null references public.impro_proposals (id) on delete cascade,
  method      text not null check (method in ('majority', 'tiebreak', 'sole', 'fallback')),
  tally       jsonb not null,
  voters      int not null,
  resolved_at timestamptz not null default now(),
  primary key (game_id, position)
);

-- Écrans de diffusion enregistrés (lecture publique de la partie, sans droit de commande).
create table public.impro_viewers (
  game_id    uuid not null references public.impro_games (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (game_id, user_id)
);

-- ───────────── Garde-fous: configuration figée, transitions légales, immuabilité ─────────────
create function public.impro_games_guard() returns trigger language plpgsql as $$
begin
  if new.id <> old.id or new.mode <> old.mode or new.host_id <> old.host_id or new.visibility <> old.visibility
     or new.created_at <> old.created_at or new.invite_token <> old.invite_token or new.display_token <> old.display_token then
    raise exception 'IMMUTABLE_CONFIG';
  end if;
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
create trigger impro_games_guard before update on public.impro_games
  for each row execute function public.impro_games_guard();

create function public.impro_players_guard() returns trigger language plpgsql as $$
begin
  if new.game_id <> old.game_id or new.user_id <> old.user_id or new.seat <> old.seat then raise exception 'IMMUTABLE_CONFIG'; end if;
  return new;
end $$;
create trigger impro_players_guard before update on public.impro_players
  for each row execute function public.impro_players_guard();

-- Une proposition est immuable; seuls la lettre et l'ordre d'affichage s'attribuent, une fois, à la révélation.
create function public.impro_proposals_guard() returns trigger language plpgsql as $$
begin
  if new.id <> old.id or new.game_id <> old.game_id or new.position <> old.position or new.author_id <> old.author_id
     or new.submission_id <> old.submission_id or new.image_path <> old.image_path or new.created_at <> old.created_at
     or (old.label is not null and new.label is distinct from old.label)
     or (old.shown_order is not null and new.shown_order is distinct from old.shown_order) then
    raise exception 'IMMUTABLE_PROPOSAL';
  end if;
  return new;
end $$;
create trigger impro_proposals_guard before update on public.impro_proposals
  for each row execute function public.impro_proposals_guard();

-- Défense en profondeur: même hors RPC, on ne vote ni pour soi-même ni pour une proposition d'une autre case.
create function public.impro_votes_guard() returns trigger language plpgsql as $$
declare p public.impro_proposals;
begin
  select * into p from public.impro_proposals where id = new.proposal_id;
  if p.author_id = new.voter_id then raise exception 'OWN_PROPOSAL'; end if;
  if p.game_id <> new.game_id or p.position <> new.position then raise exception 'INVALID_PROPOSAL'; end if;
  return new;
end $$;
create trigger impro_votes_guard before insert on public.impro_votes
  for each row execute function public.impro_votes_guard();
create trigger impro_votes_immutable before update on public.impro_votes
  for each row execute function public.forbid_update();
create trigger impro_results_immutable before update on public.impro_results
  for each row execute function public.forbid_update();

-- Tout changement de joueur, de proposition ou de vote fait évoluer `rev` de la partie.
create function public.impro_touch() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.impro_games set rev = rev where id = coalesce(new.game_id, old.game_id);
  return null;
end $$;
create trigger impro_players_touch after insert or update or delete on public.impro_players for each row execute function public.impro_touch();
create trigger impro_proposals_touch after insert or update on public.impro_proposals for each row execute function public.impro_touch();
create trigger impro_votes_touch after insert on public.impro_votes for each row execute function public.impro_touch();

-- ───────────── Aucune lecture ni écriture directe ─────────────
alter table public.impro_games enable row level security;
alter table public.impro_players enable row level security;
alter table public.impro_proposals enable row level security;
alter table public.impro_votes enable row level security;
alter table public.impro_results enable row level security;
alter table public.impro_viewers enable row level security;
revoke all on public.impro_games, public.impro_players, public.impro_proposals, public.impro_votes, public.impro_results, public.impro_viewers from anon, authenticated;

-- ───────────── Fonctions internes (jamais appelables par un client) ─────────────

-- Hook de notification (notifications Web Push): sans effet tant que la migration des notifications n'est pas appliquée.
create function public.impro_notify(p_game uuid, p_kind text) returns void language plpgsql security definer set search_path = public as $$
begin
  null;
end $$;

create function public.impro_can_see(p_game uuid, p_uid uuid) returns boolean language sql stable security definer set search_path = public as $$
  select p_uid is not null and (
    exists (select 1 from public.impro_games where id = p_game and host_id = p_uid)
    or exists (select 1 from public.impro_players where game_id = p_game and user_id = p_uid)
    or exists (select 1 from public.impro_viewers where game_id = p_game and user_id = p_uid))
$$;

create function public.impro_active_count(p_game uuid) returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.impro_players where game_id = p_game and status = 'active'
$$;

create function public.impro_step_of(g public.impro_games) returns text language sql immutable as $$
  select case when g.status = 'result' and not g.result_shown then 'result_hidden' else g.status end
$$;

-- Les envois et les votes sont-ils encore acceptés? Live: marge pour la latence réseau (le minuteur ne change pas d'étape).
create function public.impro_is_open(g public.impro_games) returns boolean language sql stable security definer set search_path = public as $$
  select g.paused_left is not null or g.deadline_at is null
      or now() <= g.deadline_at + case when g.mode = 'live' then make_interval(secs => (public.impro_rules() -> 'live' ->> 'grace_seconds')::int) else interval '0' end
$$;

create function public.impro_validate_config(p_mode text, p_total int, p_max int, p_draw int, p_vote int) returns void language plpgsql stable as $$
declare r jsonb := public.impro_rules();
begin
  if p_total is null or p_total not between (r -> 'total_cases' ->> 'min')::int and (r -> 'total_cases' ->> 'max')::int then raise exception 'INVALID_CONFIG'; end if;
  if p_mode = 'async' then
    if p_max is null or p_max not between (r -> 'players' ->> 'async_min')::int and (r -> 'players' ->> 'async_max')::int
       or p_draw is null or not (p_draw / 3600.0) = any (select jsonb_array_elements_text(r -> 'async' -> 'hours_options')::numeric)
       or p_vote is null or not (p_vote / 3600.0) = any (select jsonb_array_elements_text(r -> 'async' -> 'hours_options')::numeric) then
      raise exception 'INVALID_CONFIG';
    end if;
  elsif p_mode = 'live' then
    if p_max is null or p_max not between (r -> 'players' ->> 'live_min')::int and (r -> 'players' ->> 'live_max')::int
       or p_draw is null or p_draw not between (r -> 'live' ->> 'draw_min')::int and (r -> 'live' ->> 'draw_max')::int
       or p_vote is null or p_vote not between (r -> 'live' ->> 'vote_min')::int and (r -> 'live' ->> 'vote_max')::int then
      raise exception 'INVALID_CONFIG';
    end if;
  else
    raise exception 'INVALID_MODE';
  end if;
end $$;

-- Ajoute un joueur (partie déjà verrouillée). Sans effet s'il est déjà actif.
create function public.impro_add_player(p_game uuid, p_uid uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; me public.impro_players;
begin
  select * into g from public.impro_games where id = p_game;
  select * into me from public.impro_players where game_id = p_game and user_id = p_uid;
  if found and me.status = 'active' then return; end if;
  if found and g.mode = 'async' then raise exception 'LEFT_GAME'; end if;
  if public.impro_active_count(p_game) >= g.max_players then raise exception 'GAME_FULL'; end if;
  if found then
    update public.impro_players set status = 'active', left_reason = null, left_at = null, idle_rounds = 0 where game_id = p_game and user_id = p_uid;
  else
    insert into public.impro_players (game_id, user_id, seat)
    values (p_game, p_uid, (select coalesce(max(seat), 0) + 1 from public.impro_players where game_id = p_game));
  end if;
end $$;

-- Fin de partie (terminée ou abandonnée): fixe la date de suppression des dessins.
create function public.impro_end(p_game uuid, p_status text, p_reason text) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.impro_games
     set status = p_status, ended_reason = p_reason, finished_at = now(), deadline_at = null, paused_left = null,
         result_shown = result_shown or p_reason = 'completed',
         expires_at = now() + make_interval(hours => (public.impro_rules() ->> 'retention_hours')::int)
   where id = p_game and status in ('lobby', 'drawing', 'reveal', 'voting', 'result');
  perform public.impro_notify(p_game, case p_status when 'finished' then 'finished' else 'abandoned' end);
end $$;

-- Démarre une case (dessin simultané). Le chronomètre part de maintenant.
create function public.impro_begin_round(p_game uuid, p_pos int) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.impro_games
     set status = 'drawing', position = p_pos, result_shown = false, empty_rounds = 0, phase_at = now(), paused_left = null,
         deadline_at = now() + make_interval(secs => draw_seconds)
   where id = p_game;
  perform public.impro_notify(p_game, 'drawing');
end $$;

create function public.impro_start_locked(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'lobby' then raise exception 'ILLEGAL_PHASE'; end if;
  if public.impro_active_count(p_game) < g.min_players then raise exception 'NOT_ENOUGH_PLAYERS'; end if;
  update public.impro_games set started_at = now() where id = p_game;
  perform public.impro_begin_round(p_game, 1);
end $$;

-- Calcule et enregistre (une seule fois) la case survivante de la case en cours.
create function public.impro_resolve(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_n int; v_max int; v_win uuid; v_method text; v_tally jsonb; v_ties int; v_absent int;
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
  elsif v_max = 0 then
    select id into v_win from public.impro_proposals where game_id = p_game and position = g.position order by shown_order limit 1;
    v_method := 'fallback';
  else
    select (array_agg(t.id order by random()))[1], count(*)::int into v_win, v_ties from (
      select x.id, (select count(*) from public.impro_votes v where v.proposal_id = x.id)::int as n
        from public.impro_proposals x where x.game_id = p_game and x.position = g.position) t where t.n = v_max;
    v_method := case when v_ties > 1 then 'tiebreak' else 'majority' end;
  end if;
  insert into public.impro_results (game_id, position, proposal_id, method, tally, voters)
  values (p_game, g.position, v_win, v_method, v_tally,
          (select count(*) from public.impro_votes where game_id = p_game and position = g.position))
  on conflict do nothing;

  -- Présence: un joueur qui n'a ni dessiné ni voté ce tour-ci s'éloigne; async, deux tours de suite = absent (il ne bloque plus personne).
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

-- Après le résultat: case suivante, ou fin de partie quand toutes les cases sont placées.
create function public.impro_after_result(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.position >= g.total_cases then
    perform public.impro_end(p_game, 'finished', 'completed');
  else
    perform public.impro_begin_round(p_game, g.position + 1);
  end if;
end $$;

-- Résout la case et enchaîne: async, directement la suite; live, le résultat reste caché jusqu'à ce que l'animateur le dévoile.
create function public.impro_conclude(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  perform public.impro_resolve(p_game);
  select * into g from public.impro_games where id = p_game;
  if g.mode = 'live' then
    update public.impro_games set status = 'result', result_shown = false, deadline_at = null, paused_left = null, phase_at = now() where id = p_game;
  else
    perform public.impro_notify(p_game, 'survivor');
    perform public.impro_after_result(p_game);
  end if;
end $$;

-- Fin de la phase de dessin: révèle (lettres tirées au sort), ou retient d'office, ou rejoue une case vide.
create function public.impro_close_drawing(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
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
  if v_n = 1 then
    perform public.impro_conclude(p_game);
  elsif g.mode = 'live' then
    update public.impro_games set status = 'reveal', deadline_at = null, paused_left = null, phase_at = now() where id = p_game;
  else
    update public.impro_games set status = 'voting', phase_at = now(), deadline_at = now() + make_interval(secs => vote_seconds) where id = p_game;
    perform public.impro_notify(p_game, 'voting');
  end if;
end $$;

-- Live: ouvre les votes (le chronomètre de vote part maintenant).
create function public.impro_open_voting(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'reveal' then raise exception 'ILLEGAL_PHASE'; end if;
  update public.impro_games set status = 'voting', phase_at = now(), paused_left = null, deadline_at = now() + make_interval(secs => vote_seconds) where id = p_game;
end $$;

create function public.impro_close_voting(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games;
begin
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'voting' then raise exception 'ILLEGAL_PHASE'; end if;
  perform public.impro_conclude(p_game);
end $$;

-- Une étape automatique (async seulement), ou l'abandon d'une partie inactive. Appelée avec la partie verrouillée.
create function public.impro_due(g public.impro_games) returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if g.status in ('finished', 'abandoned', 'expired') then return false; end if;
  if g.last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int) then return true; end if;
  if g.mode <> 'async' then return false; end if;
  if g.status = 'lobby' then return coalesce(g.deadline_at <= now(), false); end if;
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

create function public.impro_step_auto(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; v_active int;
begin
  select * into g from public.impro_games where id = p_game;
  if g.last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int) then
    perform public.impro_end(p_game, 'abandoned', 'inactive');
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

-- Applique les étapes dues d'une partie. Idempotent; le verrou de la partie sérialise les transitions concurrentes.
create function public.impro_tick(p_game uuid) returns void language plpgsql security definer set search_path = public as $$
declare g public.impro_games; n int := 0;
begin
  select * into g from public.impro_games where id = p_game;
  if not found or not public.impro_due(g) then return; end if;
  select * into g from public.impro_games where id = p_game for update;
  while n < 20 and found and public.impro_due(g) loop
    perform public.impro_step_auto(p_game);
    n := n + 1;
    select * into g from public.impro_games where id = p_game;
  end loop;
end $$;

-- Parties à faire avancer sans qu'aucun joueur n'ouvre l'application (planifié côté serveur, voir README).
create function public.impro_advance_due(p_limit int default 200) returns int language plpgsql security definer set search_path = public as $$
declare v_id uuid; n int := 0;
begin
  for v_id in select id from public.impro_games
               where status in ('lobby', 'drawing', 'reveal', 'voting', 'result')
                 and ((deadline_at is not null and deadline_at <= now()) or last_activity_at < now() - make_interval(days => (public.impro_rules() ->> 'abandon_days')::int))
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

-- Ce que l'interface doit proposer à ce joueur maintenant.
create function public.impro_my_action(g public.impro_games, p_uid uuid) returns text language plpgsql stable security definer set search_path = public as $$
declare v_active boolean;
begin
  if g.status in ('finished', 'abandoned', 'expired') then return 'done'; end if;
  v_active := exists (select 1 from public.impro_players where game_id = g.id and user_id = p_uid and status = 'active');
  if not v_active then return 'watch'; end if;
  if g.status = 'drawing' then
    return case when exists (select 1 from public.impro_proposals where game_id = g.id and position = g.position and author_id = p_uid) then 'wait' else 'draw' end;
  elsif g.status = 'voting' then
    return case when exists (select 1 from public.impro_votes where game_id = g.id and position = g.position and voter_id = p_uid) then 'wait' else 'vote' end;
  end if;
  return 'wait';
end $$;

-- Vue d'une partie pour un joueur, l'animateur ou un écran de diffusion: tout ce que l'interface affiche, filtré par l'étape.
-- Aucune proposition n'est visible avant sa révélation (sauf la sienne), aucun vote avant la clôture du scrutin, aucun auteur
-- avant le résultat. En mode public (écran de diffusion), aucune donnée personnelle ni commande n'est incluse.
create function public.impro_view(p_game uuid, p_uid uuid, p_public boolean default false) returns jsonb language plpgsql stable security definer set search_path = public as $$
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

  -- Résultats visibles: toute case passée, et la case en cours une fois dévoilée par l'animateur (ou en fin de partie).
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
    'id', g.id, 'mode', g.mode, 'status', g.status, 'step', public.impro_step_of(g), 'visibility', g.visibility,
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

create function public.impro_result(p_outcome text, p_game uuid, p_uid uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('outcome', p_outcome, 'game', public.impro_view(p_game, p_uid))
$$;

-- ───────────── RPC publiques ─────────────

create function public.impro_create_game(
  p_mode text, p_visibility text default 'invite', p_theme text default null, p_total int default 4, p_max_players int default null,
  p_draw_seconds int default null, p_vote_seconds int default null, p_host_plays boolean default true, p_theme_secret boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); r jsonb := public.impro_rules(); v_theme text := nullif(btrim(p_theme), '');
  v_max int; v_draw int; v_vote int; v_min int; v_id uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_mode not in ('async', 'live') then raise exception 'INVALID_MODE'; end if;
  if p_visibility not in ('open', 'invite') or (p_mode = 'live' and p_visibility <> 'invite') then raise exception 'INVALID_CONFIG'; end if;
  if v_theme is not null and char_length(v_theme) > 120 then raise exception 'INVALID_CONFIG'; end if;
  perform public.survivor_hit(v_uid, 'impro_create', 8, 3600);
  v_max := coalesce(p_max_players, (r -> 'players' ->> case p_mode when 'async' then 'async_default' else 'live_default' end)::int);
  v_draw := coalesce(p_draw_seconds, case p_mode when 'async' then (r -> 'async' ->> 'draw_hours')::int * 3600 else (r -> 'live' ->> 'draw_seconds')::int end);
  v_vote := coalesce(p_vote_seconds, case p_mode when 'async' then (r -> 'async' ->> 'vote_hours')::int * 3600 else (r -> 'live' ->> 'vote_seconds')::int end);
  perform public.impro_validate_config(p_mode, p_total, v_max, v_draw, v_vote);
  v_min := (r -> 'players' ->> case p_mode when 'async' then 'async_min' else 'live_min' end)::int;
  insert into public.impro_games (mode, visibility, host_id, host_plays, theme, theme_secret, total_cases, min_players, max_players, draw_seconds, vote_seconds, deadline_at)
  values (p_mode, p_visibility, v_uid, p_mode = 'async' or coalesce(p_host_plays, true),
          coalesce(v_theme, (select text from public.themes where in_bank and retired_at is null order by random() limit 1), 'Sans thème'),
          coalesce(p_theme_secret, false) and p_mode = 'live', p_total, v_min, v_max, v_draw, v_vote,
          case when p_mode = 'async' then now() + make_interval(hours => (r -> 'async' ->> 'lobby_hours')::int) end)
  returning id into v_id;
  if p_mode = 'async' or coalesce(p_host_plays, true) then perform public.impro_add_player(v_id, v_uid); end if;
  return public.impro_result('created', v_id, v_uid);
end $$;

-- Lobby seulement: l'animateur (ou le créateur) ajuste les paramètres avant le lancement.
create function public.impro_update_config(
  p_game uuid, p_theme text default null, p_total int default null, p_max_players int default null, p_draw_seconds int default null,
  p_vote_seconds int default null, p_host_plays boolean default null, p_theme_secret boolean default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; v_theme text := nullif(btrim(p_theme), ''); v_plays boolean;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.status <> 'lobby' then raise exception 'ILLEGAL_PHASE'; end if;
  if v_theme is not null and char_length(v_theme) > 120 then raise exception 'INVALID_CONFIG'; end if;
  perform public.impro_validate_config(g.mode, coalesce(p_total, g.total_cases), coalesce(p_max_players, g.max_players),
                                       coalesce(p_draw_seconds, g.draw_seconds), coalesce(p_vote_seconds, g.vote_seconds));
  if coalesce(p_max_players, g.max_players) < public.impro_active_count(p_game) then raise exception 'INVALID_CONFIG'; end if;
  v_plays := case when g.mode = 'async' then true else coalesce(p_host_plays, g.host_plays) end;
  update public.impro_games
     set theme = coalesce(v_theme, theme), total_cases = coalesce(p_total, total_cases), max_players = coalesce(p_max_players, max_players),
         draw_seconds = coalesce(p_draw_seconds, draw_seconds), vote_seconds = coalesce(p_vote_seconds, vote_seconds),
         host_plays = v_plays, theme_secret = case when g.mode = 'live' then coalesce(p_theme_secret, theme_secret) else false end
   where id = p_game;
  if v_plays then perform public.impro_add_player(p_game, v_uid);
  else delete from public.impro_players where game_id = p_game and user_id = v_uid; end if;
  return public.impro_result('updated', p_game, v_uid);
end $$;

-- Ce qu'un lien révèle avant d'être accepté: le mode, le thème (sauf s'il est tenu secret), le pseudonyme de l'animateur, rien d'autre.
create function public.impro_peek_invite(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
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

-- Rejoint une partie par son lien. Atomique (partie verrouillée), sans effet si déjà inscrit.
create function public.impro_join(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; v_id uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_join', 20, 60);
  select id into v_id from public.impro_games where invite_token = p_token;
  if v_id is null then raise exception 'INVITE_NOT_FOUND'; end if;
  select * into g from public.impro_games where id = v_id for update;
  perform public.impro_tick(v_id);
  select * into g from public.impro_games where id = v_id;
  if g.status in ('finished', 'abandoned', 'expired') then raise exception 'GAME_NOT_OPEN'; end if;
  if exists (select 1 from public.impro_players where game_id = v_id and user_id = v_uid and status = 'active') then
    return public.impro_result('joined', v_id, v_uid);
  end if;
  if g.mode = 'async' and g.status <> 'lobby' then raise exception 'GAME_NOT_OPEN'; end if;
  if v_uid = g.host_id and not g.host_plays then raise exception 'HOST_NOT_PLAYING'; end if;
  perform public.impro_add_player(v_id, v_uid);
  if g.mode = 'async' and public.impro_active_count(v_id) >= g.max_players then perform public.impro_start_locked(v_id); end if;
  return public.impro_result('joined', v_id, v_uid);
end $$;

-- Quitter une partie. Lobby: la place est libérée. En cours: le joueur ne bloque plus personne (ses dessins déjà envoyés restent).
create function public.impro_leave(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; me public.impro_players;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into g from public.impro_games where id = p_game for update;
  select * into me from public.impro_players where game_id = p_game and user_id = v_uid;
  if not found then raise exception 'GAME_NOT_FOUND'; end if;
  if me.status = 'left' or g.status in ('finished', 'abandoned', 'expired') then return public.impro_result('left', p_game, v_uid); end if;
  if g.status = 'lobby' then
    if v_uid = g.host_id and g.mode = 'async' then raise exception 'HOST_CANNOT_LEAVE'; end if;
    delete from public.impro_players where game_id = p_game and user_id = v_uid;
  else
    update public.impro_players set status = 'left', left_reason = 'quit', left_at = now() where game_id = p_game and user_id = v_uid;
  end if;
  perform public.impro_tick(p_game);
  return public.impro_result('left', p_game, v_uid);
end $$;

-- Lance la partie (lobby). Live: l'animateur. Async: le créateur, dès que le nombre minimal de joueurs est atteint.
create function public.impro_start(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.status <> 'lobby' then return public.impro_result('started', p_game, v_uid); end if;
  perform public.impro_start_locked(p_game);
  return public.impro_result('started', p_game, v_uid);
end $$;

-- Annule une partie (animateur/créateur). Async: seulement avant le lancement. Idempotent.
create function public.impro_cancel(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.status in ('finished', 'abandoned', 'expired') then return public.impro_result('cancelled', p_game, v_uid); end if;
  if g.mode = 'async' and g.status <> 'lobby' then raise exception 'ILLEGAL_PHASE'; end if;
  perform public.impro_end(p_game, 'abandoned', 'cancelled');
  return public.impro_result('cancelled', p_game, v_uid);
end $$;

-- Live: fait avancer la partie d'une étape. L'étape attendue protège des doubles clics et des commandes périmées (STALE_STEP).
--   lobby → drawing → reveal → voting → result_hidden (scrutin clos) → result (dévoilé) → case suivante ou fin.
create function public.impro_host_step(p_game uuid, p_step text, p_position int default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_host', 60, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or g.host_id <> v_uid then raise exception 'GAME_NOT_FOUND'; end if;
  if g.mode <> 'live' then raise exception 'NOT_LIVE'; end if;
  if p_step is distinct from public.impro_step_of(g) or (p_position is not null and p_position <> g.position) then raise exception 'STALE_STEP'; end if;
  case p_step
    when 'lobby' then perform public.impro_start_locked(p_game);
    when 'drawing' then perform public.impro_close_drawing(p_game);
    when 'reveal' then perform public.impro_open_voting(p_game);
    when 'voting' then perform public.impro_close_voting(p_game);
    when 'result_hidden' then update public.impro_games set result_shown = true where id = p_game;
    when 'result' then perform public.impro_after_result(p_game);
    else raise exception 'ILLEGAL_PHASE';
  end case;
  return public.impro_result('stepped', p_game, v_uid);
end $$;

-- Dessin envoyé pour la case en cours: un seul par joueur et par case, définitif.
create function public.impro_submit_proposal(p_game uuid, p_position int, p_submission uuid, p_image text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; o record;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_submit', 12, 60);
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
  perform public.impro_tick(p_game);
  return public.impro_result('submitted', p_game, v_uid);
end $$;

-- Vote définitif pour une proposition révélée: pas pour la sienne, une seule fois par case.
create function public.impro_vote(p_game uuid, p_position int, p_proposal uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); g public.impro_games; x public.impro_proposals; v_prev uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_vote', 30, 60);
  select * into g from public.impro_games where id = p_game for update;
  if not found or not public.impro_can_see(p_game, v_uid) then raise exception 'GAME_NOT_FOUND'; end if;
  select proposal_id into v_prev from public.impro_votes where game_id = p_game and position = p_position and voter_id = v_uid;
  if v_prev is not null then
    if v_prev = p_proposal then return public.impro_result('duplicate', p_game, v_uid); end if;
    raise exception 'ALREADY_VOTED';
  end if;
  perform public.impro_tick(p_game);
  select * into g from public.impro_games where id = p_game;
  if g.status <> 'voting' or not public.impro_is_open(g) then raise exception 'PHASE_CLOSED'; end if;
  if p_position is distinct from g.position::int then raise exception 'STALE_POSITION'; end if;
  if not exists (select 1 from public.impro_players where game_id = p_game and user_id = v_uid and status = 'active') then raise exception 'NOT_A_PLAYER'; end if;
  select * into x from public.impro_proposals where id = p_proposal and game_id = p_game and position = g.position and label is not null;
  if not found then raise exception 'INVALID_PROPOSAL'; end if;
  if x.author_id = v_uid then raise exception 'OWN_PROPOSAL'; end if;
  insert into public.impro_votes (game_id, position, voter_id, proposal_id) values (p_game, g.position, v_uid, p_proposal);
  perform public.impro_tick(p_game);
  return public.impro_result('voted', p_game, v_uid);
end $$;

create function public.impro_get_game(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v jsonb;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_get', 240, 60);
  if not public.impro_can_see(p_game, v_uid) then raise exception 'GAME_NOT_FOUND'; end if;
  perform public.impro_tick(p_game);
  v := public.impro_view(p_game, v_uid);
  if v is null then raise exception 'GAME_NOT_FOUND'; end if;
  return v;
end $$;

-- Écran de diffusion: s'enregistre avec le jeton d'affichage (lecture seule), puis lit la vue publique.
create function public.impro_display_join(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_display', 30, 60);
  select id into v_id from public.impro_games where display_token = p_token;
  if v_id is null then raise exception 'GAME_NOT_FOUND'; end if;
  perform 1 from public.impro_games where id = v_id for update;
  if not exists (select 1 from public.impro_viewers where game_id = v_id and user_id = v_uid) then
    if (select count(*) from public.impro_viewers where game_id = v_id) >= (public.impro_rules() ->> 'max_viewers')::int then raise exception 'TOO_MANY_VIEWERS'; end if;
    insert into public.impro_viewers (game_id, user_id) values (v_id, v_uid);
  end if;
  perform public.impro_tick(v_id);
  return public.impro_view(v_id, v_uid, true);
end $$;

-- Vue publique pour un écran déjà enregistré (ou l'animateur): jamais de donnée personnelle.
create function public.impro_get_display(p_game uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v jsonb;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  perform public.survivor_hit(v_uid, 'impro_get', 240, 60);
  if not (exists (select 1 from public.impro_viewers where game_id = p_game and user_id = v_uid)
          or exists (select 1 from public.impro_games where id = p_game and host_id = v_uid)) then
    raise exception 'GAME_NOT_FOUND';
  end if;
  perform public.impro_tick(p_game);
  v := public.impro_view(p_game, v_uid, true);
  if v is null then raise exception 'GAME_NOT_FOUND'; end if;
  return v;
end $$;

-- Mes parties (jouées ou animées), les plus récentes d'abord. Les parties purgées n'apparaissent plus.
create function public.impro_my_games() returns setof jsonb language plpgsql security definer set search_path = public as $$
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
      'max_players', g.max_players, 'invite_token', g.invite_token, 'created_at', g.created_at);
  end loop;
end $$;

-- ───────────── Stockage privé des dessins ─────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('impro', 'impro', false, 262144, array['image/png'])
on conflict (id) do nothing;

-- Chemin: <joueur>/<partie>/<soumission>.png. Seul un joueur actif dépose, pendant la phase de dessin.
create function public.impro_can_upload(p_name text) returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_game uuid; g public.impro_games;
begin
  if p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.png$' then return false; end if;
  v_game := (storage.foldername(p_name))[2]::uuid;
  select * into g from public.impro_games where id = v_game;
  return found and (storage.foldername(p_name))[1] = auth.uid()::text and g.status = 'drawing'
     and exists (select 1 from public.impro_players where game_id = v_game and user_id = auth.uid() and status = 'active');
end $$;

-- Lecture: ses propres envois, et les propositions déjà révélées d'une partie que l'on peut voir (joueur, animateur, écran).
create function public.impro_can_read_file(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select (storage.foldername(p_name))[1] = auth.uid()::text
      or exists (select 1 from public.impro_proposals x where x.image_path = p_name and x.label is not null and public.impro_can_see(x.game_id, auth.uid()))
$$;

-- Ni mise à jour ni suppression par un client: un dessin envoyé est définitif (la purge passe par la file `storage_deletions`).
create policy storage_impro_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'impro' and public.impro_can_upload(name));
create policy storage_impro_read on storage.objects for select to authenticated
  using (bucket_id = 'impro' and public.impro_can_read_file(name));

-- ───────────── Droits d'exécution: tout est fermé, sauf l'API publique ─────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'impro\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname = any (array['impro_rules', 'impro_create_game', 'impro_update_config', 'impro_peek_invite', 'impro_join', 'impro_leave',
        'impro_start', 'impro_cancel', 'impro_host_step', 'impro_submit_proposal', 'impro_vote', 'impro_get_game', 'impro_display_join',
        'impro_get_display', 'impro_my_games', 'impro_can_upload', 'impro_can_read_file']) then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    if f.proname = 'impro_advance_due' then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end $$;

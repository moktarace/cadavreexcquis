-- Cases Impro — notifications Web Push.
-- S'abonner = consentir: un joueur sans abonnement (ou qui s'est désabonné) ne reçoit rien et aucune notification
-- n'est mise en file pour lui. Types (`kind`): début de partie, à toi de dessiner, votes ouverts, case survivante,
-- BD terminée, suppression proche. Les envois sont groupés (un seul message en attente par joueur et par événement)
-- et respectent la période de silence choisie (heure de Paris).
-- L'envoi réel est fait par l'Edge Function `dispatch` (clés VAPID et secret côté serveur seulement).

create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  quiet_start  smallint check (quiet_start between 0 and 23),
  quiet_end    smallint check (quiet_end between 0 and 23),
  created_at   timestamptz not null default now()
);
create index push_subscriptions_user on public.push_subscriptions (user_id);

create table public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('impro_started', 'impro_draw', 'impro_vote', 'impro_survivor', 'impro_finished', 'impro_expiring')),
  group_key   text not null,                     -- regroupe les événements répétitifs
  payload     jsonb not null,                    -- inclut l'URL cible exacte (chemin relatif)
  count       int not null default 1,
  created_at  timestamptz not null default now(),
  send_after  timestamptz not null default now(),
  sent_at     timestamptz,
  attempts    int not null default 0
);
-- Un seul envoi en attente par (joueur, groupe).
create unique index notifications_pending_group on public.notifications (user_id, group_key) where sent_at is null;

alter table public.push_subscriptions enable row level security;
alter table public.notifications enable row level security;
-- Un joueur gère ses propres abonnements (le client les écrit directement) et lit ses propres notifications.
create policy push_owner on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy notifications_owner on public.notifications for select to authenticated using (user_id = auth.uid());
revoke all on public.push_subscriptions, public.notifications from anon;
revoke insert, update, delete on public.notifications from authenticated;

create function public.in_quiet_hours(p_start smallint, p_end smallint, p_ts timestamptz default now()) returns boolean
language sql stable as $$
  select case
    when p_start is null or p_end is null or p_start = p_end then false
    when p_start < p_end then extract(hour from p_ts at time zone 'Europe/Paris') >= p_start
                          and extract(hour from p_ts at time zone 'Europe/Paris') < p_end
    else extract(hour from p_ts at time zone 'Europe/Paris') >= p_start
      or extract(hour from p_ts at time zone 'Europe/Paris') < p_end
  end;
$$;

-- Met une notification en file pour un joueur abonné (sans effet pour les autres). Un événement répété avant l'envoi
-- incrémente le compteur du même message.
create function public.enqueue_notification(p_user uuid, p_kind text, p_group text, p_url text, p_delay interval default interval '2 minutes') returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.push_subscriptions s where s.user_id = p_user) then return; end if;
  insert into public.notifications (user_id, kind, group_key, payload, send_after)
  values (p_user, p_kind, p_group, jsonb_build_object('url', p_url), now() + p_delay)
  on conflict (user_id, group_key) where sent_at is null
  do update set count = public.notifications.count + 1, payload = excluded.payload;
end $$;

-- Réserve les notifications dues (SKIP LOCKED) et renvoie, pour chacune, les abonnements qui ne sont pas en période
-- de silence. Une notification dont tous les abonnements sont en silence reste en file.
create function public.claim_due_notifications(p_limit int default 100)
returns table (notification_id uuid, kind text, count int, payload jsonb, attempts int, subscription_id uuid, endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select n.id from public.notifications n
    where n.sent_at is null and n.send_after <= now()
      and exists (
        select 1 from public.push_subscriptions s
        where s.user_id = n.user_id and not public.in_quiet_hours(s.quiet_start, s.quiet_end)
      )
    order by n.created_at limit p_limit
    for update skip locked
  ), claimed as (
    update public.notifications n set sent_at = now(), attempts = n.attempts + 1
    from due where n.id = due.id
    returning n.id, n.user_id, n.kind, n.count, n.payload, n.attempts
  )
  select c.id, c.kind, c.count, c.payload, c.attempts, s.id, s.endpoint, s.p256dh, s.auth
  from claimed c
  join public.push_subscriptions s on s.user_id = c.user_id and not public.in_quiet_hours(s.quiet_start, s.quiet_end);
end $$;

-- Échec d'envoi: la notification repart dans 5 minutes, trois tentatives au plus.
create function public.release_notification(p_id uuid) returns void language sql security definer set search_path = public as $$
  update public.notifications set sent_at = null, send_after = now() + interval '5 minutes'
  where id = p_id and attempts < 3;
$$;

revoke all on function public.in_quiet_hours(smallint, smallint, timestamptz), public.enqueue_notification(uuid, text, text, text, interval),
  public.claim_due_notifications(int), public.release_notification(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_due_notifications(int), public.release_notification(uuid) to service_role;

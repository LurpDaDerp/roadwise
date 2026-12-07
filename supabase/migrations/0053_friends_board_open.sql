-- 0053_friends_board_open: friends always see each other's Safety Rating, category scores and
-- miles. These have no setting.
--
--   * share_rating and share_categories are on for every driver and stay on: update_profile no
--     longer changes them (an older build that still sends them changes nothing), and no read
--     checks them: a friend's card (private.public_card) carries the rating and get_profile hands
--     a friend the category scores. Anyone who isn't a friend still sees neither.
--   * public.progress.scores_90d: the six category scores of the last 90 days, whole numbers
--     (half up), each null where it has no score; written with the rating by refresh_rating and
--     refresh_ratings_daily, and filled in here for every driver who has a rating or miles.
--   * get_friends_board() lists the caller and every friend (blocked either way left out), by
--     Safety Rating, unranked last. Every row carries miles_90d, miles_total (every kept drive
--     ever, "Wasn't driving" and passenger rides left out) and scores.
--
-- Achievements, the last 30 days' stats and the heat map keep their settings.

update public.profiles set share_rating = true, share_categories = true where not (share_rating and share_categories);
alter table public.profiles alter column share_categories set default true;

-- update_profile: each argument null = unchanged; p_share_rating and p_share_categories change nothing
create or replace function public.update_profile(p_units text default null, p_state text default null, p_heatmap_visibility text default null,
  p_share_rating boolean default null, p_share_categories boolean default null, p_share_achievements boolean default null,
  p_share_stats boolean default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'update_profile requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  if p_units is not null and p_units not in ('mi', 'km') then
    raise exception 'units must be mi or km' using errcode = 'invalid_parameter_value';
  end if;
  if p_state is not null and p_state <> '' and p_state !~ '^[A-Z]{2}$' then
    raise exception 'state must be a two-letter US state code' using errcode = 'invalid_parameter_value';
  end if;
  if p_heatmap_visibility is not null and p_heatmap_visibility not in ('only_me', 'friends') then
    raise exception 'heatmap_visibility must be only_me or friends' using errcode = 'invalid_parameter_value';
  end if;
  update public.profiles set
    units = coalesce(p_units, units),
    state = case when p_state is null then state when p_state = '' then null else p_state end,
    heatmap_visibility = coalesce(p_heatmap_visibility, heatmap_visibility),
    share_rating = true,
    share_categories = true,
    share_achievements = coalesce(p_share_achievements, share_achievements),
    share_stats = coalesce(p_share_stats, share_stats)
  where id = v_uid;
  if not found then
    raise exception 'no profile for user' using errcode = 'no_data_found';
  end if;
end $$;

alter table public.progress add column if not exists scores_90d jsonb;


-- rating_at's 'scores' as whole numbers (half up), each null where it has no score
create or replace function private.whole_scores(s jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case when s is null then null else jsonb_build_object(
    'acceleration', case when s ->> 'acceleration' is null then null else private.round_half_up((s ->> 'acceleration')::float8, 0)::int end,
    'braking', case when s ->> 'braking' is null then null else private.round_half_up((s ->> 'braking')::float8, 0)::int end,
    'turning', case when s ->> 'turning' is null then null else private.round_half_up((s ->> 'turning')::float8, 0)::int end,
    'attention', case when s ->> 'attention' is null then null else private.round_half_up((s ->> 'attention')::float8, 0)::int end,
    'phone', case when s ->> 'phone' is null then null else private.round_half_up((s ->> 'phone')::float8, 0)::int end,
    'speed', case when s ->> 'speed' is null then null else private.round_half_up((s ->> 'speed')::float8, 0)::int end) end
$$;

-- the public card of one driver as p_viewer sees it (the caller has already been checked): the
-- rating only for the driver themself or a friend
create or replace function private.public_card(p_user uuid, p_viewer uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('user_id', p.id, 'username', p.username,
      'safety_rating', case when s.ok then g.safety_rating end,
      'ranked', s.ok and g.ranked)
    -- LEGACY (Phase B removes): what a build from before 0023 reads
    || jsonb_build_object('level', 1, 'streak', 0, 'league_tier', 'bronze')
  from public.profiles p join public.progress g on g.user_id = p.id
    cross join lateral (select private.shares_with(p.id, p_viewer, true) as ok) s
  where p.id = p_user
$$;

-- get_profile(p_username): the public profile, or "not found" (also when blocked either way), which
-- still counts against the 60/min. A friend always sees the rating and the category scores; the
-- badges, stats and heat map follow the driver's settings; anyone else sees the name and nothing more.
create or replace function public.get_profile(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_other uuid;
  v_rel text;
  v_friend boolean;
  v_self boolean;
  pr public.profiles%rowtype;
  v_scores jsonb := null;
begin
  if v_uid is null then
    raise exception 'get_profile requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  if p_username is null or char_length(p_username) > 20 then
    raise exception 'username must be 3 to 20 characters' using errcode = 'invalid_parameter_value';
  end if;
  perform private.require_rate_limit(v_uid, 'get_profile', interval '1 minute', 60);
  select * into pr from public.profiles p
    where p.username operator(extensions.=) p_username::extensions.citext and p.onboarded_at is not null;
  v_other := pr.id;
  if v_other is null or private.blocked_either(v_uid, v_other) then
    return private.refusal('P0002', 'profile not found', 404);
  end if;
  v_self := v_other = v_uid;
  v_friend := not v_self and private.are_friends(v_uid, v_other);
  v_rel := case
    when v_self then 'self'
    when v_friend then 'friend'
    when exists (select 1 from public.friend_requests r where r.from_id = v_other and r.to_id = v_uid) then 'incoming'
    when exists (select 1 from public.friend_requests r where r.from_id = v_uid and r.to_id = v_other) then 'outgoing'
    else 'none' end;
  -- the category scores of the last 90 days, whole numbers (half up), each null where it has no
  -- score (Attention without DashPal, Phone use before any drive was watched for it)
  if v_self or v_friend then
    v_scores := private.whole_scores(private.rating_at(v_other, now()) -> 'scores');
  end if;
  return private.public_card(v_other, v_uid) || jsonb_build_object(
    'achievements', case when v_self or (v_friend and pr.share_achievements)
      then coalesce((select jsonb_agg(a.achievement_id order by a.unlocked_at) from public.user_achievements a where a.user_id = v_other), '[]'::jsonb)
      else '[]'::jsonb end,
    'scores', v_scores,
    -- LEGACY (Phase B removes): clans are server-only; an older build reads the key
    'clan', null,
    'relationship', v_rel,
    'can_view_stats', v_self or (v_friend and pr.share_stats),
    'can_view_heatmap', v_self or (v_friend and pr.heatmap_visibility = 'friends'));
end $$;

create or replace function private.refresh_rating(p_user uuid) returns void
language plpgsql volatile set search_path = public as $$
declare
  v_r jsonb;
begin
  v_r := private.rating_at(p_user, now());
  update public.progress set
    miles_90d = least((v_r ->> 'miles')::numeric, 999999),
    safety_rating = (v_r ->> 'rating')::numeric,
    ranked = (v_r ->> 'ranked')::boolean,
    scores_90d = private.whole_scores(v_r -> 'scores'),
    rating_week_ago = case when v_r ->> 'rating' is null then null else private.rating_as_of(p_user, now() - interval '7 days') end,
    rating_updated_at = now()
  where user_id = p_user;
end $$;

-- cron: ages change daily, so every driver with a rating (or miles in the window) is refreshed. The
-- columns and values are private.refresh_rating's (keep the two in step).
create or replace function private.refresh_ratings_daily() returns int
language plpgsql volatile set search_path = public as $$
declare
  v_users uuid[];
  v_seen timestamptz[];
  v_r jsonb[];
  v_week_ago numeric[];
  v_n int;
begin
  -- every due driver's rating as of now() and 7 days before, read without a row lock (offset 0 keeps
  -- rating_at to one call per driver)
  select array_agg(s.user_id), array_agg(s.rating_updated_at), array_agg(s.r),
         array_agg(case when s.r ->> 'rating' is null then null else private.rating_as_of(s.user_id, now() - interval '7 days') end)
    into v_users, v_seen, v_r, v_week_ago
    from (select g.user_id, g.rating_updated_at, private.rating_at(g.user_id, now()) as r
          from public.progress g
          where (g.miles_90d > 0 or g.safety_rating is not null)
            and (g.rating_updated_at is null or g.rating_updated_at < now() - interval '20 hours')
          offset 0) s;
  if v_users is null then
    return 0;
  end if;
  -- one statement, so each row is locked only until the run commits right after it; a row refreshed
  -- meanwhile (its rating_updated_at moved) keeps the fresher value
  update public.progress g set
    miles_90d = least((u.r ->> 'miles')::numeric, 999999),
    safety_rating = (u.r ->> 'rating')::numeric,
    ranked = (u.r ->> 'ranked')::boolean,
    scores_90d = private.whole_scores(u.r -> 'scores'),
    rating_week_ago = u.week_ago,
    rating_updated_at = now()
  from unnest(v_users, v_seen, v_r, v_week_ago) as u(user_id, seen, r, week_ago)
  where g.user_id = u.user_id and g.rating_updated_at is not distinct from u.seen;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- every driver with a rating or miles gets their scores now (the rest have none to show)
update public.progress g set scores_90d = private.whole_scores(private.rating_at(g.user_id, now()) -> 'scores')
  where g.miles_90d > 0 or g.safety_rating is not null;

-- get_friends_board() -> [{ rank, user_id, username, value, ranked, is_me, miles_90d, miles_total, scores }]:
-- the caller and every friend (blocked either way left out), by rating, unranked last
create or replace function public.get_friends_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'get_friends_board requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('rank', x.rank, 'user_id', x.user_id, 'username', x.username,
        'value', x.value, 'ranked', x.ranked, 'is_me', x.user_id = v_uid, 'miles_90d', x.miles_90d,
        'miles_total', x.miles_total, 'scores', x.scores) order by x.rank)
    from (
      select (row_number() over (order by y.value desc nulls last, y.username))::int as rank, y.*
      from (
        select p.id as user_id, p.username, g.ranked,
          case when g.ranked then g.safety_rating else null end as value,
          g.miles_90d, g.scores_90d as scores,
          (select coalesce(sum(t.miles), 0) from public.trips t
            where t.user_id = u.id and not t.not_driving) as miles_total
        from (select v_uid as id
              union
              select case when f.user_a = v_uid then f.user_b else f.user_a end from public.friendships f where f.user_a = v_uid or f.user_b = v_uid) u
        join public.profiles p on p.id = u.id join public.progress g on g.user_id = u.id
        where u.id = v_uid or not private.blocked_either(v_uid, u.id)
      ) y
    ) x), '[]'::jsonb);
end $$;

revoke all on function private.whole_scores(jsonb) from public, anon, authenticated;
revoke all on function private.public_card(uuid, uuid) from public, anon, authenticated;
notify pgrst, 'reload schema';

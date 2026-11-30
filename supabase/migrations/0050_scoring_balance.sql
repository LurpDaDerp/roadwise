-- 0050_scoring_balance: gentler, more even category scores (packages/scoring, to the digit).
--
--   * Typical rates (the rate that scores 85): braking 3 hard brakes per 100 slowdowns (was 1),
--     acceleration 3 hard starts per 100 speed-ups, turning 4 sharp turns per 100 turns, Speed 8
--     weighted seconds over the line per 100 s with a limit. Phone use (0.040) and Attention (0.024)
--     keep theirs.
--   * The Safety Rating's prior is clean driving: per category r = W / (O + prior), so a window with
--     no events scores 100, and a few events on little driving are still spread over at least the
--     prior's opportunities (60 slowdowns, speed-ups and turns; 3600 s for Speed, Phone use and
--     Attention). It was (W + prior x rate) / (O + prior), which held a clean window near 85.
--   * The drive score (Wrapped's average score) uses the new rates; its floors are unchanged.
--
-- Nothing a driver recorded is rewritten. The derived values are rebuilt as 0048 rebuilt them: every
-- stored rating (with rating_week_ago), every private.monthly_stats month and the Wrapped archive.
-- Detection is unchanged, so the scoring version stays 14.
--
-- Same signatures: CREATE OR REPLACE keeps owners and grants (closed to anon and authenticated).
-- Deploy: this migration (off-peak; it rebuilds every rating), then finalize-trip, then the app.

create or replace function private.rating_at(p_user uuid, p_at timestamp with time zone)
 returns jsonb
 language plpgsql
 stable
 set search_path to 'public'
as $function$
declare
  v_miles numeric;
  bw float8; bo float8; aw float8; ao float8; tw float8; tow float8; sw float8; so float8; pw float8; po float8;
  ap float8; ao_att float8;
  s_b float8; s_a float8; s_t float8; s_s float8; s_att float8; s_p float8;
  v_mean float8;
begin
  if p_user is null or p_at is null then
    raise exception 'user and time are required' using errcode = 'invalid_parameter_value';
  end if;
  with d as materialized (
    select t.id, t.client_trip_id, t.started_at, t.miles, t.slowdowns, t.speedups, t.turns, t.limit_s, t.phone_s,
      private.recency_weight(floor(extract(epoch from (p_at - t.started_at)) / 86400)::int) as w,
      -- scoring watchedSeconds: the covered seconds held to the moving seconds
      case when t.miles > 0 and t.dashcam_moving_s > 0 and t.dashcam_covered_s > 0
           then least(t.dashcam_covered_s, t.dashcam_moving_s)::float8
           else 0::float8 end as watched_s
    from public.trips t
    where t.user_id = p_user and t.scored and not t.not_driving
      and t.started_at > p_at - interval '2160 hours' and t.started_at <= p_at
  ),
  -- materialized: computed once, whatever the plan (a generic plan that guesses one drive would
  -- otherwise run the whole aggregate again for every drive)
  ev as materialized (
    -- every category's weight, summed in the event order; its count
    select e.trip_id,
      sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_brake') as b_w,
      count(*) filter (where e.type = 'hard_brake') as b_n,
      sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_accel') as a_w,
      count(*) filter (where e.type = 'hard_accel') as a_n,
      sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_corner') as t_w,
      count(*) filter (where e.type = 'hard_corner') as t_n,
      sum(private.speeding_weight(e.duration_s, e.measured, e.tier) order by e.started_at, e.client_event_id) filter (where e.type = 'speeding') as s_w,
      -- scoring speedingChargedS: max(1, duration), every second over the line
      sum(greatest(1::float8, greatest(0::float8, e.duration_s::float8)) order by e.started_at, e.client_event_id) filter (where e.type = 'speeding') as s_n,
      sum(private.phone_pickup_weight(e.duration_s, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'phone_pickup') as p_w,
      -- scoring phoneInHandS: the seconds in hand clamped to 0..43 200
      sum(least(43200::float8, greatest(0::float8, e.duration_s::float8)) order by e.started_at, e.client_event_id) filter (where e.type = 'phone_pickup') as p_n,
      sum(private.attention_weight(e.type, e.duration_s, e.measured) order by e.started_at, e.client_event_id) filter (where e.type in ('eyes_off', 'drowsy')) as att
    from d join public.trip_events e on e.trip_id = d.id
    -- (a drive's events are its driver's: the user filter only lets the planner read them by user)
    where e.status = 'active' and e.user_id = p_user
    group by e.trip_id
  ),
  x as (
    select d.client_trip_id, d.started_at, d.miles, d.w,
      d.w * coalesce(ev.b_w, 0::float8) as b_w,
      d.w * greatest(coalesce(d.slowdowns, 0), coalesce(ev.b_n, 0))::float8 as b_o,
      d.w * coalesce(ev.a_w, 0::float8) as a_w,
      d.w * greatest(coalesce(d.speedups, 0), coalesce(ev.a_n, 0))::float8 as a_o,
      d.w * coalesce(ev.t_w, 0::float8) as t_w,
      d.w * greatest(coalesce(d.turns, 0), coalesce(ev.t_n, 0))::float8 as t_o,
      d.w * coalesce(ev.s_w, 0::float8) as s_w,
      d.w * greatest(coalesce(d.limit_s, 0)::float8, coalesce(ev.s_n, 0::float8)) as s_o,
      d.w * coalesce(ev.p_w, 0::float8) as p_w,
      d.w * greatest(coalesce(d.phone_s, 0)::float8, coalesce(ev.p_n, 0::float8)) as p_o,
      d.w * coalesce(ev.att, 0::float8) as att_w,
      -- Attention's count is 0: only watched seconds open it
      d.w * d.watched_s as att_o
    from d left join ev on ev.trip_id = d.id
  )
  select coalesce(sum(greatest(x.miles, 0)), 0),
    coalesce(sum(x.b_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.b_o order by x.started_at, x.client_trip_id), 0::float8),
    coalesce(sum(x.a_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.a_o order by x.started_at, x.client_trip_id), 0::float8),
    coalesce(sum(x.t_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.t_o order by x.started_at, x.client_trip_id), 0::float8),
    coalesce(sum(x.s_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.s_o order by x.started_at, x.client_trip_id), 0::float8),
    coalesce(sum(x.p_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.p_o order by x.started_at, x.client_trip_id), 0::float8),
    coalesce(sum(x.att_w order by x.started_at, x.client_trip_id), 0::float8), coalesce(sum(x.att_o order by x.started_at, x.client_trip_id), 0::float8)
    into v_miles, bw, bo, aw, ao, tw, tow, sw, so, pw, po, ap, ao_att
  from x;
  if v_miles <= 0 then
    return jsonb_build_object('rating', null, 'ranked', false, 'miles', 0, 'scores', jsonb_build_object(
      'acceleration', null, 'braking', null, 'turning', null, 'attention', null, 'phone', null, 'speed', null));
  end if;
  -- scoring BASELINE: braking 0.030 / 60, acceleration 0.030 / 60, turning 0.040 / 60, speed 0.080 / 3600,
  -- phone 0.040 / 3600, attention 0.024 / 3600; the prior is clean driving: r = W / (O + prior)
  s_b := private.rate_score(bw / (bo + 60::float8), 0.030::float8);
  s_a := private.rate_score(aw / (ao + 60::float8), 0.030::float8);
  s_t := private.rate_score(tw / (tow + 60::float8), 0.040::float8);
  s_s := private.rate_score(sw / (so + 3600::float8), 0.080::float8);
  -- not tracked, no score: no phone seconds and no pickup in the window (every drive before 0026)
  s_p := case when po > 0 then private.rate_score(pw / (po + 3600::float8), 0.040::float8) end;
  -- no DashPal drive in the window, no score
  s_att := case when ao_att > 0 then private.rate_score(ap / (ao_att + 3600::float8), 0.024::float8) end;
  v_mean := private.weighted_score(s_a, s_b, s_t, s_att, s_p, s_s);
  return jsonb_build_object(
    'rating', case when v_mean is null then null else round(private.round_half_up(least(100::float8, greatest(0::float8, v_mean)), 1)::numeric, 1) end,
    'ranked', v_miles >= 10, 'miles', v_miles,
    'scores', jsonb_build_object('acceleration', s_a, 'braking', s_b, 'turning', s_t, 'attention', s_att, 'phone', s_p, 'speed', s_s));
end $function$
;

create or replace function private.wrapped_trips(p_month text, p_user uuid default null)
returns table (user_id uuid, trip_id uuid, started_at timestamptz, tz text, miles numeric, duration_s int, clean boolean,
  n_hard int, n_speeding int, n_pickup int, score double precision)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
declare
  v_d0 date := private.wrapped_month_start(p_month);
  v_d1 date := (private.wrapped_month_start(p_month) + interval '1 month')::date;
  v_ids uuid[];
begin
  if p_user is null then
    -- the started_at range lets the planner read the BRIN index; a local day is within a day of
    -- its UTC start, so three days each side keep every drive of the month
    select coalesce(array_agg(t.id), '{}') into v_ids from public.trips t
    where t.scored and not t.not_driving and t.local_day >= v_d0 and t.local_day < v_d1
      and t.started_at >= (v_d0::timestamp at time zone 'UTC') - interval '3 days'
      and t.started_at < (v_d1::timestamp at time zone 'UTC') + interval '3 days';
  else
    select coalesce(array_agg(t.id), '{}') into v_ids from public.trips t
    where t.user_id = p_user and t.scored and not t.not_driving and t.local_day >= v_d0 and t.local_day < v_d1;
  end if;
  return query
  with d as materialized (
    select t.id, t.user_id, t.started_at, t.tz, t.miles, t.duration_s, t.clean,
      coalesce(t.slowdowns, 0) as slowdowns, coalesce(t.speedups, 0) as speedups, coalesce(t.turns, 0) as turns,
      least(coalesce(t.limit_s, 0), coalesce(t.moving_s, 0)) as limit_s, least(coalesce(t.phone_s, 0), coalesce(t.moving_s, 0)) as phone_s,
      -- scoring watchedSeconds
      case when t.miles > 0 and t.dashcam_moving_s > 0 and t.dashcam_covered_s > 0
           then least(t.dashcam_covered_s, t.dashcam_moving_s)::float8
           else 0::float8 end as watched_s
    from public.trips t where t.id = any(v_ids)
  ),
  ev as (
    select e.trip_id,
      count(*) filter (where e.type in ('hard_brake', 'hard_accel', 'hard_corner')) as n_hard,
      count(*) filter (where e.type = 'speeding') as n_speeding,
      count(*) filter (where e.type = 'phone_pickup') as n_pickup,
      coalesce(sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_brake'), 0::float8) as b_w,
      count(*) filter (where e.type = 'hard_brake') as b_n,
      coalesce(sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_accel'), 0::float8) as a_w,
      count(*) filter (where e.type = 'hard_accel') as a_n,
      coalesce(sum(private.hard_event_weight(e.type, e.tier, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'hard_corner'), 0::float8) as t_w,
      count(*) filter (where e.type = 'hard_corner') as t_n,
      coalesce(sum(private.speeding_weight(e.duration_s, e.measured, e.tier) order by e.started_at, e.client_event_id) filter (where e.type = 'speeding'), 0::float8) as s_w,
      -- scoring speedingChargedS: max(1, duration)
      coalesce(sum(greatest(1::float8, greatest(0::float8, e.duration_s::float8)) order by e.started_at, e.client_event_id) filter (where e.type = 'speeding'), 0::float8) as s_n,
      coalesce(sum(private.phone_pickup_weight(e.duration_s, e.measured) order by e.started_at, e.client_event_id) filter (where e.type = 'phone_pickup'), 0::float8) as p_w,
      -- scoring phoneInHandS: the seconds in hand clamped to 0..43 200
      coalesce(sum(least(43200::float8, greatest(0::float8, e.duration_s::float8)) order by e.started_at, e.client_event_id) filter (where e.type = 'phone_pickup'), 0::float8) as p_n,
      coalesce(sum(private.attention_weight(e.type, e.duration_s, e.measured) order by e.started_at, e.client_event_id) filter (where e.type in ('eyes_off', 'drowsy')), 0::float8) as att
    from d join public.trip_events e on e.trip_id = d.id
    where e.status = 'active'
    group by e.trip_id
  ),
  s as (
    select d.*, coalesce(ev.n_hard, 0)::int as n_hard, coalesce(ev.n_speeding, 0)::int as n_speeding, coalesce(ev.n_pickup, 0)::int as n_pickup,
      private.rate_score(coalesce(ev.a_w, 0::float8) / greatest(d.speedups::float8, 60::float8, coalesce(ev.a_n, 0)::float8), 0.030::float8) as s_a,
      private.rate_score(coalesce(ev.b_w, 0::float8) / greatest(d.slowdowns::float8, 60::float8, coalesce(ev.b_n, 0)::float8), 0.030::float8) as s_b,
      private.rate_score(coalesce(ev.t_w, 0::float8) / greatest(d.turns::float8, 60::float8, coalesce(ev.t_n, 0)::float8), 0.040::float8) as s_t,
      case when d.watched_s > 0 then private.rate_score(coalesce(ev.att, 0::float8) / greatest(d.watched_s, 3600::float8, 0::float8), 0.024::float8) end as s_att,
      case when d.phone_s > 0 or coalesce(ev.p_n, 0::float8) > 0
           then private.rate_score(coalesce(ev.p_w, 0::float8) / 300::float8, 0.040::float8) end as s_p,
      private.rate_score(coalesce(ev.s_w, 0::float8) / greatest(d.limit_s::float8, 3600::float8, coalesce(ev.s_n, 0::float8)), 0.080::float8) as s_s
    from d left join ev on ev.trip_id = d.id
  )
  select s.user_id, s.id, s.started_at, s.tz, s.miles, s.duration_s, s.clean, s.n_hard, s.n_speeding, s.n_pickup,
    case when s.miles > 0 then private.round_half_up(least(100::float8, greatest(0::float8,
      private.weighted_score(s.s_a, s.s_b, s.s_t, s.s_att, s.s_p, s.s_s))), 0) end
  from s;
end $$;

-- ---------------------------------------------------------------------------
-- derived values rebuilt under the new math
-- ---------------------------------------------------------------------------
-- every driver with a rating or a scored drive in the window: the rating now, ranked, the window's
-- miles and the rating a week ago (private.refresh_rating, as every drive upload and the daily job
-- write them)
do $$
declare
  r record;
begin
  for r in
    select g.user_id from public.progress g
    where g.miles_90d > 0 or g.safety_rating is not null or g.rating_week_ago is not null
      or exists (select 1 from public.trips t where t.user_id = g.user_id and t.scored and not t.not_driving
                   and t.started_at > now() - interval '2160 hours')
    order by g.user_id
  loop
    perform private.refresh_rating(r.user_id);
  end loop;
end $$;

-- the Wrapped cohort: every month private.monthly_stats holds, written again whole
do $$
declare
  r record;
begin
  for r in select distinct s.month from private.monthly_stats s order by 1 loop
    perform private.refresh_monthly_stats(r.month);
  end loop;
end $$;
-- and the current UTC month (on days 1 to 10 the month before too), as the daily job writes it
select private.refresh_monthly_stats_daily(now());

-- the Wrapped archive: each line's archetype, drives and miles computed again (a month no longer
-- eligible keeps its line, which is never read again: list_my_wrapped never lists such a month, and
-- a line is read only while its drives and miles match and it is newer than the month's last trip
-- change, so any change that makes the month eligible again computes it afresh)
do $$
declare
  r record;
  v_s jsonb;
begin
  for r in select c.user_id, c.month from private.wrapped_archive c order by 1, 2 loop
    v_s := private.wrapped_stats(r.user_id, r.month);
    if v_s is not null then
      perform private.wrapped_archive_put(r.user_id, r.month, v_s);
    end if;
  end loop;
end $$;

-- grants, as they stand
revoke all on function private.rating_at(uuid, timestamptz) from public, anon, authenticated;
revoke all on function private.wrapped_trips(text, uuid) from public, anon, authenticated;

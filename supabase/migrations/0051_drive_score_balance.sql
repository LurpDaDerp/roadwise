-- 0051_drive_score_balance: fairer, stricter drive scores (packages/scoring, to the digit).
--
--   * A drive judges every category but Phone use against its rating reference rate divided by 3
--     (scoring DRIVE_STRICTNESS): braking 1 hard brake per 100 slowdowns, acceleration 1 hard start
--     per 100 speed-ups, turning 4 sharp turns per 300 turns, Speed 8 weighted seconds per 300 s with a
--     limit, Attention 0.008 per watched second. Phone use keeps its fixed reference (weight / 300 at
--     0.040).
--   * A drive's Speed floor is 1200 s with a limit (was 3600): speeding on a drive under an hour was
--     spread over a full hour of limit time.
--   * A drive's categories add up their shortfalls (private.drive_total) instead of averaging them
--     (private.weighted_score), so clean categories never hide a slip.
--
-- The Safety Rating is unchanged. Wrapped's average drive score and the monthly cohort are rebuilt;
-- nothing a driver recorded is rewritten. Detection is unchanged, so the scoring version stays 14.
--
-- Same signature for wrapped_trips: CREATE OR REPLACE keeps owners and grants (closed to anon and
-- authenticated). Deploy: this migration, then finalize-trip, then the app.

-- ---------------------------------------------------------------------------
-- combining a drive's categories
-- ---------------------------------------------------------------------------
-- scoring driveTotal: 100 / (1 + sum(w * (100 / s - 1)) / 10) over the scored categories, each term
-- added in radar order (acceleration 1, braking 2, turning 1, attention 3, phone use 3, speed 3); a
-- null, non-finite or non-positive score adds nothing. Unrounded. One term at a time, exactly as the
-- TypeScript's loop adds them.
create or replace function private.drive_total(p_acceleration double precision, p_braking double precision, p_turning double precision,
  p_attention double precision, p_phone double precision, p_speed double precision) returns double precision
language plpgsql immutable set search_path = public as $$
declare
  v_x float8 := 0;
begin
  -- a score is used when above 0 and finite ('NaN' sorts above 'Infinity', so both fail the bound)
  if p_acceleration > 0::float8 and p_acceleration < 'Infinity'::float8 then
    v_x := v_x + 1::float8 * (100::float8 / p_acceleration - 1::float8);
  end if;
  if p_braking > 0::float8 and p_braking < 'Infinity'::float8 then
    v_x := v_x + 2::float8 * (100::float8 / p_braking - 1::float8);
  end if;
  if p_turning > 0::float8 and p_turning < 'Infinity'::float8 then
    v_x := v_x + 1::float8 * (100::float8 / p_turning - 1::float8);
  end if;
  if p_attention > 0::float8 and p_attention < 'Infinity'::float8 then
    v_x := v_x + 3::float8 * (100::float8 / p_attention - 1::float8);
  end if;
  if p_phone > 0::float8 and p_phone < 'Infinity'::float8 then
    v_x := v_x + 3::float8 * (100::float8 / p_phone - 1::float8);
  end if;
  if p_speed > 0::float8 and p_speed < 'Infinity'::float8 then
    v_x := v_x + 3::float8 * (100::float8 / p_speed - 1::float8);
  end if;
  return 100::float8 / (1::float8 + v_x / 10::float8);
end $$;

-- ---------------------------------------------------------------------------
-- one row per Wrapped drive, with its drive score
-- ---------------------------------------------------------------------------
-- scoring driveScore: per category weight / max(opportunities, floor, count) against BASELINE rate / 3
-- (floors 60 slowdowns, speed-ups and turns, 1200 s with a limit, 3600 watched s); Phone use weight /
-- 300 at 0.040; combined by private.drive_total.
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
      private.rate_score(coalesce(ev.a_w, 0::float8) / greatest(d.speedups::float8, 60::float8, coalesce(ev.a_n, 0)::float8), 0.030::float8 / 3::float8) as s_a,
      private.rate_score(coalesce(ev.b_w, 0::float8) / greatest(d.slowdowns::float8, 60::float8, coalesce(ev.b_n, 0)::float8), 0.030::float8 / 3::float8) as s_b,
      private.rate_score(coalesce(ev.t_w, 0::float8) / greatest(d.turns::float8, 60::float8, coalesce(ev.t_n, 0)::float8), 0.040::float8 / 3::float8) as s_t,
      case when d.watched_s > 0 then private.rate_score(coalesce(ev.att, 0::float8) / greatest(d.watched_s, 3600::float8, 0::float8), 0.024::float8 / 3::float8) end as s_att,
      case when d.phone_s > 0 or coalesce(ev.p_n, 0::float8) > 0
           then private.rate_score(coalesce(ev.p_w, 0::float8) / 300::float8, 0.040::float8) end as s_p,
      private.rate_score(coalesce(ev.s_w, 0::float8) / greatest(d.limit_s::float8, 1200::float8, coalesce(ev.s_n, 0::float8)), 0.080::float8 / 3::float8) as s_s
    from d left join ev on ev.trip_id = d.id
  )
  select s.user_id, s.id, s.started_at, s.tz, s.miles, s.duration_s, s.clean, s.n_hard, s.n_speeding, s.n_pickup,
    case when s.miles > 0 then private.round_half_up(least(100::float8, greatest(0::float8,
      private.drive_total(s.s_a, s.s_b, s.s_t, s.s_att, s.s_p, s.s_s))), 0) end
  from s;
end $$;

-- ---------------------------------------------------------------------------
-- derived values rebuilt under the new drive score
-- ---------------------------------------------------------------------------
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
revoke all on function private.drive_total(double precision, double precision, double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function private.wrapped_trips(text, uuid) from public, anon, authenticated;

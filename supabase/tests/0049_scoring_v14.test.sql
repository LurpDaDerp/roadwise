-- 0049_scoring_v14: Easing Off (better_speed) needs every drive in both windows detected at today's
-- speeding line (scoring version 14 or later); the other improvement badges still need version 12
-- or later. check_achievements still runs as its caller and is closed to the API roles.
create extension if not exists pgtap with schema extensions;

begin;
select plan(9);

-- ava (1) sped and braked hard 40 days ago and drives smoothly now, every drive at version 14;
-- bo (2) drove as ava did, but his drive 40 days ago was detected at version 13; cy (3) the same at
-- version 12; dee (4) the same at version 11; eve (5) drove as ava did, plus a drive 5 days ago at
-- version 13 (in the window now only)
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000001', 'a@example.com'),
  ('00000000-0000-0000-0000-000000000002', 'b@example.com'),
  ('00000000-0000-0000-0000-000000000003', 'c@example.com'),
  ('00000000-0000-0000-0000-000000000004', 'd@example.com'),
  ('00000000-0000-0000-0000-000000000005', 'e@example.com');

-- a scored drive with p_brakes minor hard brakes (no measured peak: each weighs 1) in p_slowdowns
-- slowdowns, p_limit_s seconds under a limit and, when p_speeding_s is above 0, one severe speeding
-- episode that long on a 65 at 30 mph over on average; 10 speed-ups and 5 turns, so Acceleration
-- and Turning barely move
create function pg_temp.trip(p_user uuid, p_started timestamptz, p_slowdowns int, p_brakes int, p_limit_s int, p_speeding_s int, p_version int)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.trips (user_id, client_trip_id, started_at, ended_at, local_day, league_week, tz, miles, night_miles, duration_s, scored,
      n_events, n_hard_brake, clean, slowdowns, speedups, turns, limit_s, moving_s, scoring_version)
    values (p_user, gen_random_uuid(), p_started, p_started + interval '60 minutes', (p_started at time zone 'America/New_York')::date,
      private.league_week(p_started), 'America/New_York', 20, 0, 3600, true, p_brakes + (p_speeding_s > 0)::int, p_brakes,
      p_brakes = 0 and p_speeding_s = 0, p_slowdowns, 10, 5, p_limit_s, 3600, p_version)
    returning id into v_id;
  insert into public.trip_events (trip_id, client_event_id, user_id, type, tier, started_at, duration_s)
    select v_id, gen_random_uuid(), p_user, 'hard_brake', 'minor', p_started + make_interval(secs => g * 60), 1
    from generate_series(1, p_brakes) g;
  insert into public.trip_events (trip_id, client_event_id, user_id, type, tier, started_at, duration_s, measured)
    select v_id, gen_random_uuid(), p_user, 'speeding', 'severe', p_started + interval '30 minutes', p_speeding_s,
      jsonb_build_object('overMphS', 30 * p_speeding_s, 'limitMph', 65)
    where p_speeding_s > 0;
  return v_id;
end $$;
-- the drives of every driver: 40 days ago, 300 s speeding and 10 hard brakes in 20 slowdowns; yesterday,
-- clean, 100 slowdowns and an hour under a limit
create function pg_temp.drives(p int, p_old_version int) returns void language sql as $$
  select pg_temp.trip(('00000000-0000-0000-0000-00000000000' || p)::uuid, now() - interval '40 days', 20, 10, 600, 300, p_old_version);
  select pg_temp.trip(('00000000-0000-0000-0000-00000000000' || p)::uuid, now() - interval '1 day', 100, 0, 3600, 0, 14);
$$;
-- a category's whole-number score at an instant
create function pg_temp.score(p_user int, p_at timestamptz, p_key text) returns double precision language sql as $$
  select private.round_half_up((private.rating_at(('00000000-0000-0000-0000-00000000000' || p_user)::uuid, p_at) -> 'scores' ->> p_key)::float8, 0)
$$;

select pg_temp.drives(1, 14);
select pg_temp.drives(2, 13);
select pg_temp.drives(3, 12);
select pg_temp.drives(4, 11);
select pg_temp.drives(5, 14);
select pg_temp.trip('00000000-0000-0000-0000-000000000005', now() - interval '5 days', 20, 0, 600, 0, 13);

-- ---------------------------------------------------------------------------
-- posture
-- ---------------------------------------------------------------------------
select is((select array[p.prosecdef, has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute')]
    from pg_proc p where p.oid = 'private.check_achievements(uuid, text)'::regprocedure),
  array[false, false, false], 'check_achievements still runs as its caller and is closed to the API roles');

-- ---------------------------------------------------------------------------
-- improvement badges
-- ---------------------------------------------------------------------------
select ok(pg_temp.score(1, now(), 'speed') - pg_temp.score(1, now() - interval '30 days', 'speed') >= 10
    and pg_temp.score(1, now(), 'braking') - pg_temp.score(1, now() - interval '30 days', 'braking') >= 10
    and pg_temp.score(1, now(), 'acceleration') - pg_temp.score(1, now() - interval '30 days', 'acceleration') < 10
    and pg_temp.score(1, now(), 'turning') - pg_temp.score(1, now() - interval '30 days', 'turning') < 10,
  'the fixture: ava''s Speed and Braking rose 10 or more, her other scores less');
select ok(pg_temp.score(2, now(), 'speed') - pg_temp.score(2, now() - interval '30 days', 'speed') >= 10
    and pg_temp.score(5, now(), 'speed') - pg_temp.score(5, now() - interval '30 days', 'speed') >= 10,
  'the fixture: bo''s and eve''s Speed rose 10 or more too');
select is(private.check_achievements('00000000-0000-0000-0000-000000000001', private.league_week(now())),
  '["first_drive", "better_speed", "better_braking"]'::jsonb,
  'every drive at version 14: Speed and Braking up 10 points unlock Easing Off and Softer Stops');
select is(private.check_achievements('00000000-0000-0000-0000-000000000001', private.league_week(now())), '[]'::jsonb, 'nothing new on a re-check');
select is(private.check_achievements('00000000-0000-0000-0000-000000000002', private.league_week(now())), '["first_drive", "better_braking"]'::jsonb,
  'a drive 30 days ago detected at version 13 holds back Easing Off, but not Softer Stops');
select is(private.check_achievements('00000000-0000-0000-0000-000000000003', private.league_week(now())), '["first_drive", "better_braking"]'::jsonb,
  'nor does a drive at version 12');
select is(private.check_achievements('00000000-0000-0000-0000-000000000004', private.league_week(now())), '["first_drive"]'::jsonb,
  'a drive at version 11 holds back every improvement badge');
select is(private.check_achievements('00000000-0000-0000-0000-000000000005', private.league_week(now())), '["first_drive", "better_braking"]'::jsonb,
  'a drive at version 13 in the window now only also holds back Easing Off');

select * from finish();
rollback;

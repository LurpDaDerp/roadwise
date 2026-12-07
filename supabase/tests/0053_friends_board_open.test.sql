-- 0053_friends_board_open: the friends board lists the driver and every friend (a blocked one left
-- out), each with their 90-day miles, total miles ("Wasn't driving" drives left out) and whole-number
-- category scores, whatever share_rating or share_categories hold; refresh_rating writes the scores;
-- update_profile leaves the two on.
create extension if not exists pgtap with schema extensions;

begin;
select plan(8);

-- ava (1) views; fay (2) is her friend and once turned everything off; bea (3) is a friend ava blocked
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000001', 'a@example.com'),
  ('00000000-0000-0000-0000-000000000002', 'f@example.com'),
  ('00000000-0000-0000-0000-000000000003', 'b@example.com');
update public.profiles set username = 'ava', onboarded_at = now() where id = '00000000-0000-0000-0000-000000000001';
update public.profiles set username = 'fay', onboarded_at = now(), share_rating = false, share_categories = false where id = '00000000-0000-0000-0000-000000000002';
update public.profiles set username = 'bea', onboarded_at = now() where id = '00000000-0000-0000-0000-000000000003';
insert into public.friendships (user_a, user_b) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003');
insert into public.blocks (blocker_id, blocked_id) values ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003');
-- everyone has a 12-mile scored drive 2 days ago; fay also has a 200-day-old 30-mile drive and a
-- 5-mile drive marked "Wasn't driving"
insert into public.trips (user_id, client_trip_id, started_at, ended_at, local_day, league_week, tz, miles, night_miles, duration_s, scored, polyline, clean,
    n_events, n_hard_brake, slowdowns, speedups, turns, limit_s, moving_s, not_driving, not_driving_at)
  select d.u, gen_random_uuid(), now() - d.ago, now() - d.ago + interval '30 minutes', (now() - d.ago)::date, private.league_week(now() - d.ago),
    'America/New_York', d.miles, 0, 1800, true, 'poly', false, 1, 1, 18, 17, 11, 1200, 1650, d.nd, case when d.nd then now() end
  from (values
    ('00000000-0000-0000-0000-000000000001'::uuid, interval '2 days', 12, false),
    ('00000000-0000-0000-0000-000000000002'::uuid, interval '2 days', 12, false),
    ('00000000-0000-0000-0000-000000000002'::uuid, interval '200 days', 30, false),
    ('00000000-0000-0000-0000-000000000002'::uuid, interval '3 days', 5, true),
    ('00000000-0000-0000-0000-000000000003'::uuid, interval '2 days', 12, false)) d(u, ago, miles, nd);
insert into public.trip_events (trip_id, client_event_id, user_id, type, tier, started_at, duration_s)
  select t.id, gen_random_uuid(), t.user_id, 'hard_brake', 'minor', t.started_at + interval '5 minutes', 2 from public.trips t where not t.not_driving;
select private.refresh_rating(id) from auth.users;

create function pg_temp.as_user(p int) returns void language sql as $$
  select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000' || p || '","role":"authenticated"}', true)
$$;
grant execute on function pg_temp.as_user(int) to authenticated;

select is((select array[share_rating, share_categories] from public.profiles where id = '00000000-0000-0000-0000-000000000002'), array[false, false],
  'fay''s stored settings say off (as an older server let her)');
select is((select array(select jsonb_object_keys(scores_90d) order by 1) from public.progress where user_id = '00000000-0000-0000-0000-000000000002'),
  array['acceleration', 'attention', 'braking', 'phone', 'speed', 'turning'], 'refresh_rating stores the six category scores');
select is((select jsonb_typeof(scores_90d -> 'braking') from public.progress where user_id = '00000000-0000-0000-0000-000000000002'), 'number', 'as numbers where scored');

set local role authenticated;
select pg_temp.as_user(1);
create temporary table b as select public.get_friends_board() as b;
select is((select array_agg(x ->> 'username' order by x ->> 'username') from b, jsonb_array_elements(b.b) x), array['ava', 'fay'],
  'the board lists the driver and every friend, a blocked one left out');
select is((select array[x -> 'miles_90d', x -> 'miles_total'] from b, jsonb_array_elements(b.b) x where x ->> 'username' = 'fay'), array['12.00'::jsonb, '42.00'::jsonb],
  'a friend''s 90-day miles and total miles show, "Wasn''t driving" left out');
select is((select array(select jsonb_object_keys(x -> 'scores') order by 1) || jsonb_typeof(x -> 'scores' -> 'braking') from b, jsonb_array_elements(b.b) x
  where x ->> 'username' = 'fay'), array['acceleration', 'attention', 'braking', 'phone', 'speed', 'turning', 'number'], 'and her category scores');
select is((select x ->> 'value' is not null from b, jsonb_array_elements(b.b) x where x ->> 'username' = 'fay'), true, 'and her rating');

select pg_temp.as_user(2);
select public.update_profile(p_share_rating := false, p_share_categories := false);
reset role;
select is((select array[share_rating, share_categories] from public.profiles where id = '00000000-0000-0000-0000-000000000002'), array[true, true],
  'update_profile turns the rating and the scores back on, whatever it is sent');

select * from finish();
rollback;

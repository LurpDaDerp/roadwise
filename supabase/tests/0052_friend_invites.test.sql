-- 0052_friend_invites: a driver's invite code is made once and kept; peeking at an invite shows the
-- inviter and changes nothing; accepting it makes the two friends at once and clears any request
-- either way; the caller's own code changes nothing; an
-- unknown code, a blocked inviter or one who never finished setting up is "invite not found"; the
-- 200-friend cap holds on both sides; the table is closed to the API roles; account deletion takes
-- the code with it.
create extension if not exists pgtap with schema extensions;

begin;
select plan(32);

-- ann (01), bob (02), cal (03), dee (06) and eve (05) are set up; 04 claimed 'zed' and stopped
-- before the terms
insert into auth.users (id, email)
  select ('00000000-0000-0000-0000-00000000000' || g)::uuid, 'u' || g || '@example.com' from generate_series(1, 6) g;
update public.profiles p set username = v.name, onboarded_at = now()
  from (values ('00000000-0000-0000-0000-000000000001'::uuid, 'ann'), ('00000000-0000-0000-0000-000000000002'::uuid, 'bob'),
               ('00000000-0000-0000-0000-000000000003'::uuid, 'cal'), ('00000000-0000-0000-0000-000000000005'::uuid, 'eve'),
               ('00000000-0000-0000-0000-000000000006'::uuid, 'dee')) v(id, name)
  where p.id = v.id;
update public.profiles set username = 'zed' where id = '00000000-0000-0000-0000-000000000004';

create function pg_temp.as_user(p int) returns void language sql as $$
  select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000' || p || '","role":"authenticated"}', true)
$$;
grant execute on function pg_temp.as_user(int) to authenticated;
create function pg_temp.taken(p int, p_key text) returns int language sql stable as $$
  select coalesce((select r.count from public.rate_limits r
    where r.user_id = ('00000000-0000-0000-0000-00000000000' || p)::uuid and r.key = p_key), 0)
$$;
create function pg_temp.code_of(p int) returns text language sql stable as $$
  select i.code from public.friend_invites i where i.user_id = ('00000000-0000-0000-0000-00000000000' || p)::uuid
$$;

-- ---------------------------------------------------------------------------
-- closed to the API roles
-- ---------------------------------------------------------------------------
select is(array[has_table_privilege('anon', 'public.friend_invites', 'select'), has_table_privilege('authenticated', 'public.friend_invites', 'select'),
    has_table_privilege('authenticated', 'public.friend_invites', 'insert')], array[false, false, false], 'the API roles cannot touch the codes');
select is(array[has_function_privilege('anon', 'public.my_friend_invite()', 'execute'), has_function_privilege('anon', 'public.accept_friend_invite(text)', 'execute'),
    has_function_privilege('authenticated', 'public.my_friend_invite()', 'execute'), has_function_privilege('authenticated', 'public.accept_friend_invite(text)', 'execute'),
    has_function_privilege('authenticated', 'private.new_friend_invite_code()', 'execute'),
    has_function_privilege('anon', 'public.peek_friend_invite(text)', 'execute'), has_function_privilege('authenticated', 'public.peek_friend_invite(text)', 'execute')],
  array[false, false, true, true, false, false, true], 'only a signed-in driver calls the three RPCs');
select is((select relrowsecurity from pg_class where oid = 'public.friend_invites'::regclass), true, 'RLS is on');

-- ---------------------------------------------------------------------------
-- my_friend_invite
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user(4);
select throws_ok($$ select public.my_friend_invite() $$, '42501', 'finish setting up your account first',
  'an account that never finished setting up has no invite');
select pg_temp.as_user(1);
create temporary table ann_code as select public.my_friend_invite() as c;
select matches((select c from ann_code), '^[A-Za-z0-9]{10}$', 'the code is 10 letters and digits');
select is(public.my_friend_invite(), (select c from ann_code), 'asking again gives the same code');
select pg_temp.as_user(2);
select isnt(public.my_friend_invite(), (select c from ann_code), 'every driver has their own');
reset role;
select is((select count(*)::int from public.friend_invites), 2, 'one row per driver who asked');
select is(pg_temp.taken(1, 'my_friend_invite'), 2, 'each ask counts against the 60 a minute');

-- ---------------------------------------------------------------------------
-- peek_friend_invite: who the link is from, and nothing more happens
-- ---------------------------------------------------------------------------
-- cal has a pending request to ann; ann has one to dee
insert into public.friend_requests (from_id, to_id) values ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000006');
set local role authenticated;
select pg_temp.as_user(3);
create temporary table peeked as select public.peek_friend_invite((select c from ann_code)) as p;
select is((select array[p ->> 'user_id', p ->> 'username', p ->> 'self', p ->> 'friend', p ->> 'ranked', coalesce(p ->> 'safety_rating', 'none')] from peeked),
  array['00000000-0000-0000-0000-000000000001', 'ann', 'false', 'false', 'false', 'none'], 'cal sees ann''s card as a stranger does, not yet a friend');
reset role;
select is(array[private.are_friends('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003'),
    exists (select 1 from public.friend_requests r where r.from_id = '00000000-0000-0000-0000-000000000003')],
  array[false, true], 'peeking changes nothing: not friends, the request still stands');
set local role authenticated;
select pg_temp.as_user(1);
select is(public.peek_friend_invite((select c from ann_code)) ->> 'self', 'true', 'ann''s own link peeks as self');
select pg_temp.as_user(4);
select throws_ok($$ select public.peek_friend_invite('AAAAAAAAAA') $$, '42501', 'finish setting up your account first', 'an account not set up cannot peek');
select pg_temp.as_user(5);
select is(public.peek_friend_invite('AAAAAAAAAA') ->> 'message', 'invite not found', 'an unknown code is not found');
select throws_ok($$ select public.peek_friend_invite('bad') $$, '22023', 'code must be an invite code', 'a malformed code is refused');
reset role;
select is(pg_temp.taken(5, 'peek_friend_invite'), 1, 'each answered peek counts against the 30 a minute');

-- ---------------------------------------------------------------------------
-- accept_friend_invite
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user(3);
select is(public.accept_friend_invite((select c from ann_code)), '{"status": "friends", "username": "ann"}'::jsonb,
  'opening ann''s invite answers friends, with her username');
reset role;
select is(private.are_friends('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003'), true, 'cal and ann are friends at once');
select is((select count(*)::int from public.friend_requests r where '00000000-0000-0000-0000-000000000003' in (r.from_id, r.to_id)), 0,
  'and cal''s pending request to ann is gone');
set local role authenticated;
select pg_temp.as_user(3);
select is(public.accept_friend_invite((select c from ann_code)), '{"status": "friends", "username": "ann"}'::jsonb,
  'opening it again changes nothing and answers the same');
select pg_temp.as_user(1);
select is(public.accept_friend_invite((select c from ann_code)), '{"status": "self", "username": "ann"}'::jsonb, 'ann''s own link is "self"');
reset role;
select is(private.friend_count('00000000-0000-0000-0000-000000000001'), 1, 'and adds nobody');

-- dee opens ann's invite while ann's request to dee is pending
set local role authenticated;
select pg_temp.as_user(6);
select is(public.accept_friend_invite((select c from ann_code)) ->> 'status', 'friends', 'an invite settles a request the other way too');
reset role;
select is((select count(*)::int from public.friend_requests), 0, 'no request is left between them');

-- refusals
set local role authenticated;
select pg_temp.as_user(5);
select is(public.accept_friend_invite('AAAAAAAAAA'), '{"code": "P0002", "details": null, "hint": null, "message": "invite not found"}'::jsonb,
  'an unknown code is not found');
select is(current_setting('response.status', true), '404', 'with an HTTP 404');
select throws_ok($$ select public.accept_friend_invite('not a code') $$, '22023', 'code must be an invite code', 'a malformed code is refused before the take');
select pg_temp.as_user(2);
select public.block_user('00000000-0000-0000-0000-000000000005');
reset role;
create temporary table bob_code as select pg_temp.code_of(2) as c;
grant select on bob_code to authenticated;
set local role authenticated;
select pg_temp.as_user(5);
select is(public.accept_friend_invite((select c from bob_code)) ->> 'message', 'invite not found', 'an inviter blocked either way is not found');
select is(public.peek_friend_invite((select c from bob_code)) ->> 'message', 'invite not found', 'and cannot be peeked at');
reset role;
-- ann reaches the cap with 198 more friends
insert into auth.users (id, email) select gen_random_uuid(), 'x' || g || '@example.com' from generate_series(1, 198) g;
insert into public.friendships (user_a, user_b)
  select least('00000000-0000-0000-0000-000000000001'::uuid, u.id), greatest('00000000-0000-0000-0000-000000000001'::uuid, u.id)
  from auth.users u where u.email like 'x%@example.com';
set local role authenticated;
select pg_temp.as_user(5);
select is(public.accept_friend_invite((select c from ann_code)) ->> 'message', 'that user has reached the friend limit', 'an inviter at the cap is refused');
reset role;
select is(pg_temp.taken(5, 'accept_friend_invite'), 3, 'each answered try counts against the 20 an hour, refusals included');

-- ---------------------------------------------------------------------------
-- account deletion takes the code
-- ---------------------------------------------------------------------------
delete from auth.users where id = '00000000-0000-0000-0000-000000000002';
select is((select count(*)::int from public.friend_invites where user_id = '00000000-0000-0000-0000-000000000002'), 0, 'a deleted account''s code goes with it');

select * from finish();
rollback;

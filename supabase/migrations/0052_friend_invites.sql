-- 0052_friend_invites: a driver's own friend invite link adds friends at once, once the person who
-- opened it confirms.
--
--   * public.friend_invites: one random invite code per driver (10 base62 characters from the
--     CSPRNG), made the first time it is asked for and kept. RLS on, nothing granted to the API
--     roles: only the definer RPCs below read or write it. Deleting the account deletes the
--     code (on delete cascade).
--   * my_friend_invite() -> the caller's code (made on the first call); the caller must be
--     onboarded; 60/min.
--   * peek_friend_invite(p_code) -> the inviter's public card (as private.public_card shows it to
--     the caller) plus `self` and `friend` flags. It only reads: opening an invite link changes
--     nothing, and the app asks before it adds anyone. Refused as for accept below ('invite not
--     found'); the caller must be onboarded; 30/min, refusals included.
--   * accept_friend_invite(p_code), sent only when the driver confirms: -> { status: 'friends',
--     username } once the two are friends (at once, no request for the inviter to answer), or
--     { status: 'self', username } for the caller's own code. Any pending request either way
--     between the two is deleted; a friend_request push row still due for one is skipped by
--     claim_push_batch (0041: its request no longer stands). Refused, after the take: an unknown code, an inviter blocked either way or not onboarded (all three
--     'invite not found', P0002/404), the caller or the inviter at the 200-friend cap (42501/403).
--     The caller must be onboarded; 20/h, refusals included.
--
-- Adding by username (send_friend_request) is unchanged: it still needs the other driver to accept.

create table public.friend_invites (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code text not null unique check (code ~ '^[A-Za-z0-9]{10}$'),
  created_at timestamptz not null default now()
);

alter table public.friend_invites enable row level security;
revoke all on public.friend_invites from public, anon, authenticated;
-- the server side (the secret key's service_role) is granted explicitly, as for wrapped_shares
grant select, insert, update, delete on public.friend_invites to service_role;

-- 10 base62 characters from the CSPRNG (bytes 248 and up are dropped, so every character is as likely)
create or replace function private.new_friend_invite_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  c constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  v_out text := '';
  v_bytes bytea;
  v_b int;
  i int;
begin
  while char_length(v_out) < 10 loop
    v_bytes := extensions.gen_random_bytes(16);
    for i in 0..15 loop
      v_b := get_byte(v_bytes, i);
      if v_b < 248 and char_length(v_out) < 10 then
        v_out := v_out || substr(c, 1 + v_b % 62, 1);
      end if;
    end loop;
  end loop;
  return v_out;
end $$;

-- my_friend_invite() -> the caller's invite code, made on the first call and kept
create or replace function public.my_friend_invite() returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
  v_try int := 0;
begin
  if v_uid is null then
    raise exception 'my_friend_invite requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  perform private.require_onboarded(v_uid);
  perform private.require_rate_limit(v_uid, 'my_friend_invite', interval '1 minute', 60);
  select i.code into v_code from public.friend_invites i where i.user_id = v_uid;
  while v_code is null loop
    v_try := v_try + 1;
    begin
      insert into public.friend_invites (user_id, code) values (v_uid, private.new_friend_invite_code())
        on conflict (user_id) do nothing;
    exception when unique_violation then
      -- the code was taken (62^10 makes this all but impossible): draw again
      if v_try >= 5 then
        raise;
      end if;
    end;
    select i.code into v_code from public.friend_invites i where i.user_id = v_uid;
  end loop;
  return v_code;
end $$;

-- peek_friend_invite(p_code) -> the inviter's public card as the caller sees it, plus `self` (the
-- caller's own code) and `friend` (already friends). Reads only: opening a link changes nothing.
create or replace function public.peek_friend_invite(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_other uuid;
begin
  if v_uid is null then
    raise exception 'peek_friend_invite requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  perform private.require_onboarded(v_uid);
  if p_code is null or p_code !~ '^[A-Za-z0-9]{10}$' then
    raise exception 'code must be an invite code' using errcode = 'invalid_parameter_value';
  end if;
  perform private.require_rate_limit(v_uid, 'peek_friend_invite', interval '1 minute', 30);
  select i.user_id into v_other
    from public.friend_invites i join public.profiles p on p.id = i.user_id
    where i.code = p_code and p.onboarded_at is not null;
  if v_other is null or private.blocked_either(v_uid, v_other) then
    return private.refusal('P0002', 'invite not found', 404);
  end if;
  return private.public_card(v_other, v_uid)
    || jsonb_build_object('self', v_other = v_uid, 'friend', private.are_friends(v_uid, v_other));
end $$;

-- accept_friend_invite(p_code) -> { status, username }: the inviter and the caller are friends at once
create or replace function public.accept_friend_invite(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_other uuid;
  v_name text;
begin
  if v_uid is null then
    raise exception 'accept_friend_invite requires an authenticated user' using errcode = 'insufficient_privilege';
  end if;
  perform private.require_onboarded(v_uid);
  if p_code is null or p_code !~ '^[A-Za-z0-9]{10}$' then
    raise exception 'code must be an invite code' using errcode = 'invalid_parameter_value';
  end if;
  perform private.require_rate_limit(v_uid, 'accept_friend_invite', interval '1 hour', 20);
  select i.user_id, p.username::text into v_other, v_name
    from public.friend_invites i join public.profiles p on p.id = i.user_id
    where i.code = p_code and p.onboarded_at is not null;
  if v_other is null or private.blocked_either(v_uid, v_other) then
    return private.refusal('P0002', 'invite not found', 404);
  end if;
  if v_other = v_uid then
    return jsonb_build_object('status', 'self', 'username', v_name);
  end if;
  if not private.are_friends(v_uid, v_other) then
    if private.friend_count(v_uid) >= 200 then
      return private.refusal('42501', 'you have reached the friend limit', 403);
    end if;
    if private.friend_count(v_other) >= 200 then
      return private.refusal('42501', 'that user has reached the friend limit', 403);
    end if;
    insert into public.friendships (user_a, user_b) values (least(v_uid, v_other), greatest(v_uid, v_other)) on conflict do nothing;
  end if;
  delete from public.friend_requests where (from_id = v_uid and to_id = v_other) or (from_id = v_other and to_id = v_uid);
  return jsonb_build_object('status', 'friends', 'username', v_name);
end $$;

revoke all on function private.new_friend_invite_code() from public, anon, authenticated;
revoke all on function public.my_friend_invite() from public, anon, authenticated;
revoke all on function public.peek_friend_invite(text) from public, anon, authenticated;
revoke all on function public.accept_friend_invite(text) from public, anon, authenticated;
grant execute on function public.my_friend_invite() to authenticated;
grant execute on function public.peek_friend_invite(text) to authenticated;
grant execute on function public.accept_friend_invite(text) to authenticated;
notify pgrst, 'reload schema';

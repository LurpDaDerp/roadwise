-- 0049_scoring_v14: scoring version 14 moves the speeding line on roads faster than 45 mph.
--
--   * The line is the limit plus T(L) = (4L - 20)/25 + max(0, L - 45)^2/400, never under 1 mph
--     (packages/scoring speedTolerance): 1.16 L - 0.8 up to 45 mph as before, curving up above it
--     (63.25 mph on a 55, 75.6 on a 65). The phone detects speeding against it, so a drive at
--     version 14 records different speeding events and over-the-line mph-seconds than the same
--     driving at version 13; private.rating_at re-weighs stored events but cannot re-detect them.
--   * private.check_achievements: Easing Off (better_speed) needs every drive in both windows
--     detected at version 14 or later, so a higher line never fakes a Speed improvement. The other
--     improvement badges still need version 12 or later: the speeding line decides only Speed's
--     events. 0040's body otherwise unchanged.
--   * Nothing a driver recorded is rewritten, and no derived value is rebuilt: the weights and the
--     math that read stored events are 0048's.
--
-- Same signature: CREATE OR REPLACE keeps its ACL (closed to anon and authenticated).
-- Deploy: this migration, and finalize-trip redeployed (its shared scoring stamps version 14).
create or replace function private.check_achievements(p_user uuid, p_week text)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_new jsonb := '[]'::jsonb;
  v_id text;
  v_now jsonb;
  v_then jsonb;
  v_key text;
  v_hit boolean;
  -- the scoring version that last moved a detection line, and the one that last moved the speeding line
  c_lines_version constant int := 12;
  c_speed_line_version constant int := 14;
  v_possible boolean;   -- null until the first locked better_* badge
  v_speed_lines boolean;   -- every drive in both windows at today's speeding line
  v_watched boolean;
  v_clean_miles numeric;   -- null until the first locked clean_* badge
begin
  for v_id in
    select a from unnest(array['first_drive', 'clean_100', 'clean_500', 'clean_1000', 'perfect_week', 'rain_or_shine', 'better_speed',
        'better_braking', 'better_acceleration', 'better_turning', 'better_phone', 'better_attention']) with ordinality as x(a, n)
    where not exists (select 1 from public.user_achievements u where u.user_id = p_user and u.achievement_id = a)
    order by n
  loop
    if v_id like 'better\_%' then
      v_key := case v_id
        when 'better_speed' then 'speed'
        when 'better_braking' then 'braking'
        when 'better_acceleration' then 'acceleration'
        when 'better_turning' then 'turning'
        when 'better_phone' then 'phone'
        when 'better_attention' then 'attention' end;
      -- the cheap pre-check, once: the drives of both windows (rating_at's: 2160 hours back from
      -- now and from 30 days ago), every one at today's lines, and the window 30 days ago ranked;
      -- Speed also needs every one at today's speeding line
      if v_possible is null then
        select coalesce(bool_and(t.scoring_version >= c_lines_version), true)
            and coalesce(sum(greatest(t.miles, 0)) filter (where t.started_at <= now() - interval '30 days'), 0) >= 10,
          coalesce(bool_or(t.miles > 0 and t.dashcam_moving_s > 0 and t.dashcam_covered_s > 0)
            filter (where t.started_at <= now() - interval '30 days'), false),
          coalesce(bool_and(t.scoring_version >= c_speed_line_version), true)
          into v_possible, v_watched, v_speed_lines
        from public.trips t
        where t.user_id = p_user and t.scored and not t.not_driving
          and t.started_at > now() - interval '30 days' - interval '2160 hours' and t.started_at <= now();
      end if;
      if not v_possible or (v_key = 'attention' and not v_watched) or (v_key = 'speed' and not v_speed_lines) then
        v_hit := false;
      else
        -- the two windows, read once, only when an improvement badge is possible
        if v_now is null then
          v_now := private.rating_at(p_user, now());
          v_then := private.rating_at(p_user, now() - interval '30 days');
        end if;
        v_hit := coalesce((v_now ->> 'ranked')::boolean, false) and coalesce((v_then ->> 'ranked')::boolean, false)
          and jsonb_typeof(v_now -> 'scores' -> v_key) = 'number' and jsonb_typeof(v_then -> 'scores' -> v_key) = 'number'
          and private.round_half_up((v_now -> 'scores' ->> v_key)::float8, 0)
            - private.round_half_up((v_then -> 'scores' ->> v_key)::float8, 0) >= 10;
      end if;
    else
      -- the clean miles, summed once for Clean 100, 500 and 1,000
      if v_id like 'clean\_%' and v_clean_miles is null then
        v_clean_miles := coalesce((select sum(t.miles) from public.trips t where t.user_id = p_user and t.scored and t.clean and not t.not_driving), 0);
      end if;
      v_hit := case v_id
        when 'first_drive' then exists (select 1 from public.trips t where t.user_id = p_user and t.scored and not t.not_driving)
        when 'clean_100' then v_clean_miles >= 100
        when 'clean_500' then v_clean_miles >= 500
        when 'clean_1000' then v_clean_miles >= 1000
        when 'perfect_week' then coalesce((select count(*) >= 3 and bool_and(t.clean) from public.trips t
                                  where t.user_id = p_user and t.league_week = p_week and t.scored and not t.not_driving), false)
        when 'rain_or_shine' then exists (select 1 from public.trips t where t.user_id = p_user and t.scored and t.clean and not t.not_driving
                                  and t.weather in ('rain', 'snow', 'ice'))
        else false end;
    end if;
    if v_hit then
      insert into public.user_achievements (user_id, achievement_id) values (p_user, v_id) on conflict do nothing;
      v_new := v_new || to_jsonb(v_id);
    end if;
  end loop;
  return v_new;
end $function$;

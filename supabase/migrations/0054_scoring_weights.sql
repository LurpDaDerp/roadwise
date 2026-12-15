-- 0054_scoring_weights: new category weights (packages/scoring AXIS_WEIGHT, to the digit).
--
--   * Category weights: Phone use, Speed and Attention 3 (as before), Braking 2.5 (was 2),
--     Acceleration and Turning 2 (were 1). private.weighted_score (the Safety Rating) and
--     private.drive_total (the drive score) use them.
--   * A drive's shortfalls are shared over the five everyday categories' weights,
--     3 + 3 + 2.5 + 2 + 2 = 12.5 (scoring DRIVE_WEIGHT_TOTAL, was 10), so a drive scored on exactly
--     those five still totals what weighted_score gives it.
--
-- Nothing a driver recorded is rewritten. The derived values are rebuilt as 0050 rebuilt them: every
-- stored rating (with rating_week_ago), every private.monthly_stats month and the Wrapped archive.
-- Detection is unchanged, so the scoring version stays 14.
--
-- Same signatures: CREATE OR REPLACE keeps owners and grants (closed to anon and authenticated).
-- Deploy: this migration (off-peak; it rebuilds every rating), then finalize-trip, then the app.

-- ---------------------------------------------------------------------------
-- combining the categories
-- ---------------------------------------------------------------------------
-- scoring weightedScore: the weighted harmonic mean sum(w) / sum(w / s) of the scored categories,
-- each sum added in radar order (acceleration 2, braking 2.5, turning 2, attention 3, phone use 3,
-- speed 3); a null, non-finite or non-positive score is left out of both sums; null when none is
-- scored. Unrounded. One term at a time, exactly as the TypeScript's loop adds them.
create or replace function private.weighted_score(p_acceleration double precision, p_braking double precision, p_turning double precision,
  p_attention double precision, p_phone double precision, p_speed double precision) returns double precision
language plpgsql immutable set search_path = public as $$
declare
  v_w float8 := 0;
  v_inv float8 := 0;
begin
  -- a score is used when above 0 and finite ('NaN' sorts above 'Infinity', so both fail the bound)
  if p_acceleration > 0::float8 and p_acceleration < 'Infinity'::float8 then
    v_w := v_w + 2::float8; v_inv := v_inv + 2::float8 / p_acceleration;
  end if;
  if p_braking > 0::float8 and p_braking < 'Infinity'::float8 then
    v_w := v_w + 2.5::float8; v_inv := v_inv + 2.5::float8 / p_braking;
  end if;
  if p_turning > 0::float8 and p_turning < 'Infinity'::float8 then
    v_w := v_w + 2::float8; v_inv := v_inv + 2::float8 / p_turning;
  end if;
  if p_attention > 0::float8 and p_attention < 'Infinity'::float8 then
    v_w := v_w + 3::float8; v_inv := v_inv + 3::float8 / p_attention;
  end if;
  if p_phone > 0::float8 and p_phone < 'Infinity'::float8 then
    v_w := v_w + 3::float8; v_inv := v_inv + 3::float8 / p_phone;
  end if;
  if p_speed > 0::float8 and p_speed < 'Infinity'::float8 then
    v_w := v_w + 3::float8; v_inv := v_inv + 3::float8 / p_speed;
  end if;
  if v_w > 0::float8 then
    return v_w / v_inv;
  end if;
  return null;
end $$;

-- scoring driveTotal: 100 / (1 + sum(w * (100 / s - 1)) / 12.5) over the scored categories, each
-- term added in radar order (acceleration 2, braking 2.5, turning 2, attention 3, phone use 3,
-- speed 3); a null, non-finite or non-positive score adds nothing. Unrounded. One term at a time,
-- exactly as the TypeScript's loop adds them.
create or replace function private.drive_total(p_acceleration double precision, p_braking double precision, p_turning double precision,
  p_attention double precision, p_phone double precision, p_speed double precision) returns double precision
language plpgsql immutable set search_path = public as $$
declare
  v_x float8 := 0;
begin
  -- a score is used when above 0 and finite ('NaN' sorts above 'Infinity', so both fail the bound)
  if p_acceleration > 0::float8 and p_acceleration < 'Infinity'::float8 then
    v_x := v_x + 2::float8 * (100::float8 / p_acceleration - 1::float8);
  end if;
  if p_braking > 0::float8 and p_braking < 'Infinity'::float8 then
    v_x := v_x + 2.5::float8 * (100::float8 / p_braking - 1::float8);
  end if;
  if p_turning > 0::float8 and p_turning < 'Infinity'::float8 then
    v_x := v_x + 2::float8 * (100::float8 / p_turning - 1::float8);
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
  return 100::float8 / (1::float8 + v_x / 12.5::float8);
end $$;

-- ---------------------------------------------------------------------------
-- derived values rebuilt under the new weights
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
revoke all on function private.weighted_score(double precision, double precision, double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function private.drive_total(double precision, double precision, double precision, double precision, double precision, double precision) from public, anon, authenticated;

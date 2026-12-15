-- 0051_drive_score_balance: a drive's categories add up their shortfalls (private.drive_total, as
-- scoring driveTotal, to the digit); the Wrapped drive scores themselves are pinned in 0038 and 0048.
create extension if not exists pgtap with schema extensions;

begin;
select plan(6);

select is(private.drive_total(95, 90, null, 80, 50, 85), 72.83341267256283::float8,
  'drive_total adds each scored category''s shortfall, Turning left out (scoring driveTotal)');
select is(private.drive_total(100, 100, 100, null, 100, 85), 95.93679458239276::float8,
  'clean categories add nothing: Speed 85 alone gives 95.94');
select is(private.drive_total(95, 95, 95, null, 50, 95), private.weighted_score(95, 95, 95, null, 50, 95),
  'on the five everyday categories it equals the weighted harmonic mean');
select is(private.drive_total(null, null, null, null, null, null), 100::float8, 'nothing scored: 100');
select is(private.drive_total(0, -5, 'NaN', 'Infinity', null, 100), 100::float8, 'a non-positive or non-finite score adds nothing');
select ok(not has_function_privilege('authenticated',
  'private.drive_total(double precision, double precision, double precision, double precision, double precision, double precision)', 'execute'),
  'drive_total is closed to the API roles');

select * from finish();
rollback;

-- 0054_scoring_weights: the category weights Phone use, Speed and Attention 3, Braking 2.5,
-- Acceleration and Turning 2, in private.weighted_score and private.drive_total (over 12.5), to the
-- digit of scoring weightedScore and driveTotal (rating.test.ts pins the same values); both keep
-- their posture.
create extension if not exists pgtap with schema extensions;

begin;
select plan(7);

select is(array[private.weighted_score(90, 80, 70, 50, 40, 60), private.weighted_score(90, 100, 70, null, null, 100)],
  array[58.042945241102615, 89.79744936234059]::float8[], 'weighted_score: sum(w) / sum(w / s), weights 2, 2.5, 2, 3, 3, 3 in radar order');
select is(private.weighted_score(90, 80, 70, 50, 40, 60),
  (2 + 2.5 + 2 + 3 + 3 + 3)::float8 / (2::float8 / 90 + 2.5::float8 / 80 + 2::float8 / 70 + 3::float8 / 50 + 3::float8 / 40 + 3::float8 / 60),
  'weighted_score is the weighted harmonic mean term for term');
select is(array[private.drive_total(95, 90, null, 80, 50, 85), private.drive_total(90, 100, 70, null, null, 100)],
  array[72.83341267256283, 92.05143191116306]::float8[], 'drive_total: 100 / (1 + sum(w x (100 / s - 1)) / 12.5)');
select is(array[private.drive_total(95, 95, 95, null, 50, 95), private.weighted_score(95, 95, 95, null, 50, 95)],
  array[78.12500000000001, 78.12500000000001]::float8[], 'on the five everyday categories (12.5 of weight) the two agree');
select is(private.drive_total(100, 92.72727272727273, 100, null, null, 100), 98.45559845559846::float8,
  'Braking alone keeps its share of a drive (2.5 of 12.5, as 2 of 10 was): a drive whose only slips are hard brakes scores as before');
select is((select array_agg(p.proname::text || ':' || p.prosecdef::text || ':' || array_to_string(p.proconfig, ',') || ':' || p.provolatile::text order by p.proname)
    from pg_proc p where p.oid in ('private.weighted_score(double precision, double precision, double precision, double precision, double precision, double precision)'::regprocedure,
      'private.drive_total(double precision, double precision, double precision, double precision, double precision, double precision)'::regprocedure)),
  array['drive_total:false:search_path=public:i', 'weighted_score:false:search_path=public:i'], 'both stay invoker, immutable, search_path pinned');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname in ('weighted_score', 'drive_total')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 0,
  'both stay closed to the API roles');

select * from finish();
rollback;

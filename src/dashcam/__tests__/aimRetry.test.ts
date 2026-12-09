/** When the aiming picture restarts by itself (`aimRetry.ts`): the stops a fresh start can fix, three restarts at 0.5, 1 and 2 s, the count back with an image, never for a real refusal. */
import { AIM_AUTO_RETRY, AIM_RETRY_BACKOFF_MS, createAimAutoRetry } from '../aimRetry';
import { VIEW_REASONS } from '../protocol';

test('the stops a fresh start can fix: busy, camera, memory, no_state; the real refusals never restart', () => {
  expect([...AIM_AUTO_RETRY].sort()).toEqual(['busy', 'camera', 'memory', 'no_state']);
  const r = createAimAutoRetry();
  for (const reason of VIEW_REASONS.filter((x) => !AIM_AUTO_RETRY.includes(x))) expect(r.next(reason)).toBeNull();
  expect(r.used()).toBe(0);
});

test('three restarts with a growing wait, then the stop shows; an image (reset) gives the count back', () => {
  expect(AIM_RETRY_BACKOFF_MS).toEqual([500, 1000, 2000]);
  const r = createAimAutoRetry();
  expect([r.next('no_state'), r.next('camera'), r.next('busy'), r.next('memory')]).toEqual([500, 1000, 2000, null]);
  r.reset();
  expect(r.next('camera')).toBe(500);
  expect(r.used()).toBe(1);
});

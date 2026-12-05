import { AIM_PERF_EVERY_MS, createAimPerf } from '../ui/wizard/aimPerf';

describe('the aiming picture’s timing (development builds only)', () => {
  test('counts shown images with their decode-and-show time, and images dropped for a newer one', () => {
    let t = 0;
    const p = createAimPerf({ now: () => t, enabled: true });
    const a = p.arrived();
    t = 20;
    p.shown(a);
    const b = p.arrived();
    const c = p.arrived();
    t = 50;
    p.shown(c);
    expect(b).not.toBe(c);
    expect(p.take()).toEqual({ shown: 2, dropped: 1, showMs: [20, 30], spanMs: 50 });
  });

  test('logs one line of rates every AIM_PERF_EVERY_MS, with times only', () => {
    let t = 0;
    const lines: string[] = [];
    const p = createAimPerf({ now: () => t, enabled: true, log: (l) => lines.push(l) });
    for (let i = 0; i < 21; i++) {
      const id = p.arrived();
      t += 125;
      p.shown(id);
      t += 125;
    }
    expect(t).toBeGreaterThanOrEqual(AIM_PERF_EVERY_MS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[dashpal\] aim picture: 4\.\d shown\/s, 0 dropped, decode\+show p50 125 ms p90 125 ms$/);
  });

  test('off: keeps nothing and logs nothing', () => {
    const lines: string[] = [];
    const p = createAimPerf({ now: () => 0, enabled: false, log: (l) => lines.push(l) });
    p.shown(p.arrived());
    expect(p.take()).toMatchObject({ shown: 0, dropped: 0, showMs: [] });
    expect(lines).toEqual([]);
  });
});

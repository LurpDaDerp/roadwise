/** @jest-environment node */
// Pictures per second of the re-aim picture, with no phone: the firmware's own aiming-stream core
// (the simulator: the window of 2 unacknowledged pictures, at most 4 a second, a picture lost 1.5 s
// after its last record) against the app's real transport, link and re-aim flow, with a one-way
// delay each way. The camera offers a 3000-byte picture every 20 ms of world time; the bench counts
// the pictures the phone completes over 10 world seconds. It measures the protocol's pacing and the
// app's acknowledgement path, not the radio's real throughput or the phone's JPEG decode and draw.
// The firmware's cap (BLE_VIEW_MIN_PERIOD_MS, 250 ms = 4 a second) is a compile-time constant. For
// the raised cap (about 12 a second), build a simulator from a COPY of the sources with the constant
// at 83 and point DASHPAL_BLE_SIM at it; never edit the firmware tree for this. Seen 2026-12-05:
// 3.8/s with the 4/s firmware, 10.0/s with the 12/s copy, at every delay (the window of 2 and the
// simulator's tick bound the rest).
// Run (Git Bash; MSYS_NO_PATHCONV keeps the WSL path):
//   MSYS_NO_PATHCONV=1 DASHPAL_FW_REPO=/home/lurpd/dev/dashpal npx jest -c jest.e2e.config.js \
//     --testMatch '**/__e2e__/*.bench.ts' src/dashcam/__e2e__/viewRate.bench.ts
import { createReaimFlow } from '../reaim';
import { describeSim } from './suite';
import { scenario } from './world';

const SECONDS = 10;
const LATENCIES = [0, 15, 40, 80];

describeSim('re-aim picture rate (firmware simulator ↔ app)', () => {
  for (const ms of LATENCIES) {
    test(`one-way delay ${ms} ms`, () =>
      scenario({ bootId: 'c0ffee5b', bonded: ['A'] }, async (w) => {
        const a = await w.addPhone({ name: 'A', conn: 1, paired: true, platform: 'android', latency: { up: ms, down: ms } });
        await w.connected(a, 5000);
        const flow = createReaimFlow({
          link: a.rt.link,
          transport: () => a.transport(),
          now: () => w.now(),
          setTimer: (fn, t) => w.timer(t, fn, a),
          clearTimer: (h) => w.clearTimer(h),
        });
        let images = 0;
        flow.onViewFrame(() => void (images += 1));
        void flow.start();
        await w.until(() => w.lines('VIEW 1 on reaim').length === 1, 3000, 'the re-aim stream on');
        // warm up: the first picture
        const warm = w.now();
        while (images === 0 && w.now() - warm < 3000) {
          await w.dashcam('VIEWF 3000');
          await w.advance(20);
        }
        expect(images).toBeGreaterThan(0);
        const from = images;
        const start = w.now();
        while (w.now() - start < SECONDS * 1000) {
          await w.dashcam('VIEWF 3000');
          await w.advance(20);
        }
        const rate = (images - from) / SECONDS;
        console.log(`one-way delay ${ms} ms: ${rate.toFixed(2)} pictures/s (${images - from} in ${SECONDS} s)`);
        expect(rate).toBeGreaterThan(0);
        await flow.close();
      }));
  }
});

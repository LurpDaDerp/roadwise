/** @jest-environment node */
// Alerts end to end (BLE_PROTOCOL §1, §5): the phone never plays a DashPal alert. Every STATE it
// sends says can_play 0 and buzzer_too 1, so the dashcam's buzzer plays every alert at once, and the
// phone drops any ALERT, ALERT_STOP or ALERT_FALLBACK an older firmware still sends, with no reply.
// Every test checks both sides: what the phone sent and what the dashcam's buzzer did.
import { describeSim } from './suite';
import { linkedA, scenario, type World } from './world';

const BOOT = '9e3779b9';
const CAN_PLAY = 0x01;
const BUZZER_TOO = 0x02;
const DRIVE_ACTIVE = 0x04;

/** Every ALERT the dashcam sent to `conn` since `t0` went out route 0 (no phone was asked to play). */
const noneRouted = (w: World, conn: number, t0: number): boolean => w.txOf('ALERT', conn, t0).every((x) => x.f.route === 0);

describeSim('DashPal alerts play on the buzzer only (firmware simulator ↔ app link)', () => {
  test('a glance warning, a critical and a one-shot: the buzzer plays each at once; the phone never answers', () =>
    scenario({ bootId: BOOT, bonded: ['A'] }, async (w) => {
      await linkedA(w, { recording: true });
      for (const s of w.rxOf('STATE', 1)) expect(s.f.flags & (CAN_PLAY | BUZZER_TOO)).toBe(BUZZER_TOO);

      const t0 = w.W;
      await w.dashcam('SND 1 2 0');
      expect(w.buzzer(t0)).toEqual([{ at: t0, line: 'PLAY cont 1 0' }]);
      await w.advance(3000);
      expect(noneRouted(w, 1, t0)).toBe(true);
      expect(w.rxOf('ALERT_ACK', 1, t0)).toEqual([]);
      expect(w.txOf('ALERT_FALLBACK', 1, t0)).toEqual([]);
      await w.dashcam('SNDOFF');
      await w.advance(500);

      const tc = w.W;
      await w.dashcam('SND 3 3 0');
      expect(w.buzzer(tc)).toEqual([{ at: tc, line: 'PLAY cont 3 0' }]);
      await w.advance(3000);
      expect(noneRouted(w, 1, tc)).toBe(true);
      expect(w.rxOf('ALERT_ACK', 1, tc)).toEqual([]);
      // A critical changes nothing on the phone's side: STATE every 900 ms in a drive, never faster.
      const states = w.rxOf('STATE', 1, tc).map((x) => x.at);
      for (const [i, at] of states.slice(1).entries()) expect(at - states[i]!).toBeGreaterThanOrEqual(890);
      await w.dashcam('SNDOFF');
      await w.advance(500);

      const t1 = w.W;
      await w.dashcam('ONCE 5');
      expect(w.buzzer(t1)).toEqual([{ at: t1, line: 'PLAY once 5' }]);
      await w.advance(2000);
      expect(w.rxOf('ALERT_ACK', 1, t1)).toEqual([]);
      expect(w.buzzer(t1)).toEqual([{ at: t1, line: 'PLAY once 5' }]);
    }));

  test('a frozen phone changes nothing: the buzzer plays at once, with no deadline to wait out; back, the phone sends no answer', () =>
    scenario({ bootId: BOOT, bonded: ['A'] }, async (w) => {
      const a = await linkedA(w, { recording: true });
      await w.advance(1000);
      w.suspend(a);
      const t0 = w.W;
      await w.dashcam('SND 1 2 0');
      expect(w.buzzer(t0)).toEqual([{ at: t0, line: 'PLAY cont 1 0' }]);
      const t1 = w.W;
      await w.resume(a);
      await w.advance(3000);
      expect(w.rxOf('ALERT_ACK', 1, t1)).toEqual([]);
      // The phone coming back changes nothing on the buzzer: still the one start.
      expect(w.buzzer(t0)).toEqual([{ at: t0, line: 'PLAY cont 1 0' }]);
    }));

  test('the quiet cadence: in the background with no drive no STATE for 30 s; a drive starting sends one, still can_play 0 and buzzer_too 1', () =>
    scenario({ bootId: BOOT, bonded: ['A'] }, async (w) => {
      const a = await linkedA(w);
      await w.advance(2000);
      a.appState.emit('background');
      await w.settle();
      const t0 = w.W;
      await w.advance(30_000);
      expect(w.rxOf('STATE', 1, t0)).toEqual([]);
      expect(w.txOf('STATUS', 1, t0 + 11_000)).toEqual([]);
      // The drive host ticks the runtime on every change of the drive's status.
      const t1 = w.W;
      a.host.recording = true;
      a.rt.driveChanged();
      await w.advance(3000);
      const sent = w.rxOf('STATE', 1, t1);
      expect(sent.length).toBeGreaterThanOrEqual(1);
      for (const s of sent) expect(s.f.flags & (CAN_PLAY | BUZZER_TOO)).toBe(BUZZER_TOO);
      expect(sent[0]!.f.flags & DRIVE_ACTIVE).toBe(DRIVE_ACTIVE);
    }));
});

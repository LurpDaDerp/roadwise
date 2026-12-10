// The aiming picture's JS cost per image, with no phone: one 6144-byte JPEG cut into MTU-247 VIEW
// records (216 data bytes each), sealed as the dashcam seals them, then opened, reassembled and
// turned into the screen's URI as the app does. Run:
//   npx jest --testMatch '**/__bench__/**/*.bench.ts' src/dashcam/__bench__
// and under an interpreter (closer to Hermes, which has no JIT):
//   node --jitless node_modules/jest/bin/jest.js --testMatch '**/__bench__/**/*.bench.ts' src/dashcam/__bench__
// It measures JavaScript only: not the radio, not the native JPEG decode or the draw. `ack` is the
// sealing of the image's acknowledgement (COMMAND 11), the phone's one outgoing frame per picture.
import { createSealer, sealView } from '../auth';
import { COMMAND, encodeRx } from '../protocol';
import { createViewAssembler, jpegDataUri, VIEW_HDR } from '../view';

const IMAGE = 6144;
const DATA = 216;
const IMAGES = Number(process.env.BENCH_IMAGES ?? 40);

function records(frame: number): number[][] {
  const out: number[][] = [];
  for (let off = 0; off < IMAGE; off += DATA) {
    const len = Math.min(DATA, IMAGE - off);
    const rec = [0x01, 1, frame, 0, IMAGE & 0xff, IMAGE >> 8, off & 0xff, off >> 8];
    for (let i = 0; i < len; i++) rec.push((off + i) & 0xff);
    out.push(rec);
  }
  return out;
}

test('view pipeline: JS ms per image and the images per second JS alone could keep up with', () => {
  const kdp = new Uint8Array(16).fill(7);
  const sealer = createSealer({ send: new Uint8Array(16).fill(9), recv: kdp });
  const asm = createViewAssembler();
  let ctr = 0;
  const wires: number[][][] = [];
  for (let f = 1; f <= IMAGES; f++) wires.push(records(((f - 1) % 255) + 1).map((r) => Array.from(sealView(kdp, ctr++, r))));
  let open = 0;
  let put = 0;
  let uri = 0;
  let ack = 0;
  let images = 0;
  for (const img of wires) {
    for (const w of img) {
      let t = performance.now();
      const r = sealer.openView(w);
      open += performance.now() - t;
      if (!r.ok) throw new Error('did not open');
      t = performance.now();
      const p = asm.put(r.frame);
      put += performance.now() - t;
      for (const f of p.acks) {
        t = performance.now();
        const sealed = sealer.seal(encodeRx({ type: 'COMMAND', op: COMMAND.VIEW_ACK, arg: f }));
        ack += performance.now() - t;
        if (sealed === 'spent') throw new Error('spent');
      }
      if (p.image) {
        t = performance.now();
        const u = jpegDataUri(p.image.jpeg);
        uri += performance.now() - t;
        if (u.length < IMAGE) throw new Error('short uri');
        images += 1;
      }
    }
  }
  expect(images).toBe(IMAGES);
  const per = (open + put + ack + uri) / images;
  console.log(
    `records/image ${wires[0]!.length} (${VIEW_HDR}-byte header) | per image: open ${(open / images).toFixed(2)} ms, reassemble ${(put / images).toFixed(2)} ms, ack ${(ack / images).toFixed(2)} ms, uri ${(uri / images).toFixed(2)} ms, total ${per.toFixed(2)} ms | JS ceiling ${(1000 / per).toFixed(0)} images/s`
  );
});

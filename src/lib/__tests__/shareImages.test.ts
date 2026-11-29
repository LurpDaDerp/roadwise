/** @jest-environment node */
import { Platform } from 'react-native';

import {
  readShareFile,
  removeShareImage,
  setShareFsForTests,
  SHARE_FILE_MAX_AGE_MS,
  shareGifName,
  sweepShareImages,
  sweepStaleShareFiles,
  toFileUri,
  writeShareGif,
  type ShareFsLike,
} from '@/lib/shareImages';

/** An in-memory file tree keyed by URI ("file:///app/Documents/snapshot-1.png"), each with its last write (`mtimes`, epoch ms). */
function fakeFs(paths: string[], opts: { failDelete?: string; mtimes?: Record<string, number | null> } = {}) {
  const files = new Set(paths);
  const contents = new Map<string, Uint8Array>();
  const join = (parts: (string | { uri: string })[]) =>
    parts
      .map((p) => (typeof p === 'string' ? p : p.uri))
      .map((p, i) => (i === 0 ? p : p.replace(/^\/+/, '')).replace(/\/+$/, ''))
      .join('/');
  class FakeFile {
    constructor(readonly uri: string) {}
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    get exists() {
      return files.has(this.uri);
    }
    get modificationTime() {
      return opts.mtimes?.[this.uri] ?? null;
    }
    delete() {
      if (this.uri === opts.failDelete) throw new Error('busy');
      files.delete(this.uri);
    }
    create() {
      if (files.has(this.uri)) throw new Error('exists');
      files.add(this.uri);
    }
    write(bytes: Uint8Array) {
      if (!files.has(this.uri)) throw new Error('no such file');
      contents.set(this.uri, bytes);
    }
    async bytes() {
      if (!files.has(this.uri)) throw new Error('no such file');
      return contents.get(this.uri) ?? new Uint8Array(0);
    }
  }
  class FakeDir extends FakeFile {
    override get exists() {
      return [...files].some((f) => f.startsWith(`${this.uri}/`));
    }
    get parentDirectory() {
      return new FakeDir(this.uri.slice(0, this.uri.lastIndexOf('/')));
    }
    override delete() {
      for (const f of [...files]) if (f.startsWith(`${this.uri}/`)) files.delete(f);
    }
    list() {
      const kids = new Set<string>();
      for (const f of files) if (f.startsWith(`${this.uri}/`)) kids.add(`${this.uri}/${f.slice(this.uri.length + 1).split('/')[0]}`);
      return [...kids].map((k) => (files.has(k) ? new FakeFile(k) : new FakeDir(k)));
    }
  }
  const fs = {
    Paths: { document: new FakeDir('file:///app/Documents'), cache: new FakeDir('file:///app/Library/Caches') },
    File: function File(...parts: (string | { uri: string })[]) {
      return new FakeFile(join(parts));
    },
    Directory: function Directory(...parts: (string | { uri: string })[]) {
      return new FakeDir(join(parts));
    },
  } as unknown as ShareFsLike;
  return { fs, files, contents };
}

afterEach(() => setShareFsForTests(undefined));

test('a capture is deleted by its bare path or its file URI; a missing one, nothing or a data URI is a no-op', () => {
  const { fs, files } = fakeFs(['file:///app/tmp/ReactNative/a.png', 'file:///app/Documents/snapshot-1.png']);
  setShareFsForTests(fs);
  expect(toFileUri('/app/tmp/ReactNative/a.png')).toBe('file:///app/tmp/ReactNative/a.png');
  removeShareImage('/app/tmp/ReactNative/a.png');
  removeShareImage('file:///app/Documents/snapshot-1.png');
  expect([...files]).toEqual([]);
  expect(() => removeShareImage('file:///app/gone.png')).not.toThrow();
  expect(() => removeShareImage(null)).not.toThrow();
  expect(() => removeShareImage('data:image/png;base64,AAAA')).not.toThrow();
});

test('without the file module, or when a delete fails, nothing throws', () => {
  setShareFsForTests(null);
  expect(() => removeShareImage('/app/a.png')).not.toThrow();
  expect(() => sweepShareImages()).not.toThrow();
  const { fs } = fakeFs(['file:///app/tmp/ReactNative/a.png'], { failDelete: 'file:///app/tmp/ReactNative/a.png' });
  setShareFsForTests(fs);
  expect(() => removeShareImage('/app/tmp/ReactNative/a.png')).not.toThrow();
});

test('the sweep takes card captures and GIFs, map snapshots and the export folder, and leaves everything else', () => {
  const { fs, files } = fakeFs(
    [
      'file:///app/tmp/ReactNative/card.png',
      'file:///app/tmp/ReactNative/other.jpg',
      'file:///app/tmp/keep.txt',
      'file:///app/Documents/snapshot-1730000000.1234.png',
      'file:///app/Documents/SQLite/roadwise.db',
      'file:///app/Documents/notes.png',
      'file:///app/Library/Caches/ReactNative-snapshot-image123.png',
      'file:///app/Library/Caches/AirMapSnapshot456.png',
      'file:///app/Library/Caches/ReactNative-snapshot-image-card-1764000000000.gif',
      'file:///app/Library/Caches/other.gif',
      'file:///app/Library/Caches/export/roadwise-data-2026-11-09.json',
      'file:///app/Library/Caches/fonts/a.ttf',
    ],
    { failDelete: 'file:///app/tmp/ReactNative/other.jpg' }
  );
  setShareFsForTests(fs);
  sweepShareImages();
  expect([...files].sort()).toEqual([
    'file:///app/Documents/SQLite/roadwise.db',
    'file:///app/Documents/notes.png',
    'file:///app/Library/Caches/fonts/a.ttf',
    'file:///app/Library/Caches/other.gif',
    // its delete failed: the sweep went on to the rest
    'file:///app/tmp/ReactNative/other.jpg',
    'file:///app/tmp/keep.txt',
  ]);
});

describe('Android: the stale share-file sweep (at launch and on each return to the front)', () => {
  const NOW = 1_800_000_000_000;
  const C = 'file:///app/Library/Caches';
  const old = NOW - SHARE_FILE_MAX_AGE_MS;
  const fresh = NOW - SHARE_FILE_MAX_AGE_MS + 1;

  test('shared files 10 minutes old go; younger ones, unknown ages and everything else stay', () => {
    const { fs, files } = fakeFs(
      [
        `${C}/ReactNative-snapshot-image1.png`,
        `${C}/ReactNative-snapshot-image2.png`,
        `${C}/AirMapSnapshot3.png`,
        `${C}/ReactNative-snapshot-image-card-5.gif`,
        `${C}/ReactNative-snapshot-image-card-6.gif`,
        `${C}/export/roadwise-data-2026-11-15.json`,
        `${C}/export/roadwise-data-2026-11-14.json`,
        `${C}/Print/0b1c.pdf`,
        `${C}/Print/notes.txt`,
        `${C}/ReactNative-snapshot-image4.png`,
        `${C}/fonts/a.ttf`,
      ],
      {
        mtimes: {
          [`${C}/ReactNative-snapshot-image1.png`]: old,
          [`${C}/ReactNative-snapshot-image2.png`]: fresh,
          [`${C}/AirMapSnapshot3.png`]: old - 60_000,
          [`${C}/ReactNative-snapshot-image-card-5.gif`]: old,
          [`${C}/ReactNative-snapshot-image-card-6.gif`]: fresh,
          [`${C}/export/roadwise-data-2026-11-15.json`]: fresh,
          [`${C}/export/roadwise-data-2026-11-14.json`]: old,
          [`${C}/Print/0b1c.pdf`]: old,
          [`${C}/Print/notes.txt`]: old,
          [`${C}/fonts/a.ttf`]: old,
        },
      }
    );
    setShareFsForTests(fs);
    sweepStaleShareFiles(NOW, SHARE_FILE_MAX_AGE_MS, 'android');
    expect([...files].sort()).toEqual([
      `${C}/Print/notes.txt`,
      `${C}/ReactNative-snapshot-image-card-6.gif`,
      `${C}/ReactNative-snapshot-image2.png`,
      // no age known: left for the next wipe
      `${C}/ReactNative-snapshot-image4.png`,
      `${C}/export/roadwise-data-2026-11-15.json`,
      `${C}/fonts/a.ttf`,
    ]);
  });

  test('iPhone sweeps nothing here (each file went when its sheet closed); no file module is a no-op', () => {
    const { fs, files } = fakeFs([`${C}/ReactNative-snapshot-image1.png`], { mtimes: { [`${C}/ReactNative-snapshot-image1.png`]: old } });
    setShareFsForTests(fs);
    sweepStaleShareFiles(NOW, SHARE_FILE_MAX_AGE_MS, 'ios');
    expect([...files]).toHaveLength(1);
    setShareFsForTests(null);
    expect(() => sweepStaleShareFiles(NOW, SHARE_FILE_MAX_AGE_MS, 'android')).not.toThrow();
  });
});

test('a wipe takes the Permit log PDFs on both platforms (one a killed share left on iPhone, one waiting for the stale sweep on Android) and leaves anything else in Print', () => {
  const paths = ['file:///app/Library/Caches/Print/0b1c.pdf', 'file:///app/Library/Caches/Print/notes.txt'];
  let { fs, files } = fakeFs(paths);
  setShareFsForTests(fs);
  expect(Platform.OS).toBe('ios');
  sweepShareImages();
  expect([...files]).toEqual(['file:///app/Library/Caches/Print/notes.txt']);
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    ({ fs, files } = fakeFs(paths));
    setShareFsForTests(fs);
    sweepShareImages();
    expect([...files]).toEqual(['file:///app/Library/Caches/Print/notes.txt']);
  } finally {
    os.restore();
  }
});

test('a share GIF is written to the cache under a capture name (so both sweeps take it), and a capture reads back as bytes', async () => {
  const { fs, files, contents } = fakeFs(['file:///app/tmp/ReactNative/still.png']);
  setShareFsForTests(fs);
  expect(shareGifName(1764000000000)).toBe('ReactNative-snapshot-image-card-1764000000000.gif');
  const gif = new Uint8Array([71, 73, 70]);
  const uri = writeShareGif(gif, 1764000000000);
  expect(uri).toBe('file:///app/Library/Caches/ReactNative-snapshot-image-card-1764000000000.gif');
  expect(files.has(uri)).toBe(true);
  expect(contents.get(uri)).toBe(gif);
  contents.set('file:///app/tmp/ReactNative/still.png', new Uint8Array([9, 8]));
  await expect(readShareFile('/app/tmp/ReactNative/still.png')).resolves.toEqual(new Uint8Array([9, 8]));
  await expect(readShareFile('file:///app/gone.png')).rejects.toThrow();
  setShareFsForTests(null);
  expect(() => writeShareGif(gif)).toThrow('no file module');
  await expect(readShareFile('/app/a.png')).rejects.toThrow('no file module');
});

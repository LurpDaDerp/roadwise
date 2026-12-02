import { setShareModuleForTests } from '@drive-sense';
import * as Sharing from 'expo-sharing';
import { Platform, Share } from 'react-native';

import { shareLine, shareWrapped, shareWrappedImage } from '../share';

jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn(async () => '/tmp/ReactNative/wrapped.png') }));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn(async () => undefined) }));
const mockCreate = jest.fn(async () => 'Ab3dEf7hJk9m');
jest.mock('@/data/server/wrapped', () => ({ createWrappedShare: () => mockCreate() }));
const mockRemove = jest.fn();
jest.mock('@/lib/shareImages', () => ({ removeShareImage: (uri: string) => mockRemove(uri) }));
let mockDomain: string | null = 'getroadwise.app';
jest.mock('@/lib/linkDomain', () => ({ linkDomain: () => mockDomain }));

const core = { month: '2026-10', archetype: { style: 'spotless', pattern: 'commuter' } } as never;
const card = { current: null };
let restoreOS: (() => void) | null = null;
const onOS = (os: 'ios' | 'android') => {
  restoreOS = jest.replaceProperty(Platform, 'OS', os).restore;
};

beforeEach(() => {
  mockRemove.mockClear();
  mockCreate.mockClear();
  mockDomain = 'getroadwise.app';
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
});
afterEach(() => {
  restoreOS?.();
  restoreOS = null;
  jest.restoreAllMocks();
});

test('the line names the month and the archetype, with no link in it', () => {
  expect(shareLine(core)).toBe('My October on RoadWise: Spotless commuter.');
});

describe('Share link', () => {
  test('iPhone: the month link goes as a URL (a preview card) with the line, and no image is made', async () => {
    onOS('ios');
    await shareWrapped(core);
    expect(Share.share).toHaveBeenCalledWith({ message: 'My October on RoadWise: Spotless commuter.', url: 'https://getroadwise.app/w/Ab3dEf7hJk9m' });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect((require('react-native-view-shot') as { captureRef: jest.Mock }).captureRef).not.toHaveBeenCalled();
  });

  test('Android: the line, then the link on its own line', async () => {
    onOS('android');
    await shareWrapped(core);
    expect(Share.share).toHaveBeenCalledWith({ message: 'My October on RoadWise: Spotless commuter.\nhttps://getroadwise.app/w/Ab3dEf7hJk9m' });
  });

  test('a build with no link domain shares the app link in the text', async () => {
    mockDomain = null;
    await shareWrapped(core);
    expect(Share.share).toHaveBeenCalledWith({ message: 'My October on RoadWise: Spotless commuter. roadwise://w/Ab3dEf7hJk9m' });
  });

  test('no link made: no sheet, and the failure reaches the caller', async () => {
    mockCreate.mockRejectedValueOnce(new Error('offline'));
    await expect(shareWrapped(core)).rejects.toThrow('offline');
    expect(Share.share).not.toHaveBeenCalled();
  });
});

describe('Share image', () => {
  test('iPhone: the captured card alone, deleted once the sheet closes or fails; nothing on the server', async () => {
    onOS('ios');
    await shareWrappedImage(card);
    expect(Share.share).toHaveBeenCalledWith({ url: '/tmp/ReactNative/wrapped.png' });
    expect(mockRemove).toHaveBeenCalledWith('/tmp/ReactNative/wrapped.png');
    expect(mockCreate).not.toHaveBeenCalled();
    mockRemove.mockClear();
    (Share.share as jest.Mock).mockRejectedValueOnce(new Error('no sheet'));
    await expect(shareWrappedImage(card)).rejects.toThrow('no sheet');
    expect(mockRemove).toHaveBeenCalledWith('/tmp/ReactNative/wrapped.png');
  });

  describe('Android', () => {
    const nativeShare = jest.fn(async (..._args: unknown[]) => true as unknown);
    beforeEach(() => {
      onOS('android');
      nativeShare.mockClear();
      nativeShare.mockResolvedValue(true);
      setShareModuleForTests({ shareImage: nativeShare });
    });
    afterEach(() => setShareModuleForTests(undefined));

    test('the image alone goes to the native chooser and stays for the app picked', async () => {
      await shareWrappedImage(card);
      expect(nativeShare).toHaveBeenCalledWith('/tmp/ReactNative/wrapped.png', null, null);
      expect(Share.share).not.toHaveBeenCalled();
      expect(mockRemove).not.toHaveBeenCalled();
    });

    test('no sheet: the image goes at once and the failure reaches the caller', async () => {
      nativeShare.mockResolvedValueOnce(false);
      await expect(shareWrappedImage(card)).rejects.toThrow('share sheet did not open');
      expect(mockRemove).toHaveBeenCalledWith('/tmp/ReactNative/wrapped.png');
    });

    test('a build without the native chooser uses expo-sharing, and the image stays for the app picked', async () => {
      setShareModuleForTests(null);
      await shareWrappedImage(card);
      expect(Sharing.shareAsync).toHaveBeenCalledWith('/tmp/ReactNative/wrapped.png', expect.objectContaining({ mimeType: 'image/png' }));
      expect(mockRemove).not.toHaveBeenCalled();
    });
  });
});

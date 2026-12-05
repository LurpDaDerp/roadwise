import { nativeShareImage, setShareModuleForTests } from '../src/share';

afterEach(() => setShareModuleForTests(undefined));

describe('nativeShareImage: the Android chooser, for the image types its build takes', () => {
  const shareImage = jest.fn(async (..._args: unknown[]) => true as unknown);
  beforeEach(() => shareImage.mockClear());

  test('none without the module or its shareImage', () => {
    setShareModuleForTests(null);
    expect(nativeShareImage()).toBeNull();
    setShareModuleForTests({});
    expect(nativeShareImage('gif')).toBeNull();
  });

  test('a build without shareImageTypes took PNG and JPEG only: no chooser for a GIF', async () => {
    setShareModuleForTests({ shareImage });
    expect(nativeShareImage('gif')).toBeNull();
    expect(nativeShareImage('jpeg')).not.toBeNull();
    await expect(nativeShareImage()!('file:///cache/card.png', { title: 'Share your drive' })).resolves.toBe(true);
    expect(shareImage).toHaveBeenCalledWith('file:///cache/card.png', null, 'Share your drive');
  });

  test('a build that lists gif takes the GIF; a list that is not one counts as the first build', async () => {
    setShareModuleForTests({ shareImage, shareImageTypes: ['png', 'jpeg', 'gif'] });
    await expect(nativeShareImage('gif')!('file:///cache/ReactNative-snapshot-image-card-1.gif')).resolves.toBe(true);
    expect(shareImage).toHaveBeenCalledWith('file:///cache/ReactNative-snapshot-image-card-1.gif', null, null);
    setShareModuleForTests({ shareImage, shareImageTypes: 'gif' });
    expect(nativeShareImage('gif')).toBeNull();
    expect(nativeShareImage('png')).not.toBeNull();
  });
});

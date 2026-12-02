import { Platform, Share } from 'react-native';

import { linkShareContent, shareLink } from '../shareLink';

const line = 'Add me as a friend on RoadWise.';
const web = 'https://getroadwise.app/f/Ab3dEf7hJk';

describe('linkShareContent', () => {
  test('iPhone: the link goes as a URL, so the sheet and Messages show its preview card; the line rides beside it', () => {
    expect(linkShareContent({ line, link: web }, 'ios')).toEqual({ message: line, url: web });
  });

  test('Android: one text, the link last on its own line, where chat apps turn it into a card', () => {
    expect(linkShareContent({ line, link: web }, 'android')).toEqual({ message: `${line}\n${web}` });
  });

  test('no link domain (a roadwise:// link has no page to preview): the line and the link as one text on both', () => {
    const app = 'roadwise://f/Ab3dEf7hJk';
    for (const os of ['ios', 'android']) expect(linkShareContent({ line, link: app }, os)).toEqual({ message: `${line} ${app}` });
  });
});

describe('shareLink', () => {
  afterEach(() => jest.restoreAllMocks());

  test('opens the sheet with the content for this platform, and a sheet that fails reaches the caller', async () => {
    const spy = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
    await shareLink({ line, link: web });
    expect(spy).toHaveBeenCalledWith(linkShareContent({ line, link: web }, Platform.OS));
    spy.mockRejectedValueOnce(new Error('no sheet'));
    await expect(shareLink({ line, link: web })).rejects.toThrow('no sheet');
  });
});

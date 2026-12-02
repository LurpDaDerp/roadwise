import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS build script
const site = require('../build-site.js') as {
  robotsTxt: () => string;
  assertVercelLink: (outDir: string) => void;
  VERCEL_PROJECT: string;
  metaTags: (m: { title: string; description: string; image: string; alt: string; url?: string }) => string;
  sharePageHtml: (html: string, dir: string, config: { appStoreId: string }) => string;
  layout: (p: { title: string; description: string; pathname: string; header: string; body: string }) => string;
  vercelConfig: () => { rewrites: { source: string; destination: string }[]; headers: { source: string }[] };
  SHARE_PAGES: Record<string, { title: string; description: string; image: string; alt: string }>;
  OG_IMAGE: { width: number; height: number };
  ORIGIN: string;
};

const root = join(__dirname, '..', '..');
const linkSite = join(root, 'web', 'link-site');

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** The content of `<meta property|name="key" content="...">` in `html`, or null. */
function meta(html: string, key: string): string | null {
  const m = new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html);
  return m ? m[1]! : null;
}

describe('link previews', () => {
  test('every share page gets its card: absolute https image of the drawn size, a large Twitter card, and no og:url', () => {
    expect(Object.keys(site.SHARE_PAGES).sort()).toEqual(['f', 'w']);
    for (const dir of Object.keys(site.SHARE_PAGES)) {
      const src = readFileSync(join(linkSite, dir, 'index.html'), 'utf8');
      const html = site.sharePageHtml(src, dir, { appStoreId: '6837878500' });
      const page = site.SHARE_PAGES[dir]!;
      expect(meta(html, 'og:title')).toBe(page.title);
      expect(meta(html, 'og:description')).toBe(page.description);
      expect(meta(html, 'og:image')).toBe(`https://getroadwise.app${page.image}`);
      expect(meta(html, 'og:image:width')).toBe(String(site.OG_IMAGE.width));
      expect(meta(html, 'og:image:height')).toBe(String(site.OG_IMAGE.height));
      expect(meta(html, 'og:site_name')).toBe('RoadWise');
      expect(meta(html, 'twitter:card')).toBe('summary_large_image');
      expect(meta(html, 'twitter:image')).toBe(`https://getroadwise.app${page.image}`);
      // One static page answers every id: an og:url without the id would send some apps to the bare page.
      expect(meta(html, 'og:url')).toBeNull();
      expect(html).not.toContain('<!-- meta -->');
      expect(html).toContain('https://apps.apple.com/us/app/roadwise-safe-driving/id6837878500');
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(pngSize(join(linkSite, page.image))).toEqual(site.OG_IMAGE);
    }
  });

  test('a share page without its meta line stops the build', () => {
    expect(() => site.sharePageHtml('<html></html>', 'f', { appStoreId: '' })).toThrow(/<!-- meta -->/);
  });

  test("the site's pages carry the home card and their own address", () => {
    const html = site.layout({ title: 'Support | RoadWise', description: 'Get help.', pathname: '/support', header: '', body: '' });
    expect(meta(html, 'og:url')).toBe('https://getroadwise.app/support');
    expect(meta(html, 'og:image')).toBe('https://getroadwise.app/og/home.png');
    expect(meta(html, 'twitter:card')).toBe('summary_large_image');
    expect(meta(html, 'description')).toBe('Get help.');
    expect(pngSize(join(linkSite, 'og', 'home.png'))).toEqual(site.OG_IMAGE);
  });

  test('every /w/<id> and /f/<code> answers with its share page, and iOS opens both in the app', () => {
    expect(site.vercelConfig().rewrites).toEqual([
      { source: '/w/:id', destination: '/w' },
      { source: '/f/:code', destination: '/f' },
    ]);
    const aasa = JSON.parse(readFileSync(join(linkSite, '.well-known', 'apple-app-site-association'), 'utf8'));
    expect(aasa.applinks.details[0].components.map((c: { '/': string }) => c['/'])).toEqual(['/w/*', '/f/*']);
  });
});

describe('robots.txt', () => {
  test('blocks nothing, so a crawler can read the share page and its noindex', () => {
    const robots = site.robotsTxt();
    // The share page keeps itself out of search with its own tag, which only works if crawlers may
    // fetch it: a Disallow over /w/ hides the tag, and the bare URL can still be indexed from links.
    expect(readFileSync(join(root, 'web', 'link-site', 'w', 'index.html'), 'utf8')).toContain('<meta name="robots" content="noindex">');
    expect(robots).not.toMatch(/^Disallow:\s*\S/m);
    expect(robots).toMatch(/^User-agent: \*$/m);
    expect(robots).toMatch(/^Sitemap: https:\/\/getroadwise\.app\/sitemap\.xml$/m);
  });
});

describe('the deploy guard', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'site-dist-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const link = (json: unknown) => {
    mkdirSync(join(dir, '.vercel'), { recursive: true });
    writeFileSync(join(dir, '.vercel', 'project.json'), typeof json === 'string' ? json : JSON.stringify(json));
  };

  test('passes for a folder linked to getroadwise', () => {
    expect(site.VERCEL_PROJECT).toBe('getroadwise');
    link({ projectId: 'prj_x', orgId: 'team_x', projectName: 'getroadwise' });
    expect(() => site.assertVercelLink(dir)).not.toThrow();
  });

  test('refuses an unlinked folder (a fresh clone, another machine, a deleted build folder), naming the fix', () => {
    // `vercel deploy --yes` there would create a new project named after the folder.
    expect(() => site.assertVercelLink(dir)).toThrow(/not linked to the Vercel project getroadwise.*vercel link --project getroadwise/);
  });

  test('refuses a folder linked to another project, or a link file it cannot read', () => {
    link({ projectId: 'prj_y', orgId: 'team_x', projectName: 'site-dist' });
    expect(() => site.assertVercelLink(dir)).toThrow(/linked to site-dist/);
    link('not json');
    expect(() => site.assertVercelLink(dir)).toThrow(/not linked to the Vercel project getroadwise/);
  });
});

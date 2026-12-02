"""Draw the website's link-preview images (Open Graph / Twitter cards), 1200x630 PNG.

Output (web/link-site/og/, served at https://getroadwise.app/og/<name>.png):
  home.png     the website's pages (the landing page, Support, Privacy, Terms, Delete your account)
  wrapped.png  a shared monthly Wrapped (/w/<id>)
  friend.png   a friend invite (/f/<code>)

The look is the site's header (DESIGN.md, web/link-site/site.css): the day sky's three stops top to
bottom, the sun's glow and disc high on the right, the bright horizon band low down, white Barlow
Semi Condensed (the self-hosted fonts in web/link-site/fonts/) and the app icon (assets/icon.png).
Everything that says something sits in the middle third, so a messaging app that crops the
preview to a square keeps the icon and the words.

Usage (from the repo root; dev-only, never bundled; needs Pillow, as make-app-icons.py does):
    python scripts/make-og-images.py
Run it again after changing the copy below, the sky colours or the icon, and commit the PNGs.
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1200, 630
S = 2  # drawn at twice the size, then scaled down: smooth edges on the disc and the icon's corners
OUT = 'web/link-site/og'
FONTS = 'web/link-site/fonts'

SKY = [(0x0B, 0x3F, 0x73), (0x15, 0x5A, 0x97), (0x1F, 0x6F, 0xB0)]  # --sky-1..3 (day)
HORIZON = (0x6F, 0xB3, 0xE6)
DISC = (0xFF, 0xF4, 0xD6)
GOLD = (0xFF, 0xC9, 0x3C)  # the logo's gauge yellow, a touch softer

CARDS = {
    'home': ('RoadWise', 'A free driving coach for new drivers.'),
    'wrapped': ('A month on the road', 'Drives, miles, and safety numbers, wrapped up in RoadWise.'),
    'friend': ("You're invited to RoadWise", 'Open the link to add a friend and compare Safety Ratings.'),
}


def lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def sky():
    w, h = W * S, H * S
    img = Image.new('RGB', (w, h))
    px = ImageDraw.Draw(img)
    for y in range(h):
        t = y / (h - 1)
        c = lerp(SKY[0], SKY[1], t / 0.55) if t < 0.55 else lerp(SKY[1], SKY[2], (t - 0.55) / 0.45)
        px.line([(0, y), (w, y)], fill=c)
    # The horizon band: the bottom 96 px fading into the horizon colour at 35 %.
    band = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    bd = ImageDraw.Draw(band)
    top = h - 96 * S
    for y in range(top, h):
        a = round(0.35 * 255 * (y - top) / (h - top))
        bd.line([(0, y), (w, y)], fill=HORIZON + (a,))
    img = Image.alpha_composite(img.convert('RGBA'), band)
    # The sun: a wide warm glow, a tighter halo, then the disc.
    cx, cy, r = 1040 * S, 150 * S, 46 * S
    for radius, alpha, blur in ((240, 30, 110), (90, 110, 34)):
        glow = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(glow).ellipse([cx - radius * S, cy - radius * S, cx + radius * S, cy + radius * S], fill=(255, 236, 190, alpha))
        img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(blur * S)))
    ImageDraw.Draw(img).ellipse([cx - r, cy - r, cx + r, cy + r], fill=DISC + (255,))
    return img


def icon(size):
    src = Image.open('assets/icon.png').convert('RGBA').resize((size, size), Image.LANCZOS)
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=round(size * 0.225), fill=255)
    src.putalpha(mask)
    return src


def font(name, px):
    return ImageFont.truetype(os.path.join(FONTS, name), px * S)


def fitted(text, name, px, max_w):
    """The font at `px`, or smaller until `text` fits in `max_w`."""
    while True:
        f = font(name, px)
        if f.getlength(text) <= max_w * S or px <= 24:
            return f
        px -= 2


def card(headline, sub):
    img = sky()
    mid = W * S // 2
    # The app icon with a soft shadow, centred near the top.
    size = 148 * S
    x0, y0 = mid - size // 2, 74 * S
    shadow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([x0, y0 + 10 * S, x0 + size, y0 + size + 10 * S], radius=round(size * 0.225), fill=(4, 20, 40, 110))
    img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(18 * S)))
    img.alpha_composite(icon(size), (x0, y0))
    d = ImageDraw.Draw(img, 'RGBA')  # blends the see-through inks over the sky
    # The headline in the wordmark's italic, a short gold rule, the line under it, the address.
    head = fitted(headline, 'barlow-800-italic-v2.woff', 84, 1060)
    d.text((mid, 330 * S), headline, font=head, fill=(255, 255, 255), anchor='ms')
    d.rounded_rectangle([mid - 46 * S, 356 * S, mid + 46 * S, 363 * S], radius=4 * S, fill=GOLD)
    body = fitted(sub, 'barlow-700-v2.woff', 38, 1040)
    d.text((mid, 428 * S), sub, font=body, fill=(255, 255, 255, 230), anchor='ms')
    d.text((mid, 548 * S), 'getroadwise.app', font=font('barlow-800-italic-v2.woff', 30), fill=(255, 255, 255, 200), anchor='ms')
    return img.resize((W, H), Image.LANCZOS).convert('RGB')


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, (headline, sub) in CARDS.items():
        path = os.path.join(OUT, f'{name}.png')
        card(headline, sub).save(path, optimize=True)
        print(f'wrote {path} ({os.path.getsize(path) // 1024} KB)')


if __name__ == '__main__':
    main()

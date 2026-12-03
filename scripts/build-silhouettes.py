#!/usr/bin/env python3
"""«ظل مين؟» (custom_silhouettes): makes the question/answer pictures and the category entry.

Each Gemini drawing (content/silhouettes_media.json → assets/eight-media) is a coloured object on white.
The question picture is its black shadow (content/media/sil_<key>_q.jpg); the answer is the coloured drawing
(sil_<key>_a.jpg). The category is written into content/eight_categories.json; it stays a draft until every
object has its drawing.   python3 scripts/build-silhouettes.py
"""
import io, json, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
media = json.load(open(os.path.join(ROOT, 'content', 'silhouettes_media.json')))
items = json.load(open(os.path.join(ROOT, 'content', 'silhouettes.json')))
OUT = os.path.join(ROOT, 'content', 'media')

def save(im, name):
    for q in (82, 74, 66, 58, 50):
        b = io.BytesIO(); im.save(b, 'JPEG', quality=q, optimize=True)
        if b.tell() < 46000: break
    open(os.path.join(OUT, name + '.jpg'), 'wb').write(b.getvalue())

def shadow(im):
    a = np.asarray(im.convert('RGB')).astype(int)
    bg = np.median(np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]]), axis=0)
    mask = Image.fromarray(((np.abs(a - bg).sum(2) > 60) * 255).astype('uint8'))
    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))  # close small gaps
    # White parts inside the object (shine, a white body) are not background: only what the border reaches is.
    outside = mask.point(lambda v: 0 if v else 100)
    ImageDraw.floodfill(outside, (0, 0), 255)
    mask = outside.point(lambda v: 0 if v == 255 else 255)
    out = Image.new('RGB', im.size, (247, 242, 230))
    out.paste((28, 24, 36), mask=mask)
    return out

qs, missing = [], []
for pts, key, ans, wrong, hint, _p in items:
    if key not in media:
        missing.append(ans); continue
    im = Image.open(os.path.join(ROOT, 'assets', media[key].lstrip('/'))).convert('RGB').resize((560, 560), Image.LANCZOS)
    save(shadow(im), 'sil_%s_q' % key)
    save(im, 'sil_%s_a' % key)
    qs.append({'points': int(pts), 'q': 'ظل مين؟ 👀 وش الشيء اللي هذا ظله؟', 'a': ans, 'hint': hint,
               'qm': 'sil_%s_q' % key, 'am': 'sil_%s_a' % key})
cats_path = os.path.join(ROOT, 'content', 'eight_categories.json')
cats = [c for c in json.load(open(cats_path)) if c['slug'] != 'custom_silhouettes']
cats.append({'slug': 'custom_silhouettes', 'name': 'ظل مين؟', 'icon': '👤', 'group': 'صور وتخمين', 'poster': 'cars',
             'posterMedia': 'poster_custom_silhouettes', 'draft': bool(missing),
             'description': 'يطلع لك ظل أسود لحيوان أو شيء معروف… تعرفه من شكله بس؟',
             'questions': sorted(qs, key=lambda q: q['points'])})
json.dump(cats, open(cats_path, 'w'), ensure_ascii=False, indent=1)
print('silhouettes:', len(qs), '| waiting for drawings:', '، '.join(missing) or '-')

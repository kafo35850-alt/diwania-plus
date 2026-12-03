#!/usr/bin/env python3
"""«ظل مين؟» (custom_silhouettes): makes the question/answer pictures and the category entry.

Each Gemini drawing (content/silhouettes_media.json → assets/eight-media) is a coloured object on white.
The question picture is its black shadow (content/media/sil_<key>_q.jpg); the answer is the coloured drawing
(sil_<key>_a.jpg). The category is written into content/eight_categories.json; it stays a draft until every
level has 6 drawings.   python3 scripts/build-silhouettes.py
"""
import io, json, os
import numpy as np
from scipy import ndimage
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

FILL_ALL = {'iron', 'airplane', 'oryx', 'panda', 'dhow'}  # white parts of the body itself, not holes

def object_mask(im, key):
    a = np.asarray(im.convert('RGB')).astype(int)
    bg = np.median(np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]]), axis=0)
    mask = Image.fromarray(((np.abs(a - bg).sum(2) > 60) * 255).astype('uint8'))
    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))  # close small gaps
    # What the border reaches is background. Enclosed gaps stay open when they are big (scissor handles,
    # wheels, the dallah handle) and are filled when small (shine, details drawn in white).
    m = np.asarray(mask) > 0
    labels, n = ndimage.label(~m)
    sizes = ndimage.sum(np.ones_like(labels), labels, range(n + 1))
    edge = set(np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]])))
    limit = float('inf') if key in FILL_ALL else m.size * 0.004
    keep_open = np.array([bool(i in edge or (i and sizes[i] >= limit)) for i in range(n + 1)], dtype=bool)
    w = np.where(m | ~keep_open[labels], 1, 0)
    return Image.fromarray(((w == 1) * 255).astype('uint8'))

def frame(im, mask, size=560):
    """Square crop around the object with a little space, so small drawings fill the picture."""
    x0, y0, x1, y1 = mask.getbbox()
    side = int(max(x1 - x0, y1 - y0) * 1.18)
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    box = (cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side)
    return [_paste(i, box, fill).resize((size, size), Image.LANCZOS)
            for i, fill in ((im, (255, 255, 255)), (mask, 0))]

def _paste(i, box, fill):
    out = Image.new(i.mode, (box[2] - box[0], box[3] - box[1]), fill)
    out.paste(i, (-box[0], -box[1]))
    return out

def shadow(mask):
    out = Image.new('RGB', mask.size, (247, 242, 230))
    out.paste((28, 24, 36), mask=mask.point(lambda v: 255 if v > 127 else 0))
    return out

qs, missing = [], []
for pts, key, ans, wrong, hint, _p in items:
    if key not in media:
        missing.append(ans); continue
    im = Image.open(os.path.join(ROOT, 'assets', media[key].lstrip('/'))).convert('RGB')
    im, mask = frame(im, object_mask(im, key))
    save(shadow(mask), 'sil_%s_q' % key)
    save(im, 'sil_%s_a' % key)
    qs.append({'points': int(pts), 'q': 'ظل مين؟ 👀 وش الشيء اللي هذا ظله؟', 'a': ans, 'hint': hint,
               'qm': 'sil_%s_q' % key, 'am': 'sil_%s_a' % key})
cats_path = os.path.join(ROOT, 'content', 'eight_categories.json')
cats = [c for c in json.load(open(cats_path)) if c['slug'] != 'custom_silhouettes']
cats.append({'slug': 'custom_silhouettes', 'name': 'ظل مين؟', 'icon': '👤', 'group': 'صور وتخمين', 'poster': 'cars',
             'posterMedia': 'poster_custom_silhouettes',
             # Hidden only while a level has fewer than 6 drawings; objects still waiting for theirs are simply left out.
             'draft': any(sum(q['points'] == p for q in qs) < 6 for p in (200, 400, 600)),
             'description': 'يطلع لك ظل أسود لحيوان أو شيء معروف… تعرفه من شكله بس؟',
             'questions': sorted(qs, key=lambda q: q['points'])})
json.dump(cats, open(cats_path, 'w'), ensure_ascii=False, indent=1)
print('silhouettes:', len(qs), '| waiting for drawings:', '، '.join(missing) or '-')

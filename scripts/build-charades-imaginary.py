#!/usr/bin/env python3
"""«تمثيل الصور الخيالية» (charades_imaginary): builds the category from content/charades_imaginary_scenes.json
and the pictures in content/charades_imaginary_media.json. Scenes without a picture are skipped until it arrives."""
import json, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
media = json.load(open(os.path.join(ROOT, 'content', 'charades_imaginary_media.json')))
Q = '🎭 بدون كلام — امسح كود الـ QR بجوال الممثل فقط، ومثّل الكلمة السرية لفريقك بدون نطق أي حرف أو إصدار صوت!'
qs, missing = [], []
for pts, key, ans, info, hint, _prompt in json.load(open(os.path.join(ROOT, 'content', 'charades_imaginary_scenes.json'))):
    if key not in media:
        missing.append(ans); continue
    qs.append({'points': int(pts), 'q': Q, 'a': ans, 'info': info, 'options': [], 'hint': hint,
               'isCharades': True, 'qrPayload': ans, 'img': media[key]})
path = os.path.join(ROOT, 'games', 'eight.html')
html = open(path).read()
blob = json.dumps(qs, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
html, c = re.subn(r'(<script type="application/json" id="m8_cat_charades_imaginary">)[\s\S]*?(</script>)',
                  lambda m: m.group(1) + blob + m.group(2), html, count=1)
assert c == 1
open(path, 'w').write(html)
print('scenes:', len(qs), '| waiting for pictures:', '، '.join(missing) or '-')

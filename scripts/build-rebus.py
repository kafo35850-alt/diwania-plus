#!/usr/bin/env python3
"""Picture challenge (rebus_general): builds the category from content/rebus_words.json.

  python3 scripts/build-rebus.py [folder-with-new-crops]

New crops (<key>.webp) are copied into assets/eight-media under a 20-hex name and recorded in
content/rebus_media.json (key -> file). Questions whose pictures are all present are written into
games/eight.html (m8_cat_rebus_general); the rest are listed as missing.
"""
import hashlib, json, os, re, shutil, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, 'content', 'rebus_media.json')
media = json.load(open(MEDIA)) if os.path.exists(MEDIA) else {}
if len(sys.argv) > 1:
    for f in sorted(os.listdir(sys.argv[1])):
        if not f.endswith('.webp'):
            continue
        b = open(os.path.join(sys.argv[1], f), 'rb').read()
        name = hashlib.sha1(b).hexdigest()[:20] + '.webp'
        shutil.copyfile(os.path.join(sys.argv[1], f), os.path.join(ROOT, 'assets', 'eight-media', name))
        media[f[:-5]] = name
    json.dump(media, open(MEDIA, 'w'), ensure_ascii=False, indent=1, sort_keys=True)
words = json.load(open(os.path.join(ROOT, 'content', 'rebus_words.json')))
qs, missing, n = [], [], {}
for pts, ans, keys, labels, hint, wrong in words:
    if any(k not in media for k in keys):
        missing.append(ans + ' (' + ', '.join(k for k in keys if k not in media) + ')')
        continue
    n[pts] = n.get(pts, 0) + 1
    uid = 'rebus_general_v2_%s_%d' % (pts, n[pts])
    qs.append({'uid': uid, 'points': int(pts),
               'q': ('وش الكلمة؟ كل صورة تعطيك اسمها أو جزء منه بس… اجمعهم (من اليمين لليسار) 🤔' if pts == '600'
                     else 'وش الكلمة اللي تطلع لك إذا جمعت اسم الصورة الأولى مع الثانية؟ (من اليمين لليسار)'),
               'a': ans, 'info': ' + '.join(labels) + ' = ' + ans + ' — ' + hint + '.', 'hint': hint,
               'options': [ans] + wrong,
               'rebus': {'pics': [{'id': uid + '_p%d' % (i + 1), 'label': l, 'src': '/eight-media/' + media[k]}
                                  for i, (k, l) in enumerate(zip(keys, labels))]}})
path = os.path.join(ROOT, 'games', 'eight.html')
html = open(path).read()
blob = json.dumps(qs, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
html, c = re.subn(r'(<script type="application/json" id="m8_cat_rebus_general">)[\s\S]*?(</script>)',
                  lambda m: m.group(1) + blob + m.group(2), html, count=1)
assert c == 1
open(path, 'w').write(html)
print('questions:', len(qs), n)
print('missing pictures:', len(missing), '\n  ' + '\n  '.join(missing) if missing else '')

#!/usr/bin/env python3
"""«تحدي الصور الخيالية» (imagine_scenes): builds the category from content/imagine_scenes.json.

  python3 scripts/build-imagine.py [folder-with-new-crops]

New crops (<key>.webp) go into assets/eight-media under a 20-hex name, recorded in content/imagine_media.json.
Only scenes with a picture are written into games/eight.html (m8_cat_imagine_scenes).
"""
import hashlib, json, os, re, shutil, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, 'content', 'imagine_media.json')
SRC = os.path.join(ROOT, 'content', 'eight_media_sources.json')
media = json.load(open(MEDIA)) if os.path.exists(MEDIA) else {}
if len(sys.argv) > 1:
    sources = json.load(open(SRC))
    for f in sorted(os.listdir(sys.argv[1])):
        if f.endswith('.webp'):
            b = open(os.path.join(sys.argv[1], f), 'rb').read()
            name = hashlib.sha1(b).hexdigest()[:20] + '.webp'
            shutil.copyfile(os.path.join(sys.argv[1], f), os.path.join(ROOT, 'assets', 'eight-media', name))
            media[f[:-5]] = name
            sources[name] = 'رسم Gemini بطلب صاحب المشروع (الصور الخيالية: %s)' % f[:-5]
    json.dump(media, open(MEDIA, 'w'), ensure_ascii=False, indent=1, sort_keys=True)
    json.dump(sources, open(SRC, 'w'), ensure_ascii=False, indent=2)
qs, missing = [], []
for pts, key, ans, _prompt, hint, wrong in json.load(open(os.path.join(ROOT, 'content', 'imagine_scenes.json'))):
    if key not in media:
        missing.append(ans)
        continue
    qs.append({'uid': 'imagine_scenes_v2_' + key, 'points': int(pts),
               'q': '🖼️ المشرح يشوف الصورة ويشرحها أو يمثّلها لفريقه بدون ما ينطق الجواب، والفريق يخمّن قبل ما يخلص الوقت!',
               'a': ans, 'info': ans + '.', 'hint': hint, 'options': [ans] + wrong, 'fantasy': True, 'timer': 30,
               'img': '/eight-media/' + media[key]})
if missing:
    print('missing pictures:', len(missing), '— category left as it is:', '، '.join(missing))
    sys.exit(0)
path = os.path.join(ROOT, 'games', 'eight.html')
html = open(path).read()
blob = json.dumps(qs, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
html, c = re.subn(r'(<script type="application/json" id="m8_cat_imagine_scenes">)[\s\S]*?(</script>)',
                  lambda m: m.group(1) + blob + m.group(2), html, count=1)
assert c == 1
open(path, 'w').write(html)
print('scenes:', len(qs))

# Builds the «ركّز» Eight category from content/focus_clips.json + scripts/focus/questions.py into worker/src/seed.json.
import json, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from questions import Q
SLUG = 'focus_watch'
clips = {c['id']: c for c in json.load(open('content/focus_clips.json'))}
items = []
for cid, qs in Q.items():
    c = clips[cid]
    for (q, a, f), pts in zip(qs, (200, 400, 600)):
        it = {'uid': f'{SLUG}_{cid}_{pts}', 'q': q, 'a': a, 'points': pts,
              'qm': {'t': 'youtube', 'u': c['url']}, 'watchFirst': True,
              'info': f"المقطع: {c['title']} · {c['channel']}"}
        if f is not None:
            it['am'] = {'t': 'image', 'u': f'/focus-frames/{cid}_{f}.webp'}
        items.append(it)
seed = json.load(open('worker/src/seed.json'))
cat = {'id': 'cat_' + SLUG, 'slug': SLUG, 'name': 'ركّز 👀', 'macro_group': 'فئات الديوانية', 'sub_group': 'تحدي الصور',
       'description': 'يشتغل مقطع والسؤال مخفي. ركّزوا في كل تفصيلة، وبعد ما يخلص ينسأل عن شي صار فيه. كل ما زادت النقاط صار السؤال عن شي ما أحد انتبه له.',
       'icon': '👀', 'sort_order': 0, 'is_visible': 1, 'item_count': len(items)}
seed['categories'] = [c for c in seed['categories'] if c['slug'] != SLUG]
seed['categories'].insert(0, cat)
seed['catQuestionsOverrides'][SLUG] = items
json.dump(seed, open('worker/src/seed.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print(len(items), 'questions,', sum('am' in i for i in items), 'with answer frame')

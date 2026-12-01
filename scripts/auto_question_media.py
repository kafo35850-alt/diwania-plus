#!/usr/bin/env python3
"""Question pictures for the new «ديوانية الثمانية» questions, picked automatically from Arabic Wikipedia — strictly.

For each new question (worker/src/eight_more_questions.json) that still has no question picture:
  1. Search Arabic Wikipedia with the question text.
  2. Keep only articles whose exact name is written inside the question itself (a club, player, country,
     series, film, game, company, landmark… the question is talking about).
  3. Drop any article that is the answer, or whose name shares a word with the answer (also after following
     redirects, so a nickname like «فنان العرب» that leads to the answer's own article is dropped).
  4. Drop names that appear in too many questions (too general, e.g. «كرة القدم»), disambiguation pages and
     articles without a free picture.
  5. The longest (most specific) remaining name wins. One picture is used for at most 3 questions.
Religious categories, letter hives, charades, picture challenges, «احلى نصيب» and «سيارات» are never touched.

  python3 scripts/auto_question_media.py --limit 300     # try a sample
  python3 scripts/auto_question_media.py                 # everything still missing (continues where it stopped)

Writes worker/src/eight_question_auto.json (read by worker/src/eight-question-auto.js), new files in
assets/eight-media/, their sources in content/eight_media_sources.json and reports/eight-question-auto.csv.
"""
import csv, json, os, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from auto_answer_media import api, norm, words, fingerprint, save_image, RELIGIOUS, ROOT

OUT = os.path.join(ROOT, 'worker', 'src', 'eight_question_auto.json')
CACHE = os.path.join(ROOT, 'reports', 'eight-question-auto-search.json')
SOURCES = os.path.join(ROOT, 'content', 'eight_media_sources.json')
REPORT = os.path.join(ROOT, 'reports', 'eight-question-auto.csv')
MORE = os.path.join(ROOT, 'worker', 'src', 'eight_more_questions.json')
COVER = os.path.join(ROOT, 'worker', 'src', 'eight_question_media.json')
NAMES = os.path.join(ROOT, 'content', 'eight_category_names.json')
SKIP_SLUG = re.compile(r'honeycomb|charades|rebus|logo|custom_1795086658817|custom_cars|quran|islam|sahab|seerah|prophet')
SKIP_NAME = re.compile(r'حروف|خلية|بدون كلام|تحدي الصور|احلى نصيب|أحلى نصيب|سيارات|ترتيب|رتّب|معكوسة')
MAX_USES = 3
TOO_COMMON = 25


def search(q):
    text = re.sub(r'^حرف \([^)]*\):\s*', '', q)
    text = re.sub(r'[«»"؟?!،,:()\[\]]', ' ', text)
    d = api({'action': 'query', 'list': 'search', 'srsearch': text[:250], 'srlimit': '8', 'srnamespace': '0',
             'srprop': ''})
    time.sleep(1)
    return [h['title'] for h in d.get('query', {}).get('search', [])]


def base(title):
    return re.sub(r'\s*\([^)]*\)\s*$', '', title).strip()


def in_question(title, q):
    t = norm(base(title))
    if len(t) < 3 or not (words(t) or re.search(r'[a-z]{3}', t)):
        return False
    return (' ' + t + ' ') in (' ' + norm(q) + ' ')


def overlaps_answer(title, a):
    ta, aa = norm(base(title)), norm(a)
    if not ta or not aa:
        return False
    if ta in aa or aa in ta:
        return True
    return bool(words(ta) & words(aa))


def pages_for(titles):
    """title -> page (after redirects) with thumbnail/pageimage/pageprops."""
    found = {}
    titles = list(titles)
    for i in range(0, len(titles), 40):
        part = titles[i:i + 40]
        d = api({'action': 'query', 'redirects': '1', 'titles': '|'.join(part), 'prop': 'pageimages|pageprops',
                 'pilicense': 'free', 'piprop': 'thumbnail|name', 'pithumbsize': '800',
                 'ppprop': 'disambiguation'})
        q = d.get('query', {})
        back = {}
        for m in q.get('normalized', []) + q.get('redirects', []):
            back.setdefault(m['to'], []).append(m['from'])
        for p in q.get('pages', []):
            if p.get('missing') or p.get('invalid'):
                continue
            origin = {p['title']}
            for t in list(origin) + back.get(p['title'], []):
                origin.add(t)
                origin.update(back.get(t, []))
            for t in origin:
                found[t] = p
        time.sleep(2)
    return found


def main():
    limit = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else 10 ** 9
    names = json.load(open(NAMES))
    cover = json.load(open(COVER))
    has_q = {x[0] for cards in cover['questions'].values() for x in cards if x[2] is not None}
    out = json.load(open(OUT)) if os.path.exists(OUT) else {'items': {}}
    done = {uid for s in out['items'].values() for uid in s}
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    sources = json.load(open(SOURCES))
    rows = []
    for slug, qs in json.load(open(MORE)).items():
        cat = names.get(slug, '')
        if SKIP_SLUG.search(slug) or SKIP_NAME.search(cat) or RELIGIOUS.search(cat):
            continue
        for q in qs:
            if q['uid'] in has_q or q['uid'] in done:
                continue
            rows.append({'slug': slug, 'uid': q['uid'], 'q': q['q'], 'a': str(q['a'])})
    rows = rows[:limit]
    print('questions to check:', len(rows), flush=True)

    # 1) search (cached, so a stopped run continues where it was)
    for n, r in enumerate(rows, 1):
        if r['uid'] not in cache:
            try:
                cache[r['uid']] = search(r['q'])
            except SystemExit:
                break
            if n % 10 == 0:
                json.dump(cache, open(CACHE, 'w'), ensure_ascii=False)
                print('searched', n, 'of', len(rows), flush=True)
    json.dump(cache, open(CACHE, 'w'), ensure_ascii=False)

    # 2) candidate names written in the question, not the answer
    cand = {}
    for r in rows:
        cs = [t for t in cache.get(r['uid'], []) if in_question(t, r['q']) and not overlaps_answer(t, r['a'])]
        cand[r['uid']] = cs
    freq = {}
    for r in rows:
        for t in set(norm(base(x)) for x in cand[r['uid']]):
            freq[t] = freq.get(t, 0) + 1
    all_titles = sorted({t for cs in cand.values() for t in cs})
    print('candidate articles:', len(all_titles), flush=True)
    pages = pages_for(all_titles)

    uses = {}
    for cards in out['items'].values():
        for v in cards.values():
            uses[v[1]] = uses.get(v[1], 0) + 1
    by_page = {}
    report = []
    added = 0
    for r in rows:
        why = 'ما فيه اسم من السؤال في ويكيبيديا'
        picked = None
        for t in sorted(cand[r['uid']], key=lambda x: -len(base(x))):
            p = pages.get(t)
            if not p:
                continue
            if freq.get(norm(base(t)), 0) > TOO_COMMON:
                why = 'الاسم عام جداً'
                continue
            if 'disambiguation' in p.get('pageprops', {}):
                continue
            if overlaps_answer(p['title'], r['a']):
                why = 'المقالة هي الجواب'
                continue
            if not p.get('thumbnail') or not p.get('pageimage'):
                why = 'المقالة ما فيها صورة حرة'
                continue
            u = by_page.get(p['title'])
            if u and uses.get(u, 0) >= MAX_USES:
                why = 'الصورة مستخدمة 3 مرات'
                continue
            picked = (t, p)
            break
        if not picked:
            report.append([r['slug'], r['uid'], r['q'], r['a'], '', why])
            continue
        t, p = picked
        u = by_page.get(p['title'])
        if not u:
            try:
                u = save_image(p['thumbnail']['source'])
            except Exception:
                report.append([r['slug'], r['uid'], r['q'], r['a'], p['title'], 'تعذر تحميل الصورة'])
                continue
            by_page[p['title']] = u
            sources[u] = 'https://commons.wikimedia.org/wiki/File:' + p['pageimage'].replace(' ', '_')
        uses[u] = uses.get(u, 0) + 1
        out['items'].setdefault(r['slug'], {})[r['uid']] = [fingerprint(r['q'], r['a']), u, p['title']]
        report.append([r['slug'], r['uid'], r['q'], r['a'], p['title'], 'انضافت ✅'])
        added += 1
        if added % 25 == 0:
            json.dump(out, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
            json.dump(sources, open(SOURCES, 'w'), ensure_ascii=False, indent=2)
            print('pictures added:', added, flush=True)
    json.dump(out, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
    json.dump(sources, open(SOURCES, 'w'), ensure_ascii=False, indent=2)
    with open(REPORT, 'a' if os.path.exists(REPORT) else 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        if f.tell() == 0:
            w.writerow(['معرف الفئة', 'معرف السؤال', 'السؤال', 'الإجابة', 'مقالة ويكيبيديا', 'النتيجة'])
        w.writerows(report)
    print('done: added', added, 'question pictures', flush=True)


if __name__ == '__main__':
    main()

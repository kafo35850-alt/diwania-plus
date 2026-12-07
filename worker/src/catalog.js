import { creatorRate } from './creator.js';
import { mediaLimits } from './media.js';
import { getSettings, publicSettings } from './settings.js';
// Admin-editable catalog documents. Anything the owner has not edited yet
// falls back to the defaults bundled in seed.json.
import SEED from './seed.json';
import CAT_POSTERS from './cat_posters.json';
import EIGHT_EXPANSION from './eight_expansion.json';
import EIGHT_QUESTION_REVIEW from './eight_question_review.json';
import EIGHT_QUESTION_QUALITY from './eight_question_quality.json';
import EIGHT_POSTER_CATEGORIES from './eight_poster_categories.json';
import EIGHT_CATEGORIES_60_203 from './eight_categories_60_203.json';
import EIGHT_CATEGORY_GUIDE from './eight_category_guide.json';
import EIGHT_MEDIA_REFRESH from './eight_media_refresh.json';
// Redrawn posters that replace an older picture, wherever it was stored.
import POSTER_OVERRIDES from './poster_overrides.json';
// Renamed categories: the new name/description win over a copy saved earlier in the database.
import CATEGORY_TEXT_OVERRIDES from './category_text_overrides.json';
import { addShippedQuestionMedia } from './eight-question-media.js';
import { addAutoAnswerMedia } from './eight-answer-auto.js';
import { addAutoQuestionMedia } from './eight-question-auto.js';
import EIGHT_MORE from './eight_more_questions.json';
import EIGHT_FIXES from './eight_question_fixes.json';
import { HttpError, nowIso } from './util.js';
import { gatewayConfigured } from './payments.js';
import { eightRawQuestions } from './games.js';

export const DOC_KEYS = ['games', 'packages', 'categories', 'game_content', 'suggestions', 'catQuestionsOverrides'];

const EIGHT_QUESTIONS_PREFIX = 'eight_questions:';
const expandedDefaults = new Map();
export const EIGHT_CATEGORY_MERGES = { custom_1795179696757: 'quran_kareem', ...EIGHT_CATEGORY_GUIDE.merges };
const mergedTargets = new Set(Object.values(EIGHT_CATEGORY_MERGES));
const MEDIA_REFRESH_VERSION = 1;
const categoryRefresh = new Map(Object.entries(EIGHT_MEDIA_REFRESH).map(([slug, { category }]) => [slug, category]));
const shippedEightCategories = [...EIGHT_POSTER_CATEGORIES, ...EIGHT_CATEGORIES_60_203];
const shippedEightMetadata = new Map(shippedEightCategories.map(({ questions, ...category }) => [category.slug, category]));
for (const [slug, category] of categoryRefresh) {
  if (category?.id && !shippedEightMetadata.has(slug)) shippedEightMetadata.set(slug, { slug, ...category });
}
function refreshEightCategory(category) {
  if (Object.hasOwn(POSTER_OVERRIDES, category.slug)) category = { ...category, poster: POSTER_OVERRIDES[category.slug] };
  if (Object.hasOwn(CATEGORY_TEXT_OVERRIDES, category.slug)) category = { ...category, ...CATEGORY_TEXT_OVERRIDES[category.slug] };
  const updated = categoryRefresh.get(category.slug);
  if (!updated) return category;
  const { name, description, isCharades } = updated;
  return {
    ...category,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(isCharades ? { isCharades } : {})
  };
}
export const EIGHT_STADIUM_CATEGORIES = new Set(['world_stadiums_photo', 'arab_stadiums_photo']);
export const EIGHT_POSTERS = {
  ...CAT_POSTERS,
  ...Object.fromEntries([...shippedEightMetadata].filter(([, category]) => category.poster).map(([slug, category]) => [slug, category.poster])),
  ...Object.fromEntries(Object.entries(EIGHT_EXPANSION)
    .filter(([, bundle]) => bundle.poster)
    .map(([slug, bundle]) => [slug, bundle.poster])),
  ...EIGHT_CATEGORY_GUIDE.posters,
  ...POSTER_OVERRIDES
};

export async function getDoc(env, key) {
  if (key === 'catQuestionsOverrides') return getEightQuestions(env);
  const row = await env.DB.prepare('SELECT json FROM docs WHERE key = ?').bind(key).first();
  if (row) {
    const stored = JSON.parse(row.json);
    // Games shipped in a later release appear even if the owner already edited the game list.
    if (key === 'games' && Array.isArray(stored)) {
      const slugs = new Set(stored.map((g) => g.slug));
      for (const g of SEED.games) if (!slugs.has(g.slug)) stored.push(structuredClone(g));
    }
    // Ready-made categories shipped later appear even if the owner already edited the category list…
    if (key === 'categories' && Array.isArray(stored)) {
      const slugs = new Set(stored.map((c) => c.slug));
      const fresh = SEED.categories.filter((c) => !slugs.has(c.slug)).map((c) => structuredClone(c));
      if (fresh.length) stored.unshift(...fresh);
      const known = new Set(stored.map((category) => category.slug));
      stored.push(...[...shippedEightMetadata.values()].filter((category) => !known.has(category.slug)).map((category) => structuredClone(category)));
    }
    if (key === 'categories' && Array.isArray(stored)) {
      for (const c of stored) {
        const fresh = SEED.catQuestionsOverrides && SEED.catQuestionsOverrides[c.slug];
        if (fresh && (c.item_count || 0) < fresh.length) c.item_count = fresh.length;
        const shipped = SEED.categories.find((s) => s.slug === c.slug);
        const shippedCategory = shippedEightMetadata.get(c.slug);
        if (shippedCategory) {
          if (!c.poster) c.poster = shippedCategory.poster;
          if (!c.item_count) c.item_count = shippedCategory.item_count;
          if (shippedCategory.isCharades) c.isCharades = true;
          if (shippedCategory.isLetterHoneycomb) c.isLetterHoneycomb = true;
        }
        if (shipped && shipped.poster && String(c.poster || '').startsWith('/cat-posters/') && c.poster !== shipped.poster) c.poster = shipped.poster;
        if (shipped && c.slug === 'rebus_football') {
          const { name, description, icon, poster, item_count } = shipped;
          Object.assign(c, { name, description, icon, poster, item_count });
        } else if (shipped && EIGHT_STADIUM_CATEGORIES.has(c.slug)) {
          c.item_count = Math.max(c.item_count || 0, shipped.item_count);
        }
        if (!c.poster && Object.hasOwn(EIGHT_CATEGORY_GUIDE.posters, c.slug)) c.poster = EIGHT_CATEGORY_GUIDE.posters[c.slug];
      }
    }
    return key === 'categories' && Array.isArray(stored) ? stored.map(refreshEightCategory) : stored;
  }
  if (key === 'categories') {
    const slugs = new Set(SEED.categories.map((category) => category.slug));
    const categories = structuredClone([...SEED.categories, ...[...shippedEightMetadata.values()].filter((category) => !slugs.has(category.slug))]);
    for (const c of categories) {
      if (!c.poster && Object.hasOwn(EIGHT_CATEGORY_GUIDE.posters, c.slug)) c.poster = EIGHT_CATEGORY_GUIDE.posters[c.slug];
    }
    return categories.map(refreshEightCategory);
  }
  return structuredClone(SEED[key]);
}

function readEightQuestionRows(env) {
  return env.DB.batch([
    env.DB.prepare("SELECT json FROM docs WHERE key = 'catQuestionsOverrides'"),
    env.DB.prepare("SELECT key, json FROM docs WHERE key GLOB 'eight_questions:*'")
  ]);
}

// The game page needs every Eight question (~15k cards). Building them takes a lot of memory, and the
// worker is close to its 128 MB limit, so the built list is kept as one escaped JSON string and reused
// until the owner's saved questions change. Read-only: callers get a string, never the shared object.
let eightJsonCache = null;
export async function getEightQuestionsScriptJson(env) {
  const [legacy, saved] = await readEightQuestionRows(env);
  let digest = 2166136261;
  const mix = (text) => {
    text = String(text || '');
    for (let i = 0; i < text.length; i++) digest = Math.imul(digest ^ text.charCodeAt(i), 16777619);
    digest = Math.imul(digest ^ 0xff, 16777619);
  };
  mix(legacy.results[0]?.json);
  for (const row of saved.results) { mix(row.key); mix(row.json); }
  const key = (digest >>> 0) + ':' + saved.results.length;
  if (eightJsonCache?.key === key) return eightJsonCache;
  eightJsonCache = null;
  const questions = await getEightQuestions(env, [legacy, saved]);
  const counts = Object.create(null);
  for (const [slug, list] of Object.entries(questions)) counts[slug] = Array.isArray(list) ? list.length : 0;
  // Built one category at a time, remembering where each list sits, so one category can be read back alone.
  const escape = (text) => text.replace(/[<\u2028\u2029]/g, (c) => c === '<' ? '\\u003c' : c === '\u2028' ? '\\u2028' : '\\u2029');
  const parts = [];
  const offsets = Object.create(null);
  let pos = 1;
  for (const [slug, list] of Object.entries(questions)) {
    const value = JSON.stringify(list);
    if (value === undefined) continue;
    const head = escape(JSON.stringify(slug)) + ':';
    const body = escape(value);
    if (parts.length) pos += 1;
    offsets[slug] = [pos + head.length, pos + head.length + body.length];
    parts.push(head + body);
    pos += head.length + body.length;
  }
  eightJsonCache = { key, json: '{' + parts.join(',') + '}', counts, offsets };
  return eightJsonCache;
}

// One Eight category's questions (a fresh copy the caller may change), or null when it has none saved or shipped.
export async function getEightCategoryList(env, slug) {
  const cache = await getEightQuestionsScriptJson(env);
  const at = cache.offsets[slug];
  const list = at ? JSON.parse(cache.json.slice(at[0], at[1])) : null;
  return Array.isArray(list) ? list : null;
}

async function getEightQuestions(env, rows) {
  const [legacy, saved] = rows || await readEightQuestionRows(env);
  const stored = Object.assign(Object.create(null), JSON.parse(legacy.results[0]?.json || '{}'));
  // New writes are scoped to one category. An empty saved list also masks a legacy list.
  const savedAfterExpansion = new Set();
  const savedAfterMerge = new Set();
  const savedAfterMediaRefresh = new Set();
  // Question ids the owner deleted, so later question batches do not bring them back.
  const deletedBySlug = new Map();
  for (const row of saved.results) {
    const slug = row.key.slice(EIGHT_QUESTIONS_PREFIX.length);
    const value = JSON.parse(row.json);
    if (Array.isArray(value?.questions)) {
      stored[slug] = value.questions;
      if (value.includesDriveExpansion === true) savedAfterExpansion.add(slug);
      if (value.includesCategoryMerge === true) savedAfterMerge.add(slug);
      if (value.mediaRefreshVersion === MEDIA_REFRESH_VERSION) savedAfterMediaRefresh.add(slug);
      if (Array.isArray(value.deleted) && value.deleted.length) deletedBySlug.set(slug, new Set(value.deleted));
    } else {
      stored[slug] = value;
    }
  }
  const databaseSlugs = new Set(Object.keys(stored));
  for (const { slug, questions } of shippedEightCategories) {
    if (!(slug in stored) && questions.length) stored[slug] = structuredClone(questions);
  }
  for (const [slug, list] of Object.entries(SEED.catQuestionsOverrides || {})) {
    if (!(slug in stored) || (!savedAfterExpansion.has(slug) && isUntouchedOlderSeed(slug, stored[slug], list))) {
      stored[slug] = structuredClone(list);
      continue;
    }
    if (savedAfterExpansion.has(slug) || !Array.isArray(stored[slug])) continue;
    const shipped = new Map(list.map((q) => [q.q + '\u0000' + q.a, q]));
    for (const q of stored[slug]) {
      const original = q && shipped.get(q.q + '\u0000' + q.a);
      if (!original) continue;
      if (!q.qm && original.qm) q.qm = structuredClone(original.qm);
      if (!q.am && original.am) q.am = structuredClone(original.am);
    }
  }
  if (Array.isArray(stored.charades_general)) {
    // Replace old built-in scenes in saved copies of the general category.
    // Keep administrator-authored questions and answers.
    const general = eightRawQuestions('charades_general').slice(12);
    const moved = eightRawQuestions('charades_imaginary').slice(4);
    const replacements = new Map(general.map((q, i) => [q.uid, { question: q, oldAnswer: moved[i].a }]));
    stored.charades_general = stored.charades_general.map((q) => {
      const replacement = replacements.get(q?.uid);
      return replacement && q.a === replacement.oldAnswer ? replacement.question : q;
    });
  }
  for (const [slug, bundle] of Object.entries(EIGHT_EXPANSION)) {
    if (savedAfterExpansion.has(slug)) continue;
    if (!databaseSlugs.has(slug) && expandedDefaults.has(slug)) {
      stored[slug] = structuredClone(expandedDefaults.get(slug));
      continue;
    }
    const hasSavedList = Array.isArray(stored[slug]);
    const questions = hasSavedList ? stored[slug] : eightRawQuestions(slug);
    if (!questions.length && (hasSavedList || !EIGHT_STADIUM_CATEGORIES.has(slug))) continue;
    const expanded = includeEightExpansion(slug, questions, bundle);
    if (!databaseSlugs.has(slug)) expandedDefaults.set(slug, structuredClone(expanded));
    stored[slug] = expanded;
  }
  const stadiumRoutes = EIGHT_EXPANSION.rebus_football.stadiumRoutes;
  if (Array.isArray(stored.rebus_football)) {
    const savedCups = [];
    for (const q of stored.rebus_football) {
      if (!Object.hasOwn(stadiumRoutes, q?.uid)) {
        savedCups.push(q);
        continue;
      }
      const target = stadiumRoutes[q.uid];
      const destination = stored[target] ||= [];
      const shipped = EIGHT_EXPANSION[target].questions.find(card => card.uid === q.uid);
      const moved = shipped && q.q === 'ما اسم هذا الملعب الشهير؟' ? { ...q, q: shipped.q, a: shipped.a } : q;
      const index = destination.findIndex(card => card?.uid === q.uid);
      if (index < 0) destination.push(moved);
      else if (!databaseSlugs.has(target)) destination[index] = moved;
    }
    const shippedCups = eightRawQuestions('rebus_football');
    const ids = new Set(savedCups.map(q => q?.uid));
    stored.rebus_football = savedCups.concat(shippedCups.filter(q => !ids.has(q.uid)));
  }
  // Stadium cards moved in this release also belong in previously saved destination lists.
  for (const slug of EIGHT_STADIUM_CATEGORIES) {
    if (!savedAfterExpansion.has(slug) || !Array.isArray(stored[slug])) continue;
    const moved = EIGHT_EXPANSION[slug].questions.filter(q => stadiumRoutes[q.uid] === slug);
    stored[slug] = includeEightExpansion(slug, stored[slug], { questions: moved });
  }
  if (databaseSlugs.has('custom_photo_closeup') && Array.isArray(stored.custom_photo_closeup)) {
    const closeups = new Map(SEED.catQuestionsOverrides.custom_photo_closeup.map(q => [q.uid, q]));
    stored.custom_photo_closeup = stored.custom_photo_closeup.map(q => {
      const fresh = closeups.get(q?.uid);
      return fresh && q.am?.u === fresh.am?.u
        ? { ...q, qm: fresh.qm, photoFocus: fresh.photoFocus }
        : q;
    });
  }
  applyEightQuestionRevisions(stored, EIGHT_QUESTION_REVIEW);
  applyEightQuestionRevisions(stored, EIGHT_QUESTION_QUALITY);
  for (const [source, target] of Object.entries(EIGHT_CATEGORY_MERGES)) {
    if (savedAfterMerge.has(target) || !stored[source]?.length) continue;
    stored[target] = mergeEightQuestionLists(stored[target] || eightRawQuestions(target), stored[source]);
  }
  for (const [slug, { questions }] of Object.entries(EIGHT_MEDIA_REFRESH)) {
    if (questions && !savedAfterMediaRefresh.has(slug)) stored[slug] = structuredClone(questions);
  }
  // New questions written later (worker/src/eight_more_questions.json): added to each category once, by uid,
  // after the owner's own list, so they reach saved categories too and are never added twice.
  for (const [slug, extra] of Object.entries(EIGHT_MORE)) {
    const list = Array.isArray(stored[slug]) ? stored[slug] : eightRawQuestions(slug);
    const have = new Set([...list.map((q) => q && q.uid), ...(deletedBySlug.get(slug) || [])]);
    const texts = new Set(list.map((q) => q && questionWords(q.q)));
    const add = extra.filter((q) => !have.has(q.uid) && !texts.has(questionWords(q.q)));
    if (add.length) stored[slug] = [...list, ...add];
  }
  addShippedQuestionMedia(stored, eightRawQuestions);
  addAutoAnswerMedia(stored, eightRawQuestions);
  addAutoQuestionMedia(stored, eightRawQuestions);
  // Fact-check fixes for existing questions (worker/src/eight_question_fixes.json), by question id; pictures stay.
  for (const [slug, byUid] of Object.entries(EIGHT_FIXES)) {
    const list = Array.isArray(stored[slug]) ? stored[slug] : eightRawQuestions(slug);
    if (!list.length) continue;
    let changed = false;
    const next = list.filter((q) => !(q && byUid[q.uid] && byUid[q.uid].drop)).map((q) => {
      const fix = q && byUid[q.uid];
      if (!fix) return q;
      changed = true;
      const out = { ...q, ...(fix.q ? { q: fix.q } : {}), ...(fix.a ? { a: fix.a, ...(q.info ? { info: fix.a } : {}) } : {}) };
      // noQm: the question picture gave the answer away, so the question is shown without it.
      if (fix.noQm) { out.qm = null; out.noQm = true; delete out.img; delete out.video; }
      return out;
    });
    if (changed || next.length !== list.length) stored[slug] = next;
  }
  limitSharedQuestionPictures(stored);
  return stored;
}

// One question picture is shown on at most 3 questions (a flag or a poster repeated on a whole category
// gets boring). Kept: questions that point at the picture, and picture questions whose answer shows the same
// picture. The rest go without the picture, by category order, so the result is stable.
const PICTURE_WORDS = /الصور|صورة|بالمقطع|المقطع|الصوت|اسمع|تسمع|شعار|اللقطة|لقطة|المشهد|يظهر|تشوف|الظاهر|المبين|المبيّن|هالـ?\S*|هذا|هذه|هذي/;
function limitSharedQuestionPictures(stored) {
  const seen = new Map();
  for (const [slug, list] of Object.entries(stored)) {
    if (!Array.isArray(list) || !slug || slug.startsWith('rebus')) continue;
    let changed = false;
    const next = list.map((q) => {
      const u = q && q.qm && q.qm.t === 'image' && q.qm.u;
      if (!u || (q.am && q.am.u === u) || PICTURE_WORDS.test(String(q.q || ''))) return q;
      const n = (seen.get(u) || 0) + 1;
      seen.set(u, n);
      if (n <= 3) return q;
      changed = true;
      return { ...q, qm: null };
    });
    if (changed) stored[slug] = next;
  }
}

function applyEightQuestionRevisions(stored, revisions) {
  for (const [slug, review] of Object.entries(revisions)) {
    const questions = Object.hasOwn(stored, slug) ? stored[slug] : eightRawQuestions(slug);
    if (!Array.isArray(questions) || !questions.length) continue;
    stored[slug] = questions.map((card) => {
      const revision = card && Object.hasOwn(review, card.uid) && review[card.uid];
      if (!revision) return card;
      const { before, after } = revision;
      const originalText = card.q === before.q && card.a === before.a;
      const revisedText = card.q === (after.q ?? before.q) && card.a === (after.a ?? before.a);
      if (!originalText && !revisedText) return card;
      const corrected = { ...card };
      for (const [field, value] of Object.entries(after)) {
        if (JSON.stringify(card[field] ?? null) !== JSON.stringify(before[field])) continue;
        if (value === null) delete corrected[field];
        else corrected[field] = structuredClone(value);
      }
      return corrected;
    });
  }
}

function questionWords(text) {
  return String(text || '').normalize('NFKD').toLowerCase()
    .replace(/[\p{M}ـ]/gu, '').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[٠-٩۰-۹]/g, (n) => String(n.charCodeAt(0) & 15))
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function mergeEightQuestionLists(target, source) {
  const key = (q) => [questionWords(q.q), questionWords(q.a)].join('\u0000');
  const infoFields = ['qm', 'am', 'img', 'video', 'photo', 'hint', 'info'];
  const merged = target.slice();
  const indices = new Map(target.map((q, index) => [key(q), index]));
  for (const q of source) {
    const index = indices.get(key(q));
    if (index === undefined) {
      indices.set(key(q), merged.length);
      merged.push(q);
      continue;
    }
    const original = merged[index];
    // A second version with different media is useful as a separate question.
    if (infoFields.slice(0, 5).some((field) => original[field] && q[field] &&
      JSON.stringify(original[field]) !== JSON.stringify(q[field]))) {
      merged.push(q);
      continue;
    }
    merged[index] = { ...original };
    for (const field of infoFields) {
      if (!original[field] && q[field]) merged[index][field] = q[field];
    }
  }
  return merged;
}

function includeEightExpansion(slug, questions, { media = [], questions: additions = [] }) {
  const sources = media.map((source) => ({ ...source, key: questionWords(source.answer) }));
  const withMedia = questions.map((q) => {
    const key = questionWords(q?.a);
    if (!key) return q;
    const exact = sources.filter((source) => source.key === key);
    const matches = exact.length ? exact : sources.filter((source) =>
      source.key.length >= 5 && key.length >= 5 &&
      ((' ' + key + ' ').includes(' ' + source.key + ' ') ||
        (' ' + source.key + ' ').includes(' ' + key + ' ')));
    if (matches.length !== 1) return q;
    const source = matches[0];
    const next = { ...q };
    if (!q.qm && !q.img && !q.video && source.qm) next.qm = { t: 'image', u: source.qm };
    if (!q.am && source.am) next.am = { t: 'image', u: source.am };
    return next;
  });
  const questionKey = slug.startsWith('charades_') ? (q) => questionWords(q?.a) : (q) => questionWords(q?.q);
  const indices = new Map(withMedia.map((q, index) => [questionKey(q), index]));
  const indicesById = new Map(withMedia.map((q, index) => [q?.uid, index]));
  for (const { useCategoryPoster, ...q } of additions) {
    const key = questionKey(q);
    const index = indicesById.get(q.uid) ?? indices.get(key);
    if (index !== undefined) {
      const existing = withMedia[index];
      // A previously saved copy still gets the supplied images if the slot is empty
      // and the question and answer still identify the same card.
      if (questionKey(existing) !== key || questionWords(existing.a) !== questionWords(q.a)) continue;
      withMedia[index] = {
        ...existing,
        ...(!existing.qm && !existing.img && !existing.video && q.qm ? { qm: q.qm } : {}),
        ...(!existing.am && q.am ? { am: q.am } : {})
      };
      continue;
    }
    indices.set(key, withMedia.length);
    indicesById.set(q.uid, withMedia.length);
    withMedia.push(q);
  }
  return withMedia;
}

export function isShippedCategory(slug) {
  return !!(SEED.catQuestionsOverrides && SEED.catQuestionsOverrides[slug]);
}

// True when a saved category still holds only shipped questions, unedited, and fewer than ship now.
function isUntouchedOlderSeed(slug, saved, fresh) {
  if (!Array.isArray(saved) || !saved.length || saved.length >= fresh.length) return false;
  const texts = new Set(fresh.map((q) => q.q + '\u0000' + q.a));
  const uidRe = new RegExp('^' + slug + '_\\d+_\\d+$');
  return saved.every((q) => q && uidRe.test(q.uid || '') && !q.qm && !q.am && texts.has(q.q + '\u0000' + q.a));
}

function prepareDocWrite(env, key, json) {
  return env.DB.prepare(
    'INSERT INTO docs (key, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at'
  ).bind(key, json, nowIso());
}

export async function putDoc(env, key, value) {
  await prepareDocWrite(env, key, JSON.stringify(value)).run();
}

export async function saveEightQuestions(env, slug, questions, catalogChanges = {}, deletedUids = []) {
  const includesDriveExpansion = Boolean(EIGHT_EXPANSION[slug]);
  const includesCategoryMerge = mergedTargets.has(slug);
  const mediaRefreshVersion = EIGHT_MEDIA_REFRESH[slug]?.questions ? MEDIA_REFRESH_VERSION : undefined;
  // Keep the ids deleted earlier and add the new ones; a question that is back in the list is no longer deleted.
  const prev = await env.DB.prepare('SELECT json FROM docs WHERE key = ?').bind(EIGHT_QUESTIONS_PREFIX + slug).first();
  let deleted = [];
  try { deleted = (JSON.parse(prev?.json || 'null') || {}).deleted || []; } catch (e) { deleted = []; }
  const present = new Set(questions.map((q) => q && q.uid));
  deleted = [...new Set([...deleted, ...deletedUids])].filter((uid) => uid && !present.has(uid)).slice(-2000);
  const value = includesDriveExpansion || includesCategoryMerge || mediaRefreshVersion || deleted.length
    ? { questions, includesDriveExpansion, includesCategoryMerge, mediaRefreshVersion, ...(deleted.length ? { deleted } : {}) }
    : questions;
  const json = JSON.stringify(value);
  // Leave room for the row key and timestamp within D1's 2 MB record limit.
  if (new TextEncoder().encode(json).length > 1_900_000) {
    throw new HttpError(413, 'أسئلة الفئة كبيرة جدًا. قلّل عدد الأسئلة أو اختصر النصوص الطويلة ثم حاول مرة ثانية.');
  }
  await env.DB.batch([
    prepareDocWrite(env, EIGHT_QUESTIONS_PREFIX + slug, json),
    ...Object.entries(catalogChanges).map(([key, value]) => prepareDocWrite(env, key, JSON.stringify(value)))
  ]);
}

export async function getGamesWithStats(env) {
  const [games, stats] = await Promise.all([
    getDoc(env, 'games'),
    env.DB.prepare('SELECT game_slug, plays FROM game_stats').all()
  ]);
  const plays = {};
  for (const r of stats.results || []) plays[r.game_slug] = r.plays;
  return games.map((g) => ({ ...g, total_sessions_played: plays[g.slug] || 0 }));
}

// Public catalog: no questions or answers (those only reach players inside a launched game).
export async function getCatalog(env) {
  const [games, packages, categories] = await Promise.all([
    getGamesWithStats(env),
    getDoc(env, 'packages'),
    getDoc(env, 'categories'),
  ]);
  const settings = publicSettings(await getSettings(env));
  settings.creator_reward_halalas = (await creatorRate(env)).perCat;
  const mergedWithQuestions = new Set(categories.filter((c) => c.item_count > 0 && Object.hasOwn(EIGHT_CATEGORY_MERGES, c.slug))
    .map((c) => EIGHT_CATEGORY_MERGES[c.slug]));
  const mergedQuestions = mergedWithQuestions.size ? await getEightQuestions(env) : null;
  const visibleCategories = categories.filter((c) => !c.deleted && !Object.hasOwn(EIGHT_CATEGORY_MERGES, c.slug))
    .map((c) => mergedWithQuestions.has(c.slug) && Array.isArray(mergedQuestions[c.slug])
      ? { ...c, item_count: mergedQuestions[c.slug].length }
      : c);
  // Question counts include the questions added later in eight_more_questions.json.
  const withExtra = visibleCategories.map((c) => {
    const extra = EIGHT_MORE[c.slug];
    return Array.isArray(extra) && extra.length ? { ...c, item_count: (Number(c.item_count) || 0) + extra.length } : c;
  });
  return { games, packages, categories: withExtra, catPosters: EIGHT_POSTERS, settings, gatewayConnected: gatewayConfigured(env), media: mediaLimits(env) };
}

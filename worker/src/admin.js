// Admin-panel operations (owners and admins). Every route here is reached through requireSession(..., { owner: true }).
// Managing admins is reserved for owners.
import { HttpError, nowIso, randomId, cleanText, toInt } from './util.js';
import { getDoc, putDoc, isShippedCategory, saveEightQuestions, getEightQuestionsScriptJson, getEightCategoryList } from './catalog.js';
import { GAMES, eightRawQuestions } from './games.js';
import { verifyOrder } from './payments.js';
import { cleanMedia, legacyMedia, mediaBytesUsed } from './media.js';
import { promoConfig, APP_CODE } from './promo.js';
import { voiceAdminData, saveVoicePiece } from './voice.js';
import { getSettings } from './settings.js';
import { creatorAdminData, markPayout, creatorRate } from './creator.js';
import PICS from './pictures.json'; // built-in questions' own pictures, shown in the editor as the game shows them

const SLUG_RE = /^[a-z0-9_]{2,40}$/;
export const NOT_CLONABLE = ['eight', 'dakhil', 'mafia', 'qaftah', 'chancellor', 'harf', 'qaddirha', 'fooq_rasak'];
// The question editor only offers games that actually read edited content.
export const EDITABLE_GAMES = ['game_eight', 'game_qaftah'];

async function log(env, admin, action, targetType, targetId, reason) {
  await env.DB.prepare(
    'INSERT INTO admin_logs (id, action, target_type, target_id, reason, admin_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(randomId('alog'), action, targetType, String(targetId || ''), reason, admin.email, nowIso()).run();
}

const ADMIN_QUESTIONS_SLOT = '__dw_admin_questions_slot__';

export async function adminDataResponse(env) {
  const [data, questions] = await Promise.all([adminData(env), getEightQuestionsScriptJson(env)]);
  const body = JSON.stringify(data).replace(JSON.stringify(ADMIN_QUESTIONS_SLOT), () => questions.json);
  return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

export async function adminData(env) {
  const [users, logs, payments] = await env.DB.batch([
    env.DB.prepare(
      `SELECT u.id, u.email, u.display_name, u.status, u.role AS admin_role, substr(u.created_at, 1, 10) AS created_at,
              COALESCE(w.balance, 0) AS balance, COALESCE(w.total_purchased, 0) AS total_purchased, COALESCE(w.total_consumed, 0) AS total_consumed
       FROM users u LEFT JOIN wallets w ON w.user_id = u.id ORDER BY u.created_at DESC LIMIT 1000`
    ),
    env.DB.prepare('SELECT * FROM admin_logs ORDER BY created_at DESC LIMIT 200'),
    env.DB.prepare('SELECT * FROM payments ORDER BY created_at DESC LIMIT 500')
  ]);
  const [gameContent, catSuggestions, gameSuggestions] = await Promise.all([getDoc(env, 'game_content'), getDoc(env, 'cat_suggestions'), getDoc(env, 'suggestions')]);
  return {
    media_bytes: await mediaBytesUsed(env),
    voice: await voiceAdminData(env),
    settings: await getSettings(env),
    promo: {
      ...(await promoConfig(env))[APP_CODE], code: APP_CODE,
      installs: ((await env.DB.prepare('SELECT COUNT(*) AS n FROM app_installs').first()) || {}).n || 0,
      used: ((await env.DB.prepare("SELECT COUNT(*) AS n FROM promo_redemptions WHERE code = ? AND status = 'used'").bind(APP_CODE).first()) || {}).n || 0
    },
    cat_suggestions: catSuggestions || [],
    creators: await creatorAdminData(env),
    suggestions: gameSuggestions || [],
    ok: true,
    users: users.results || [],
    admin_logs: logs.results || [],
    payments: payments.results || [],
    game_content: gameContent,
    // Spliced in by adminDataResponse from the cached string (building and copying ~15k questions here
    // went over the worker's memory limit).
    catQuestionsOverrides: ADMIN_QUESTIONS_SLOT,
    eightPics: PICS
  };
}

// Built-in questions of one Eight category, read from the game file (owner editor only).
export function eightCategoryQuestions(catSlug) {
  return eightRawQuestions(catSlug).map((q, idx) => ({
    id: q.uid,
    game_id: 'game_eight',
    cat: catSlug,
    content_type: 'trivia_question',
    difficulty_points: Number(q.points || (idx < 6 ? 200 : idx < 12 ? 400 : 600)),
    prompt_text: q.q || q.question || '',
    answer_text: q.a || q.answer || '',
    extra_info: q.hint || q.info || '',
    qm: q.qm || legacyMedia(q.img, q.video),
    am: q.am || null,
    has_builtin_media: !!(q.photo || q.rebus || q.scenePhoto || q.fantasy),
    options: q.options || [],
    sort_order: idx + 1,
    is_active: 1
  }));
}

export async function adminAction(env, session, action, payload) {
  const admin = session.user;
  payload = payload && typeof payload === 'object' ? payload : {};

  switch (action) {
    case 'adjust_credit': {
      const delta = toInt(payload.delta, 0);
      const reason = cleanText(payload.reason, 200);
      if (!payload.userId || !delta || !reason) throw new HttpError(400, 'يرجى تحديد المستخدم ومقدار التعديل وسبب العملية الإلزامي.');
      if (Math.abs(delta) > 100000) throw new HttpError(400, 'مقدار التعديل كبير جداً.');
      const target = await env.DB.prepare('SELECT id, email, display_name FROM users WHERE id = ?').bind(payload.userId).first();
      if (!target) throw new HttpError(404, 'المستخدم غير موجود.');
      const updated = await env.DB.prepare(
        `UPDATE wallets SET balance = balance + ?1, total_purchased = total_purchased + CASE WHEN ?1 > 0 THEN ?1 ELSE 0 END
         WHERE user_id = ?2 AND balance + ?1 >= 0 RETURNING balance`
      ).bind(delta, target.id).first();
      if (!updated) throw new HttpError(400, 'لا يمكن خصم رصيد أكبر من رصيد المستخدم الحالي.');
      await env.DB.prepare(
        'INSERT INTO wallet_transactions (id, user_id, type, amount, balance_before, balance_after, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(randomId('wtx'), target.id, delta > 0 ? 'admin_add' : 'admin_deduct', delta, updated.balance - delta, updated.balance,
        'تعديل إداري موثق: ' + reason, nowIso()).run();
      await log(env, admin, delta > 0 ? 'admin_add_credits' : 'admin_deduct_credits', 'wallet', target.email,
        reason + ' (' + (delta > 0 ? '+' : '') + delta + ' قيم)');
      return { ok: true, message: 'تم تحديث رصيد ' + target.display_name + ' وتسجيل العملية في السجل.' };
    }

    case 'reset_trials': {
      const uid = payload.userId || admin.id;
      await env.DB.prepare('DELETE FROM game_trials WHERE user_id = ?').bind(uid).run();
      await log(env, admin, 'admin_reset_free_trials', 'user_trials', uid, 'إعادة تفعيل التجارب المجانية بقرار إداري');
      return { ok: true, message: 'تمت إعادة تفعيل التجارب المجانية للمستخدم المختار.' };
    }

    case 'set_admin': {
      if (admin.role !== 'owner') throw new HttpError(403, 'إضافة الأدمن وإزالته للمالك فقط.');
      const email = String(payload.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw new HttpError(400, 'اكتب إيميل صحيح.');
      const makeAdmin = payload.makeAdmin !== false;
      let target = await env.DB.prepare('SELECT id, email, display_name, role FROM users WHERE email = ?').bind(email).first();
      if (target && target.role === 'owner') throw new HttpError(400, 'هذا الحساب مالك أصلاً.');
      if (!target) {
        if (!makeAdmin) throw new HttpError(404, 'ما فيه حساب بهالإيميل.');
        // The account is created now; the person logs in later with the same email and lands as admin.
        target = { id: randomId('usr'), email, display_name: email.split('@')[0], role: 'admin' };
        await env.DB.batch([
          env.DB.prepare("INSERT INTO users (id, email, display_name, status, role, created_at) VALUES (?, ?, ?, 'active', 'admin', ?)").bind(target.id, email, target.display_name, nowIso()),
          env.DB.prepare('INSERT INTO wallets (user_id) VALUES (?)').bind(target.id)
        ]);
      } else {
        await env.DB.batch([
          env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(makeAdmin ? 'admin' : null, target.id),
          // Removing an admin ends their open sessions so access stops immediately.
          ...(makeAdmin ? [] : [env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id)])
        ]);
      }
      await log(env, admin, makeAdmin ? 'grant_admin' : 'revoke_admin', 'user', email, makeAdmin ? 'إضافة أدمن' : 'إزالة أدمن');
      return { ok: true, message: makeAdmin ? 'صار ' + email + ' أدمن. يدخل بنفس الإيميل ويلقى لوحة الإدارة.' : 'تمت إزالة صلاحية الأدمن من ' + email };
    }

    case 'toggle_user': {
      const target = await env.DB.prepare('SELECT id, email, display_name, status, role FROM users WHERE id = ?').bind(payload.userId).first();
      if (!target || target.role === 'owner') throw new HttpError(400, 'لا يمكن إيقاف حساب المالك.');
      if (target.role === 'admin' && admin.role !== 'owner') throw new HttpError(403, 'إيقاف حساب أدمن للمالك فقط.');
      const status = target.status === 'active' ? 'suspended' : 'active';
      await env.DB.batch([
        env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, target.id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id)
      ]);
      await log(env, admin, 'toggle_user_status', 'user', target.email, 'تغيير حالة الحساب إلى ' + status);
      return { ok: true, message: 'تم تحديث حالة حساب ' + target.display_name };
    }

    case 'save_pkg': {
      const name = cleanText(payload.name, 80);
      const credits = toInt(payload.credits, 0);
      const priceHalalas = Math.round(Number(payload.priceSar) * 100);
      const priceSar = Number.isFinite(priceHalalas) ? priceHalalas / 100 : -1;
      if (!name || credits <= 0 || credits > 100000 || priceSar < 0 || priceSar > 100000) throw new HttpError(400, 'بيانات الباقة غير مكتملة.');
      const packages = await getDoc(env, 'packages');
      packages.push({
        id: randomId('pkg'),
        name,
        description: cleanText(payload.description, 300) || ('باقة تحتوي على ' + credits + ' أقيام.'),
        credits,
        price_halalas: priceHalalas,
        currency: 'SAR',
        badge: cleanText(payload.badge, 40),
        is_active: 1,
        sort_order: packages.length + 1
      });
      await putDoc(env, 'packages', packages);
      await log(env, admin, 'save_package', 'package', name, credits + ' أقيام بسعر ' + priceSar + ' ر.س');
      return { ok: true, message: 'تمت إضافة الباقة وحفظها.' };
    }

    case 'toggle_pkg': {
      const packages = await getDoc(env, 'packages');
      const pkg = packages.find((p) => p.id === payload.pkgId);
      if (!pkg) throw new HttpError(404, 'الباقة غير موجودة.');
      pkg.is_active = pkg.is_active ? 0 : 1;
      await putDoc(env, 'packages', packages);
      return { ok: true, message: 'تم تحديث حالة الباقة.' };
    }

    case 'save_game': {
      const title = cleanText(payload.title, 80);
      const slug = String(payload.slug || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (!title || !SLUG_RE.test(slug)) throw new HttpError(400, 'أدخل اسم اللعبة والمعرف النصي (Slug) بحروف إنجليزية صغيرة وأرقام.');
      const cost = Math.max(0, toInt(payload.costCredits, 1));
      const minP = Math.max(1, toInt(payload.minPlayers, 2));
      const maxP = Math.max(minP, toInt(payload.maxPlayers, 20));
      const games = await getDoc(env, 'games');
      const sort = toInt(payload.sortOrder, games.length + 1);
      const rules = cleanText(payload.rules, 200);
      const desc = cleanText(payload.description, 600);
      const existing = games.find((g) => g.slug === slug);
      if (existing) {
        Object.assign(existing, {
          title, description: desc || existing.description, cost_credits: cost,
          min_players: minP, max_players: maxP, sort_order: sort
        });
      } else {
        const engine = String(payload.engineType || 'mystery_button').replace(/[^a-z0-9_]/g, '');
        // Phone-room games and the Eight buzzer run on dedicated room servers that only know the original game.
        if (NOT_CLONABLE.includes(engine)) throw new HttpError(400, 'هذي اللعبة تشتغل بغرف الجوالات وما تنفع كنسخة. اختر محرك من ألعاب الشاشة.');
        if (!GAMES[engine]) throw new HttpError(400, 'المحرك المختار غير موجود.');
        games.push({
          id: 'game_' + slug, slug, title,
          subtitle: 'من ' + minP + ' إلى ' + maxP + ' لاعباً · ' + (rules || 'تحدي جماعي تفاعلي'),
          description: desc || 'لعبة جماعية تفاعلية مضافة من نظام إدارة الألعاب.',
          engine_type: engine, cost_credits: cost, min_players: minP, max_players: maxP,
          is_enabled: 1, sort_order: sort, active_version: 1, launch_path: '/play/' + slug
        });
      }
      await putDoc(env, 'games', games);
      await log(env, admin, 'save_game', 'game', slug, title);
      return { ok: true, message: 'تم حفظ اللعبة.' };
    }

    case 'update_game_details': {
      const title = cleanText(payload.title, 80);
      const description = cleanText(payload.description, 600);
      const posterUrl = String(payload.posterUrl || '').trim();
      const poster = cleanMedia({ t: 'image', u: posterUrl });
      if (!title) throw new HttpError(400, 'أدخل اسم اللعبة.');
      if (posterUrl && poster?.t !== 'image') throw new HttpError(400, 'ارفع صورة أو أدخل رابط صورة يبدأ بـ HTTPS.');
      const games = await getDoc(env, 'games');
      const game = games.find((g) => g.id === payload.gameId);
      if (!game) throw new HttpError(404, 'اللعبة غير موجودة.');
      Object.assign(game, { title, description, poster: poster?.u || '' });
      await putDoc(env, 'games', games);
      await log(env, admin, 'update_game_details', 'game', game.slug, title);
      return { ok: true, message: 'تم حفظ تفاصيل اللعبة.' };
    }

    case 'toggle_game': {
      const games = await getDoc(env, 'games');
      const game = games.find((g) => g.id === payload.gameId);
      if (!game) throw new HttpError(404, 'اللعبة غير موجودة.');
      game.is_enabled = game.is_enabled ? 0 : 1;
      await putDoc(env, 'games', games);
      await log(env, admin, 'toggle_game', 'game', game.slug, game.is_enabled ? 'إظهار' : 'إخفاء');
      return { ok: true, message: 'تم تحديث حالة ظهور اللعبة في المتجر.' };
    }

    case 'toggle_game_free': {
      const games = await getDoc(env, 'games');
      const game = games.find((g) => g.id === payload.gameId);
      if (!game) throw new HttpError(404, 'اللعبة غير موجودة.');
      const makeFree = Number(game.cost_credits) !== 0;
      if (makeFree) game.paid_cost = Number(game.cost_credits) || 1;
      game.cost_credits = makeFree ? 0 : Math.max(1, Number(game.paid_cost) || 1);
      await putDoc(env, 'games', games);
      await log(env, admin, 'toggle_game_free', 'game', game.slug, makeFree ? 'مجانية دايماً' : 'مدفوعة (' + game.cost_credits + ')');
      return { ok: true, message: makeFree ? '«' + game.title + '» صارت مجانية دايماً.' : '«' + game.title + '» رجعت مدفوعة (' + game.cost_credits + ' قيم).' };
    }

    case 'toggle_game_featured': {
      const games = await getDoc(env, 'games');
      const game = games.find((g) => g.id === payload.gameId);
      if (!game) throw new HttpError(404, 'اللعبة غير موجودة.');
      game.featured = game.featured ? 0 : 1;
      await putDoc(env, 'games', games);
      await log(env, admin, 'toggle_game_featured', 'game', game.slug, game.featured ? 'مميزة' : 'عادية');
      return { ok: true, message: game.featured ? '«' + game.title + '» صارت من الألعاب المميزة في أول المتجر.' : '«' + game.title + '» نزلت لقائمة «كل الألعاب».' };
    }

    case 'update_game_cost': {
      const games = await getDoc(env, 'games');
      const game = games.find((g) => g.id === payload.gameId);
      if (!game) throw new HttpError(404, 'اللعبة غير موجودة.');
      game.cost_credits = Math.min(1000, Math.max(0, toInt(payload.costCredits, 0)));
      await putDoc(env, 'games', games);
      await log(env, admin, 'update_game_cost', 'game', game.slug, String(game.cost_credits));
      return { ok: true, message: 'تم تحديث تكلفة «' + game.title + '» إلى ' + game.cost_credits + ' قيم.' };
    }

    case 'verify_payment': {
      const r = await verifyOrder(env, String(payload.orderId || ''));
      if (!r.ok) throw new HttpError(r.status || 400, r.error);
      await log(env, admin, 'verify_payment', 'payment', r.order.id, 'الحالة: ' + r.order.status);
      return { ok: true, message: 'حالة الطلب ' + r.order.id + ' في البوابة: ' + r.order.status + (r.changed ? ' (تم التحديث)' : '') };
    }

    case 'add_content':
    case 'edit_content':
    case 'del_content':
    case 'import_content':
      return contentAction(env, admin, action, payload);

    case 'add_cat': {
      const name = cleanText(payload.name, 80);
      if (!name) throw new HttpError(400, 'أدخل اسم الفئة أولاً.');
      const categories = await getDoc(env, 'categories');
      const slug = 'custom_' + Date.now();
      categories.unshift({
        id: 'cat_' + slug, slug, name,
        macro_group: 'الثقافة والمعرفة',
        sub_group: cleanText(payload.group, 40) || 'عام',
        description: cleanText(payload.description, 300) || 'فئة مضافة من لوحة الإدارة',
        icon: cleanText(payload.icon, 8) || '🎯',
        poster: (cleanMedia({ t: 'image', u: payload.posterUrl }) || {}).u || '',
        posterTheme: 'country_saudi', sort_order: 1, is_visible: 1, item_count: 0
      });
      await putDoc(env, 'categories', categories);
      return { ok: true, slug, message: 'تمت إضافة الفئة. الحين أضف أسئلتها من «محرر الأسئلة».' };
    }

    case 'approve_cat_suggestion':
    case 'reject_cat_suggestion': {
      const list = (await getDoc(env, 'cat_suggestions')) || [];
      const sug = list.find((x) => x.id === payload.suggestionId);
      if (!sug) throw new HttpError(404, 'الاقتراح غير موجود.');
      if (sug.status !== 'pending') throw new HttpError(400, 'هذا الاقتراح تمت مراجعته من قبل.');
      sug.status = action === 'approve_cat_suggestion' ? 'approved' : 'rejected';
      sug.reviewed_by = admin.email;
      sug.reviewed_at = nowIso();
      sug.review_note = cleanText(payload.note, 300);
      if (sug.status === 'approved') {
        const categories = await getDoc(env, 'categories');
        const slug = 'custom_' + Date.now();
        categories.unshift({
          id: 'cat_' + slug, slug, name: sug.name,
          macro_group: 'فئات الديوانية', sub_group: sug.group || 'من اقتراحات اللاعبين',
          description: (sug.description ? sug.description + ' · ' : '') + '✍️ من إعداد ' + sug.user_name,
          icon: sug.icon || '💡', posterTheme: 'country_saudi', sort_order: 1, is_visible: 1,
          item_count: sug.questions.length, suggested_by: sug.user_name,
          creator_user_id: sug.user_id, creator_name: sug.user_name
        });
        const questions = sug.questions.map((it, i) => eightItem({ ...it, uid: slug + '_s' + (i + 1) }, i, slug));
        sug.category_slug = slug;
        await saveEightQuestions(env, slug, questions, { categories, cat_suggestions: list });
      } else {
        await putDoc(env, 'cat_suggestions', list);
      }
      await log(env, admin, action, 'cat_suggestion', sug.id, sug.name);
      return { ok: true, message: sug.status === 'approved' ? 'تم اعتماد فئة «' + sug.name + '» وصارت في تحدي الثمانية.' : 'تم رفض الاقتراح.' };
    }

    case 'save_settings': {
      const p = payload || {};
      const link = String(p.announce_link || '').trim();
      const wa = String(p.support_whatsapp || '').replace(/[^0-9]/g, '');
      if (wa && (wa.length < 9 || wa.length > 15)) throw new HttpError(400, 'رقم الواتساب لازم يكون بمفتاح الدولة، مثل 9665xxxxxxxx.');
      if (link && !/^https:\/\//.test(link) && !/^\/[A-Za-z0-9_\-/?=&#.]*$/.test(link)) throw new HttpError(400, 'رابط الإعلان لازم يبدأ بـ https:// أو /');
      const next = {
        announce_on: p.announce_on ? 1 : 0,
        announce_text: cleanText(p.announce_text, 160),
        announce_link: link.slice(0, 300),
        signup_bonus: Math.max(0, Math.min(50, toInt(p.signup_bonus, 0))),
        free_trials: p.free_trials ? 1 : 0,
        support_whatsapp: wa,
        install_banner: p.install_banner ? 1 : 0,
        creator_share_percent: Math.max(0, Math.min(90, Math.round(Number(p.creator_share_percent)) || 0)),
        creator_min_payout_halalas: Math.max(100, Math.min(100000, Math.round(Number(p.creator_min_payout_sar) * 100) || 5000))
      };
      if (next.announce_on && !next.announce_text) throw new HttpError(400, 'اكتب نص الإعلان أو أطفئه.');
      await putDoc(env, 'settings', next);
      await creatorRate(env, true);
      await log(env, admin, 'save_settings', 'settings', 'store', JSON.stringify(next).slice(0, 180));
      return { ok: true, message: 'انحفظت إعدادات المتجر ✅' };
    }

    case 'mark_creator_payout': {
      const r = await markPayout(env, payload);
      await log(env, admin, action, 'creator_payout', String(payload.payoutId || ''), String(payload.status || ''));
      return r;
    }

    case 'save_voice':
    case 'del_voice': {
      const r = await saveVoicePiece(env, payload, action === 'del_voice');
      await log(env, admin, action, 'voice', String(payload.lineId || ''), 'جزء ' + (Number(payload.part) + 1));
      return r;
    }

    case 'save_promo': {
      const amount = Math.round(Number(payload.amountSar) * 100);
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000) throw new HttpError(400, 'اكتب قيمة خصم صحيحة.');
      const doc = (await getDoc(env, 'promos')) || {};
      doc[APP_CODE] = { ...(doc[APP_CODE] || {}), amount_halalas: amount, active: payload.active ? 1 : 0, requires_app: 1 };
      await putDoc(env, 'promos', doc);
      await log(env, admin, 'save_promo', 'promo', APP_CODE, (amount / 100) + ' ر.س — ' + (payload.active ? 'مفعّل' : 'موقوف'));
      return { ok: true, message: 'تم حفظ كود ' + APP_CODE + ': خصم ' + (amount / 100) + ' ريال — ' + (payload.active ? 'مفعّل' : 'موقوف') + '.' };
    }

    case 'mark_suggestion':
    case 'del_suggestion': {
      let list = (await getDoc(env, 'suggestions')) || [];
      const sug = list.find((x) => x.id === payload.suggestionId);
      if (!sug) throw new HttpError(404, 'الفكرة غير موجودة.');
      if (action === 'del_suggestion') list = list.filter((x) => x.id !== sug.id);
      else sug.status = sug.status === 'تمت المراجعة' ? 'وصل لفريق العمل' : 'تمت المراجعة';
      await putDoc(env, 'suggestions', list);
      await log(env, admin, action, 'suggestion', sug.id, sug.title);
      return { ok: true, message: action === 'del_suggestion' ? 'تم حذف الفكرة.' : 'تم تحديث حالة الفكرة.' };
    }

    case 'edit_cat': {
      const categories = await getDoc(env, 'categories');
      const cat = categories.find((c) => c.id === payload.catId && !c.deleted);
      if (!cat) throw new HttpError(404, 'الفئة غير موجودة.');
      const name = cleanText(payload.name, 80);
      if (!name) throw new HttpError(400, 'اكتب اسم الفئة.');
      cat.name = name;
      cat.icon = cleanText(payload.icon, 8) || cat.icon || '🎯';
      cat.sub_group = cleanText(payload.group, 40) || cat.sub_group;
      cat.description = cleanText(payload.description, 300);
      if (payload.posterUrl !== undefined && String(cat.slug).startsWith('custom_')) {
        const pu = String(payload.posterUrl || '').trim();
        cat.poster = /^\/cat-posters\/[a-z0-9_-]+\.svg$/.test(pu) ? pu : ((cleanMedia({ t: 'image', u: pu }) || {}).u || '');
      }
      await putDoc(env, 'categories', categories);
      await log(env, admin, 'edit_cat', 'category', cat.slug, name);
      return { ok: true, message: 'تم حفظ تعديل الفئة «' + name + '».' };
    }

    case 'del_cat': {
      const categories = await getDoc(env, 'categories');
      const cat = categories.find((c) => c.id === payload.catId && !c.deleted);
      if (!cat) throw new HttpError(404, 'الفئة غير موجودة.');
      // Built-in categories live inside the game file: they can be hidden, not deleted.
      if (!String(cat.slug).startsWith('custom_')) throw new HttpError(400, 'هذي فئة أساسية من اللعبة: تقدر تخفيها بس، ما تنحذف.');
      let list;
      if (isShippedCategory(cat.slug)) {
        // A ready-made category would come back on the next update: keep a "deleted" mark instead.
        cat.deleted = 1; cat.is_visible = 0; list = categories;
      } else {
        list = categories.filter((c) => c !== cat);
      }
      await saveEightQuestions(env, cat.slug, [], { categories: list });
      await log(env, admin, 'del_cat', 'category', cat.slug, cat.name);
      return { ok: true, message: 'تم حذف فئة «' + cat.name + '» وأسئلتها.' };
    }

    case 'toggle_cat': {
      const categories = await getDoc(env, 'categories');
      const cat = categories.find((c) => c.id === payload.catId && !c.deleted);
      if (!cat) throw new HttpError(404, 'الفئة غير موجودة.');
      cat.is_visible = cat.is_visible ? 0 : 1;
      await putDoc(env, 'categories', categories);
      return { ok: true, message: 'تم تحديث حالة ظهور الفئة.' };
    }

    default:
      throw new HttpError(400, 'إجراء إداري غير معروف.');
  }
}

function eightItem(it, idx, catSlug) {
  return {
    uid: cleanText(it.uid || it.id || (catSlug + '_imp_' + idx), 80),
    points: toInt(it.points || it.difficulty_points, 200),
    q: cleanText(it.q || it.prompt_text, 1000),
    a: cleanText(it.a || it.answer_text, 500),
    hint: cleanText(it.hint || it.extra_info, 1000),
    // Question media, and answer media (when empty the game shows the question media with the answer).
    qm: cleanMedia(it.qm) || legacyMedia(it.img || it.image_url, it.video || it.video_url),
    am: cleanMedia(it.am)
  };
}

async function contentAction(env, admin, action, payload) {
  const gameId = String(payload.gameId || 'game_qaftah');
  if (!EDITABLE_GAMES.includes(gameId)) throw new HttpError(400, 'هذي اللعبة محتواها ثابت داخلها وما تقرأ تعديلات المحرر.');
  const MAX_ITEMS = 2000;

  if (gameId === 'game_eight') {
    const catSlug = String(payload.catSlug || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!catSlug) throw new HttpError(400, 'اختر الفئة أولاً.');
    // The first edit of a built-in category starts from its full questions (keeping their photos).
    let list = (await getEightCategoryList(env, catSlug)) || eightRawQuestions(catSlug);

    if (action === 'add_content') {
      // Refuse an exact copy (same question, answer and picture) — e.g. a double submit.
      const norm = (t) => String(t || '').replace(/[\u064B-\u065F\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
      const mediaUrl = (m) => (m && typeof m === 'object' ? m.u || m.url : m) || '';
      const qmNew = mediaUrl(payload.qm);
      if (list.some((it) => norm(it.q) === norm(payload.promptText) && norm(it.a) === norm(payload.answerText) && mediaUrl(it.qm || it.img) === qmNew)) {
        throw new HttpError(409, 'هالسؤال موجود من قبل في نفس الفئة بنفس الجواب.');
      }
      list.unshift(eightItem({
        uid: catSlug + '_custom_' + Date.now(), points: payload.points,
        q: payload.promptText, a: payload.answerText, hint: payload.extraInfo,
        qm: payload.qm, am: payload.am
      }, 0, catSlug));
    } else if (action === 'edit_content') {
      const q = list.find((item) => item.uid === payload.itemId);
      if (!q) throw new HttpError(404, 'السؤال غير موجود. حدّث قائمة الأسئلة وحاول مرة ثانية.');
      q.q = cleanText(payload.promptText || q.q, 1000);
      q.a = cleanText(payload.answerText || q.a, 500);
      q.hint = cleanText(payload.extraInfo != null ? payload.extraInfo : q.hint, 1000);
      if (payload.points) q.points = toInt(payload.points, q.points);
      if (payload.qm !== undefined) { q.qm = cleanMedia(payload.qm); delete q.img; delete q.video; if (q.qm) delete q.noQm; }
      if (payload.am !== undefined) { q.am = cleanMedia(payload.am); if (q.am) delete q.noAm; }
      // Removed on purpose: no picture from the game's own or the automatic picture lists comes back.
      if (payload.removeQm) { q.qm = null; delete q.img; delete q.video; q.noQm = true; }
      if (payload.removeAm) { q.am = null; q.noAm = true; }
    } else if (action === 'del_content') {
      if (!list.some((q) => q.uid === payload.itemId)) throw new HttpError(404, 'السؤال غير موجود. حدّث قائمة الأسئلة وحاول مرة ثانية.');
      list = list.filter((q) => q.uid !== payload.itemId);
    } else if (action === 'import_content' && Array.isArray(payload.items)) {
      list = payload.items.slice(0, MAX_ITEMS).map((it, i) => eightItem(it, i, catSlug));
    }
    const questions = list.slice(0, MAX_ITEMS);
    const categories = await getDoc(env, 'categories');
    const cat = categories.find((c) => c.slug === catSlug && !c.deleted);
    if (!cat) throw new HttpError(404, 'الفئة غير موجودة.');
    const catalogChanges = {};
    if (cat.item_count !== questions.length) {
      cat.item_count = questions.length;
      catalogChanges.categories = categories;
    }
    await saveEightQuestions(env, catSlug, questions, catalogChanges, action === 'del_content' ? [String(payload.itemId)] : []);
    await log(env, admin, action, 'eight_category', catSlug, questions.length + ' سؤال');
    return { ok: true, message: 'تم حفظ أسئلة الفئة (' + questions.length + ' سؤالاً) وستظهر في تحدي الثمانية لكل اللاعبين.' };
  }

  let content = await getDoc(env, 'game_content');
  if (action === 'add_content') {
    content.unshift({
      id: randomId('custom'), game_id: gameId,
      cat: cleanText(payload.catName, 60) || 'عام',
      content_type: 'custom_prompt',
      difficulty_points: toInt(payload.points, 400),
      prompt_text: cleanText(payload.promptText, 1000),
      answer_text: cleanText(payload.answerText, 500),
      extra_info: cleanText(payload.extraInfo, 1000),
      options: [], sort_order: 1, is_active: 1
    });
  } else if (action === 'edit_content') {
    content.forEach((it) => {
      if (it.id === payload.itemId) {
        it.prompt_text = cleanText(payload.promptText || it.prompt_text, 1000);
        it.answer_text = cleanText(payload.answerText || it.answer_text, 500);
        it.extra_info = cleanText(payload.extraInfo != null ? payload.extraInfo : it.extra_info, 1000);
        if (payload.points) it.difficulty_points = toInt(payload.points, it.difficulty_points);
      }
    });
  } else if (action === 'del_content') {
    content = content.filter((x) => x.id !== payload.itemId);
  } else if (action === 'import_content' && Array.isArray(payload.items)) {
    payload.items.slice(0, MAX_ITEMS).forEach((it, idx) => {
      content.unshift({
        id: cleanText(it.id, 80) || randomId('imp'),
        game_id: cleanText(it.game_id, 60) || gameId,
        cat: cleanText(it.cat, 60) || 'مخصص',
        content_type: cleanText(it.content_type, 40) || 'custom_prompt',
        difficulty_points: toInt(it.difficulty_points, 400),
        prompt_text: cleanText(it.prompt_text || it.q, 1000),
        answer_text: cleanText(it.answer_text || it.truth || it.a, 500),
        extra_info: cleanText(it.extra_info || it.info, 1000),
        options: Array.isArray(it.options) ? it.options.slice(0, 8).map((o) => cleanText(o, 200)) : [],
        sort_order: idx + 1, is_active: 1
      });
    });
  }
  content = content.slice(0, 20000);
  await putDoc(env, 'game_content', content);
  await log(env, admin, action, 'game_content', gameId, '');
  return { ok: true, message: 'تم حفظ محتوى اللعبة بنجاح!' };
}

// A signed-in player proposes a whole Eight category; it waits for an admin to approve it.
export async function submitCategorySuggestion(env, session, body) {
  const name = cleanText(body.name, 60);
  if (!name) throw new HttpError(400, 'اكتب اسم الفئة.');
  const raw = Array.isArray(body.questions) ? body.questions.slice(0, 60) : [];
  const questions = raw.map((it, i) => eightItem({
    uid: 'sug_' + i, points: [200, 400, 600].includes(toInt(it.points, 0)) ? toInt(it.points, 200) : 200,
    q: it.q, a: it.a, hint: it.hint, qm: it.qm, am: it.am
  }, i, 'sug')).filter((q) => q.q && q.a).map((q) => ({ ...q, q: q.q.slice(0, 300), a: q.a.slice(0, 120), hint: q.hint.slice(0, 300) }));
  const per = { 200: 0, 400: 0, 600: 0 };
  for (const q of questions) per[q.points]++;
  if (questions.length < 18 || per[200] < 6 || per[400] < 6 || per[600] < 6) {
    throw new HttpError(400, 'الفئة تحتاج ١٨ سؤال على الأقل: ٦ سهلة (٢٠٠) و٦ متوسطة (٤٠٠) و٦ صعبة (٦٠٠). عندك الحين: ' + per[200] + ' سهل، ' + per[400] + ' متوسط، ' + per[600] + ' صعب.');
  }
  const list = (await getDoc(env, 'cat_suggestions')) || [];
  const mine = list.filter((x) => x.user_id === session.user.id && x.status === 'pending').length;
  if (mine >= 5) throw new HttpError(429, 'عندك ٥ اقتراحات تنتظر المراجعة. انتظر لين نراجعها.');
  list.unshift({
    id: randomId('csug'), status: 'pending', name,
    icon: cleanText(body.icon, 8) || '💡',
    group: cleanText(body.group, 40),
    description: cleanText(body.description, 300),
    questions, user_id: session.user.id, user_name: session.user.display_name, user_email: session.user.email,
    created_at: nowIso()
  });
  // Keep every pending one; trim old reviewed ones first.
  const pending = list.filter((x) => x.status === 'pending');
  const reviewed = list.filter((x) => x.status !== 'pending').slice(0, Math.max(0, 150 - pending.length));
  await putDoc(env, 'cat_suggestions', [...pending, ...reviewed]);
  return { ok: true, message: 'وصل اقتراحك 🎉 بنراجعه، ولو انعتمد بتلقاه في تحدي الثمانية.' };
}

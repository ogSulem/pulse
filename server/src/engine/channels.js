// ─────────────────────────────────────────────────────────────────────────────
// Channels Engine — «YouTube Studio» для портфеля из ~50 каналов.
//
// Здесь один ответ на вопрос «что происходит с каждым каналом»: подписчики и
// их прирост, просмотры за 30 дней и к прошлым 30, сколько роликов вышло и
// сколько в работе, голос и стиль канала, стадия монетизации и что делать
// первым делом. Всё считается из собственной базы — без сторонних счётчиков.
//
// Голос и стиль — не украшение: у каждого канала свой нейроголос (бесплатный
// Edge TTS), свой темп речи и своя палитра рендера. Иначе 50 каналов выглядят
// как один канал, размноженный 50 раз, — а это ровно то, что YouTube называет
// inauthentic content.
// ─────────────────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import { db, getSettings, nowIso } from '../core/db.js';
import { log } from '../core/logger.js';
import { clamp, num, parseJson, uid } from '../core/utils.js';
import { PALETTES } from './scene.js';
import { channelLadder, channelHistory, channelRevenue, snapshotChannels } from './monetize.js';
import { channelOriginality } from './originality.js';
import { generateIdeas } from './brain.js';

const DAY = 86400000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

// ── Голоса ───────────────────────────────────────────────────────────────────
// Бесплатные нейроголоса Edge TTS. Список короткий намеренно: это голоса,
// которые действительно есть в сервисе и хорошо звучат по-русски. Экзотический
// id, которого нет в сервисе, ломает озвучку на середине серии — поэтому
// произвольный id принимается только в формате xx-XX-…Neural и проверяется
// предпрослушиванием.
export const VOICE_CATALOG = [
  { id: 'ru-narrator', voice: 'ru-RU-DmitryNeural', label: 'Дмитрий — спокойный рассказчик', lang: 'ru', gender: 'm', mood: 'документальный, ровный' },
  { id: 'ru-female', voice: 'ru-RU-SvetlanaNeural', label: 'Светлана — тёплый женский', lang: 'ru', gender: 'f', mood: 'мягкий, доверительный' },
  { id: 'ru-dariya', voice: 'ru-RU-DariyaNeural', label: 'Дарья — энергичный женский', lang: 'ru', gender: 'f', mood: 'динамичный, молодой' },
  { id: 'ru-sergey', voice: 'ru-RU-SergeyNeural', label: 'Сергей — низкий мужской', lang: 'ru', gender: 'm', mood: 'глубокий, «кино»' },
  { id: 'en-narrator', voice: 'en-US-AndrewMultilingualNeural', label: 'Andrew — English narrator', lang: 'en', gender: 'm', mood: 'neutral, documentary' },
  { id: 'en-female', voice: 'en-US-AvaMultilingualNeural', label: 'Ava — English female', lang: 'en', gender: 'f', mood: 'warm, friendly' },
  { id: 'en-emma', voice: 'en-US-EmmaMultilingualNeural', label: 'Emma — English bright', lang: 'en', gender: 'f', mood: 'bright, energetic' },
  { id: 'en-brian', voice: 'en-US-BrianMultilingualNeural', label: 'Brian — English deep', lang: 'en', gender: 'm', mood: 'deep, cinematic' },
];

export function voiceInfo(voiceId) {
  const id = String(voiceId || '').trim();
  const known = VOICE_CATALOG.find((v) => v.id === id || v.voice.toLowerCase() === id.toLowerCase());
  if (known) return { id: known.id, voice: known.voice, label: known.label, lang: known.lang, gender: known.gender, mood: known.mood, custom: false };
  if (/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(id)) {
    return { id, voice: id, label: id, lang: id.slice(0, 2), gender: '', mood: 'свой голос', custom: true };
  }
  return null;
}

export function listVoices() {
  const settings = getSettings();
  return {
    voices: VOICE_CATALOG,
    defaultVoice: voiceInfo(settings.tts_voice_id || process.env.TTS_VOICE_ID || 'ru-narrator')?.id || 'ru-narrator',
    presets: STYLE_PRESETS,
    applied: db.prepare("SELECT COUNT(*) c FROM accounts WHERE voice IS NOT NULL AND voice <> ''").get()?.c || 0,
    accounts: db.prepare('SELECT COUNT(*) c FROM accounts').get()?.c || 0,
  };
}

// ── Стиль ────────────────────────────────────────────────────────────────────
// Палитра — это узнаваемость в ленте: у зрителя должно складываться «это тот
// канал». Темп речи и подача — вторая половина индивидуальности.
export const STYLE_PRESETS = [
  { id: 'violet', label: 'Фиолетовый неон', palette: 0 },
  { id: 'magenta', label: 'Пурпурный закат', palette: 1 },
  { id: 'indigo', label: 'Индиго', palette: 2 },
  { id: 'deep', label: 'Глубокая ночь', palette: 3 },
  { id: 'plum', label: 'Сливовый', palette: 4 },
  { id: 'teal', label: 'Бирюза', palette: 5 },
  { id: 'amber', label: 'Янтарь', palette: 6 },
  { id: 'crimson', label: 'Багровый', palette: 7 },
  { id: 'emerald', label: 'Изумруд', palette: 8 },
  { id: 'ice', label: 'Лёд', palette: 9 },
  { id: 'mono', label: 'Монохром', palette: 10 },
];

const PACES = { slow: -8, calm: -4, normal: 0, brisk: 6, fast: 12 };

export function normalizeStyle(raw) {
  const src = typeof raw === 'string' ? parseJson(raw, {}) : (raw || {});
  const preset = STYLE_PRESETS.find((p) => p.id === src.preset || p.palette === Number(src.palette));
  const palette = clamp(Math.round(num(src.palette, preset?.palette ?? 0)), 0, PALETTES.length - 1);
  const paceKey = Object.keys(PACES).includes(String(src.pace)) ? String(src.pace) : 'normal';
  const rate = clamp(num(src.rate, PACES[paceKey]), -20, 20);
  return {
    preset: preset?.id || `palette-${palette}`,
    palette,
    pace: paceKey,
    rate,
    pitch: clamp(num(src.pitch, 0), -10, 10),
    caption: ['clean', 'bold', 'boxed'].includes(src.caption) ? src.caption : 'clean',
    cta: String(src.cta || '').slice(0, 80),
  };
}

/** Что применить к рендеру и озвучке конкретного канала. */
export function renderProfile(accountId) {
  if (!accountId) return { palette: null, rate: 0, pitch: 0, voiceId: null };
  const row = db.prepare('SELECT voice, style, language FROM accounts WHERE id = ?').get(accountId);
  if (!row) return { palette: null, rate: 0, pitch: 0, voiceId: null };
  const style = normalizeStyle(row.style);
  return { palette: style.palette, rate: style.rate, pitch: style.pitch, voiceId: row.voice || null, language: row.language || null };
}

// ── Профиль канала ───────────────────────────────────────────────────────────
export function accountProfile(account) {
  const row = typeof account === 'string' ? db.prepare('SELECT * FROM accounts WHERE id = ?').get(account) : account;
  if (!row) return null;
  const style = normalizeStyle(row.style);
  const voice = voiceInfo(row.voice) || voiceInfo('ru-narrator');
  const project = row.project_id ? db.prepare('SELECT id, name, niche, tone FROM projects WHERE id = ?').get(row.project_id) : null;
  return {
    id: row.id,
    platform: row.platform,
    handle: row.handle,
    displayName: row.display_name,
    avatarHue: num(row.avatar_hue, 270),
    status: row.status,
    quality: num(row.quality, 80),
    topic: row.topic || '',
    language: row.language || 'ru',
    visualStyle: row.visual_style || '',
    persona: parseJson(row.persona, {}),
    notes: row.notes || '',
    followers: num(row.followers, 0),
    voice: { ...voice, rate: style.rate, pitch: style.pitch },
    style,
    goals: { subscribers: num(row.goal_subscribers, 0), viewsMonth: num(row.goal_views_month, 0) },
    limits: { dailyLimit: num(row.daily_limit, 3), minGapMin: num(row.min_gap_min, 90), window: `${row.window_start || '09:00'}–${row.window_end || '23:00'}`, timezone: row.timezone || 'Europe/Moscow' },
    ypp: { tier: row.ypp_tier || '', since: row.ypp_since || null, strikes: num(row.strikes, 0) },
    // режим ведения: auto | review | steps | manual, '' = как в настройках
    control: row.control_mode || '',
    project,
  };
}

/** PATCH профиля канала: голос, стиль, тема, цели. Валидируем всё на входе. */
export function updateChannel(accountId, patch = {}) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
  if (!row) throw new Error('Канал не найден');
  const sets = [];
  const args = [];
  const push = (sql, value) => { sets.push(sql); args.push(value); };

  if ('voice' in patch) {
    if (patch.voice === null || patch.voice === '') push('voice = ?', null);
    else {
      const info = voiceInfo(patch.voice);
      if (!info) throw new Error('Неизвестный голос: используйте голос из списка или id вида ru-RU-…Neural');
      push('voice = ?', info.id);
    }
  }
  if ('style' in patch) push('style = ?', JSON.stringify(normalizeStyle(patch.style)));
  if ('topic' in patch) push('topic = ?', String(patch.topic || '').slice(0, 300));
  if ('language' in patch) push('language = ?', String(patch.language || 'ru').slice(0, 12));
  if ('visual_style' in patch) push('visual_style = ?', String(patch.visual_style || '').slice(0, 120));
  if ('persona' in patch) push('persona = ?', JSON.stringify(patch.persona || {}));
  if ('goal_subscribers' in patch) push('goal_subscribers = ?', Math.max(0, Math.round(num(patch.goal_subscribers, 0))));
  if ('goal_views_month' in patch) push('goal_views_month = ?', Math.max(0, Math.round(num(patch.goal_views_month, 0))));
  if ('ypp_tier' in patch) {
    const tier = ['', 'fan', 'ads'].includes(String(patch.ypp_tier)) ? String(patch.ypp_tier) : '';
    push('ypp_tier = ?', tier);
    push('ypp_since = ?', tier ? (patch.ypp_since || row.ypp_since || nowIso().slice(0, 10)) : null);
  }
  if ('strikes' in patch) push('strikes = ?', clamp(Math.round(num(patch.strikes, 0)), 0, 3));
  if ('notes' in patch) push('notes = ?', String(patch.notes || '').slice(0, 1000));
  if ('control_mode' in patch) {
    const mode = String(patch.control_mode || '');
    push('control_mode = ?', ['auto', 'review', 'steps', 'manual'].includes(mode) ? mode : null);
  }

  if (!sets.length) return accountProfile(row);
  push('updated_at = ?', nowIso());
  db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).run(...args, accountId);
  const changed = Object.keys(patch).filter((k) => k in patch).join(', ');
  log({
    level: 'info', actor: 'channels', action: 'channel.updated', entityType: 'account', entityId: accountId,
    message: `Настройки канала обновлены: ${changed}`,
    meta: { voice: patch.voice, style: patch.style },
  });
  return accountProfile(db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId));
}

// ── Пульт: все каналы одним экраном ──────────────────────────────────────────
function aggregate(rows) {
  const map = new Map();
  for (const r of rows) map.set(r.account_id, r);
  return map;
}

export function desk({ projectId = null, platform = null, status = null, search = '', sort = 'views', stage = null } = {}) {
  // снимок за сегодня делаем здесь же: пульт должен показывать движение, даже
  // если фоновый тик ещё не успел записать строку
  snapshotChannels();

  const where = [];
  const args = [];
  if (projectId) { where.push('project_id = ?'); args.push(projectId); }
  if (platform) { where.push('platform = ?'); args.push(platform); }
  if (status) { where.push('status = ?'); args.push(status); }
  const accounts = db.prepare(`SELECT * FROM accounts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY followers DESC`).all(...args);

  const cur = aggregate(db.prepare(`
    SELECT account_id, COALESCE(SUM(views),0) views, COUNT(*) posts, MAX(published_at) last_post
      FROM publications WHERE status = 'published' AND COALESCE(published_at, created_at) >= ?
     GROUP BY account_id`).all(iso(30)));
  const prev = aggregate(db.prepare(`
    SELECT account_id, COALESCE(SUM(views),0) views, COUNT(*) posts
      FROM publications WHERE status = 'published' AND COALESCE(published_at, created_at) >= ?
        AND COALESCE(published_at, created_at) < ?
     GROUP BY account_id`).all(iso(60), iso(30)));
  const inWork = aggregate(db.prepare(`
    SELECT account_id, COUNT(*) n FROM episodes
     WHERE status IN ('queued','generating','rendering','ready','review') AND COALESCE(account_id,'') <> ''
     GROUP BY account_id`).all());
  // идеи канала = свои + идеи проекта, ещё не разобранные ни одним каналом:
  // иначе у канала с общим брендом список выглядел бы пустым
  const ideas = new Map();
  const perAccount = db.prepare(`
    SELECT account_id, COUNT(*) n FROM ideas WHERE status = 'new' AND COALESCE(account_id,'') <> ''
     GROUP BY account_id`).all();
  for (const r of perAccount) ideas.set(r.account_id, Number(r.n) || 0);
  const shared = db.prepare(`
    SELECT p.id AS project_id, COUNT(*) n FROM ideas i JOIN projects p ON p.id = i.project_id
     WHERE i.status = 'new' AND COALESCE(i.account_id,'') = '' GROUP BY p.id`).all();
  const sharedMap = new Map(shared.map((r) => [r.project_id, Number(r.n) || 0]));
  const hist = db.prepare(`
    SELECT account_id, MIN(followers) lo, MAX(followers) hi, MIN(day) first_day, MAX(day) last_day, COUNT(*) days
      FROM channel_daily WHERE day >= ? GROUP BY account_id`).all(iso(30).slice(0, 10));
  const histMap = new Map(hist.map((h) => [h.account_id, h]));

  const rows = accounts.map((a) => {
    const profile = accountProfile(a);
    const c = cur.get(a.id) || { views: 0, posts: 0, last_post: null };
    const p = prev.get(a.id) || { views: 0, posts: 0 };
    const h = histMap.get(a.id);
    const ladder = channelLadder(a);
    const revenue = channelRevenue(a, ladder);
    const plan = num(a.daily_limit, 3) * 30 * 0.5; // половина лимита — реалистичный темп
    const daysSince = c.last_post ? Math.floor((Date.now() - new Date(c.last_post).getTime()) / DAY) : null;
    return {
      id: a.id,
      handle: a.handle,
      displayName: a.display_name,
      platform: a.platform,
      avatarHue: num(a.avatar_hue, 270),
      status: a.status,
      topic: profile.topic,
      language: profile.language,
      control: profile.control || '',
      controlLabel: { auto: 'автоматически', review: 'с одобрением', steps: 'пошагово', manual: 'вручную' }[profile.control] || 'как в настройках',
      voice: profile.voice,
      style: profile.style,
      followers: num(a.followers, 0),
      followers30: h ? (num(h.hi, 0) - num(h.lo, 0)) : 0,
      followersDays: h ? num(h.days, 0) : 0,
      goals: profile.goals,
      views30: num(c.views, 0),
      viewsPrev30: num(p.views, 0),
      trend: num(p.views, 0) > 0 ? Math.round(((num(c.views, 0) - num(p.views, 0)) / num(p.views, 0)) * 100) : null,
      posts30: num(c.posts, 0),
      planPosts30: Math.round(plan),
      inWork: inWork.get(a.id)?.n || 0,
      ideas: (ideas.get(a.id) || 0) + (sharedMap.get(a.project_id) || 0),
      lastPostAt: c.last_post,
      daysSincePost: daysSince,
      revenue30: revenue.rub,
      revenueEstimated: revenue.estimated,
      monetization: ladder && {
        stage: ladder.stage,
        etaDays: ladder.etaDays ?? null,
        etaDate: ladder.etaDate || null,
        next: ladder.next || null,
        progress: (ladder.progress || []).map((x) => ({ key: x.key, label: x.label, have: x.have, need: x.need, pct: x.pct, done: x.done })),
        note: ladder.notes?.[0] || '',
      },
      health: healthOf({ daysSince, posts30: num(c.posts, 0), plan, status: a.status, quality: num(a.quality, 80), strikes: num(a.strikes, 0) }),
      nextAction: nextActionFor({
        daysSince, posts30: num(c.posts, 0), plan, ladder,
        inWork: inWork.get(a.id)?.n || 0,
        ideas: (ideas.get(a.id) || 0) + (sharedMap.get(a.project_id) || 0),
        status: a.status,
      }),
    };
  });

  // фильтры по вычисленным полям (их нет в SQL — считаем в памяти)
  const q = String(search || '').trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (stage && String(r.monetization?.stage || '') !== stage) return false;
    if (!q) return true;
    return `${r.handle} ${r.displayName} ${r.topic}`.toLowerCase().includes(q);
  });
  const sorters = {
    views: (a, b) => b.views30 - a.views30,
    followers: (a, b) => b.followers - a.followers,
    growth: (a, b) => (b.trend ?? -1e9) - (a.trend ?? -1e9),
    revenue: (a, b) => b.revenue30 - a.revenue30,
    money: (a, b) => (a.monetization?.etaDays ?? 1e9) - (b.monetization?.etaDays ?? 1e9),
    name: (a, b) => String(a.handle).localeCompare(String(b.handle), 'ru'),
  };
  filtered.sort(sorters[sort] || sorters.views);

  const totals = rows.reduce((acc, r) => {
    acc.views30 += r.views30;
    acc.viewsPrev30 += r.viewsPrev30;
    acc.followers += r.followers;
    acc.posts30 += r.posts30;
    acc.inWork += r.inWork;
    acc.revenue30 += r.revenue30;
    if (['ads', 'ready_ads', 'subscriptions', 'gifts'].includes(r.monetization?.stage)) acc.monetized += 1;
    if (['ready_ads', 'ready_fan'].includes(r.monetization?.stage)) acc.ready += 1;
    if (r.health.status === 'attention') acc.attention += 1;
    return acc;
  }, { accounts: rows.length, views30: 0, viewsPrev30: 0, followers: 0, posts30: 0, inWork: 0, revenue30: 0, monetized: 0, ready: 0, attention: 0 });
  totals.trend = totals.viewsPrev30 > 0 ? Math.round(((totals.views30 - totals.viewsPrev30) / totals.viewsPrev30) * 100) : null;

  const byPlatform = ['youtube', 'instagram', 'tiktok', 'reels'].map((p) => {
    const list = rows.filter((r) => r.platform === p);
    return {
      platform: p,
      accounts: list.length,
      followers: list.reduce((a, r) => a + r.followers, 0),
      views30: list.reduce((a, r) => a + r.views30, 0),
      monetized: list.filter((r) => ['ads', 'ready_ads', 'subscriptions', 'gifts'].includes(r.monetization?.stage)).length,
    };
  }).filter((p) => p.accounts > 0);

  return {
    accounts: filtered,
    total: rows.length,
    shown: filtered.length,
    totals,
    byPlatform,
    sort,
    availableSorts: Object.keys(sorters),
    generatedAt: nowIso(),
  };
}

function healthOf({ daysSince, posts30, plan, status, quality, strikes }) {
  if (status === 'blocked') return { status: 'blocked', score: 0, note: 'Заблокирован площадкой' };
  let score = 100;
  const reasons = [];
  if (daysSince == null) { score -= 45; reasons.push('нет публикаций'); }
  else if (daysSince > 14) { score -= 40; reasons.push(`${daysSince} дн. без публикаций`); }
  else if (daysSince > 7) { score -= 20; reasons.push('неделя без публикаций'); }
  if (plan > 0) {
    const fill = posts30 / plan;
    if (fill < 0.4) { score -= 25; reasons.push('план не выполняется'); }
    else if (fill < 0.8) score -= 10;
  }
  if (quality < 60) { score -= 10; reasons.push('низкое качество'); }
  if (strikes > 0) { score -= 30; reasons.push('страйки'); }
  score = clamp(score, 0, 100);
  return {
    status: score >= 70 ? 'healthy' : score >= 45 ? 'attention' : 'risk',
    score,
    note: reasons.length ? reasons.join(', ') : 'в графике',
  };
}

function nextActionFor({ daysSince, posts30, plan, ladder, inWork, ideas, status }) {
  if (status === 'blocked') return { key: 'unblock', label: 'Разобрать блокировку в аккаунтах' };
  if (daysSince == null || daysSince > 7) return { key: 'post', label: 'Выпустить ролик: канал простаивает' };
  if (inWork > 0) return { key: 'wait', label: `Ждём ${inWork} в конвейере` };
  if (plan > 0 && posts30 < plan * 0.6) return { key: 'plan', label: 'Добрать темп публикаций' };
  if (!ladder || ladder.stage === 'building') {
    const gap = (ladder?.progress || []).filter((p) => !p.done).sort((a, b) => b.pct - a.pct)[0];
    if (gap) return { key: 'monetize', label: `До денег: ${gap.label} — ${Math.round(gap.pct)}%` };
  }
  if (ideas < 3) return { key: 'ideas', label: 'Мало идей — пополнить библиотеку' };
  if (ladder?.etaDays != null && ladder.etaDays <= 30) return { key: 'push', label: `Близко к монетизации: ~${ladder.etaDays} дн.` };
  return { key: 'scale', label: 'Темп в норме — можно поднимать охват' };
}

// ── Досье канала ─────────────────────────────────────────────────────────────
export function dossier(accountId, { days = 30 } = {}) {
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
  if (!account) return null;
  const profile = accountProfile(account);
  const ladder = channelLadder(account);
  const revenue = channelRevenue(account, ladder);
  const history = channelHistory(accountId, { days });
  const posts = db.prepare(`
    SELECT p.id, p.platform, p.title, p.url, p.views, p.likes, p.comments, p.shares, p.saves,
           p.watch_avg, p.published_at, p.scheduled_at, p.status, p.episode_id, e.title AS episode_title
      FROM publications p LEFT JOIN episodes e ON e.id = p.episode_id
     WHERE p.account_id = ? ORDER BY COALESCE(p.published_at, p.scheduled_at, p.created_at) DESC LIMIT 12
  `).all(accountId);
  const ideas = db.prepare(`
    SELECT id, title, hook, angle, format, score, status, created_at FROM ideas
     WHERE status = 'new' AND (account_id = ? OR (COALESCE(account_id,'') = '' AND project_id = ?))
     ORDER BY score DESC LIMIT 6
  `).all(accountId, account.project_id || '');
  const planned = db.prepare(`
    SELECT COUNT(*) c FROM episodes WHERE account_id = ? AND status IN ('queued','generating','rendering','ready','review')
  `).get(accountId)?.c || 0;
  const originality = channelOriginality(accountId);
  const competitors = db.prepare(`
    SELECT id, handle, name, platform, followers, avg_views, last_checked_at, niche FROM competitors
     WHERE account_id = ? OR (COALESCE(account_id,'') = '' AND COALESCE(project_id,'') = ?)
     ORDER BY followers DESC LIMIT 8
  `).all(accountId, account.project_id || '');
  const totals = db.prepare(`
    SELECT COALESCE(SUM(views),0) views, COALESCE(SUM(likes),0) likes, COALESCE(SUM(comments),0) comments, COUNT(*) posts
      FROM publications WHERE account_id = ? AND status = 'published'
  `).get(accountId) || {};
  const posts30 = db.prepare(`
    SELECT COUNT(*) c FROM publications
     WHERE account_id = ? AND status = 'published' AND COALESCE(published_at, created_at) >= ?
  `).get(accountId, iso(30))?.c || 0;

  const actions = [];
  if (!account.voice) actions.push({ key: 'voice', label: 'Выбрать голос канала — сейчас звучит как все', href: `#/desk/${accountId}` });
  if (!account.visual_style && !normalizeStyle(account.style).palette) actions.push({ key: 'style', label: 'Задать палитру: канал должен узнаваться в ленте' });
  if (!ladder || ladder.stage === 'building') {
    const gap = (ladder?.progress || []).filter((p) => !p.done).sort((a, b) => b.pct - a.pct)[0];
    if (gap) actions.push({ key: 'monetize', label: `${gap.label}: ${gap.have} из ${gap.need} (${Math.round(gap.pct)}%)` });
  }
  if (originality.avg != null && originality.avg >= 50) actions.push({ key: 'originality', label: 'Тексты слишком похожи на прошлые — сменить угол и героя' });
  if (!competitors.length) actions.push({ key: 'competitors', label: 'Добавить 3–5 конкурентов: без них не видно, что работает в нише' });
  if (ideas.length < 3) actions.push({ key: 'ideas', label: 'Пополнить библиотеку идей именно для этого канала' });
  if (!actions.length) actions.push({ key: 'ok', label: 'Канал в порядке — держим темп и масштабируем то, что заходит' });

  return {
    profile,
    monetization: ladder,
    revenue: { ...revenue, window: `${days} дн.` },
    history,
    posts,
    ideas,
    competitors,
    originality,
    inWork: planned,
    totals: { views: num(totals.views, 0), likes: num(totals.likes, 0), comments: num(totals.comments, 0), posts: num(totals.posts, 0) },
    actions,
    health: healthOf({
      daysSince: posts[0]?.published_at ? Math.floor((Date.now() - new Date(posts[0].published_at).getTime()) / DAY) : null,
      posts30: num(posts30, 0),
      plan: num(account.daily_limit, 3) * 30 * 0.5,
      status: account.status,
      quality: num(account.quality, 80),
      strikes: num(account.strikes, 0),
    }),
  };
}

// ── Идеи под конкретный канал ────────────────────────────────────────────────
/**
 * Идеи для канала: тема и персона канала важнее бренда проекта, а уже
 * использованные заголовки исключаются — иначе 50 каналов получат одинаковые
 * темы и YouTube увидит ферму.
 */
export function channelIdeas(accountId, { count = 6, useAi = false } = {}) {
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
  if (!account) throw new Error('Канал не найден');
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(account.project_id)
    || { id: account.project_id || 'none', name: account.display_name, niche: 'stories' };
  const profile = accountProfile(account);
  const existing = db.prepare(`
    SELECT title FROM ideas WHERE status <> 'rejected' AND (account_id = ? OR project_id = ?)
    UNION SELECT title FROM episodes WHERE account_id = ?
  `).all(accountId, project.id, accountId).map((r) => r.title);
  const packed = [
    ...generateIdeas({ ...project, name: profile.topic || project.name }, {
      count,
      exclude: existing,
      seedTopics: profile.topic ? [profile.topic] : [],
    }),
    ...generateIdeas({ ...project, name: account.display_name }, { count: Math.max(1, count - 3), exclude: existing }),
  ].slice(0, count * 2);

  const fresh = [];
  const seen = new Set(existing.map((t) => String(t).toLowerCase()));
  for (const idea of packed) {
    const key = String(idea.title).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(idea);
    if (fresh.length >= count) break;
  }

  const insert = db.prepare(`
    INSERT INTO ideas (id, project_id, account_id, title, hook, angle, format, tags, score, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
  `);
  const created = [];
  for (const idea of fresh) {
    const id = uid('id_');
    insert.run(id, project.id, accountId, idea.title, idea.hook, idea.angle, idea.format,
      JSON.stringify(idea.tags || []), Math.round(num(idea.score, 50)), profile.topic ? 'channel' : (idea.source || 'template'), nowIso());
    created.push({ id, ...idea });
  }
  log({
    level: 'info', actor: 'channels', action: 'channel.ideas', entityType: 'account', entityId: accountId,
    message: `Идеи для канала ${account.handle}: добавлено ${created.length}`,
    meta: { count: created.length, ai: Boolean(useAi) },
  });
  return { created, accounts: created.length, existing: existing.length };
}

// ── Предпрослушивание голоса ─────────────────────────────────────────────────
// Выбрать голос «по описанию» невозможно: нужно услышать. Предпросмотр идёт
// напрямую через Edge TTS (он бесплатный и без ключа), кэшируется в памяти —
// при настройке 50 каналов это десятки прослушиваний без повторного синтеза.
const PREVIEW_TEXT = 'Этот голос будет читать ваши ролики. Проверьте темп и интонацию — и сохраните, если звучит как надо.';
const previewCache = new Map();
const PREVIEW_CACHE_MAX = 64;

// Пауза после сбоя: если Edge TTS недоступен (403 из закрытой сети, нет DNS,
// провайдер лежит), каждый клик «послушать» — это пять секунд ожидания и
// новая попытка. Запоминаем отказ на 60 секунд и отвечаем сразу с понятным
// текстом «провайдер недоступен, повторим через минуту».
const SYNTH_FAIL_PAUSE_MS = 60000;
let synthDownUntil = 0;
let synthDownMessage = '';

export async function voicePreview({ voiceId, rate = 0, text = null } = {}) {
  const info = voiceInfo(voiceId) || voiceInfo('ru-narrator');
  const phrase = String(text || PREVIEW_TEXT).slice(0, 240);
  const key = crypto.createHash('sha1').update(`${info.id}|${Math.round(num(rate, 0))}|${phrase}`).digest('hex').slice(0, 16);
  if (previewCache.has(key)) return { ok: true, buffer: previewCache.get(key), cached: true, voice: info, mime: 'audio/mpeg' };
  if (Date.now() < synthDownUntil) {
    return { ok: false, reason: 'synth_unavailable', voice: info, retryInSec: Math.ceil((synthDownUntil - Date.now()) / 1000), message: synthDownMessage };
  }
  try {
    const edge = await import('../providers/tts/edge.js');
    const out = await edge.synthesize({ text: phrase, voiceId: info.id, rate: num(rate, 0), pitch: 0 });
    const buffer = out?.audioBuffer || out?.buffer || null;
    if (!buffer || !buffer.length) {
      synthDownUntil = Date.now() + SYNTH_FAIL_PAUSE_MS;
      synthDownMessage = 'Сервис озвучки не вернул звук — попробуйте другой голос или повторите через минуту.';
      return { ok: false, reason: 'synth_empty', voice: info, message: synthDownMessage };
    }
    synthDownUntil = 0;
    if (previewCache.size >= PREVIEW_CACHE_MAX) previewCache.delete(previewCache.keys().next().value);
    previewCache.set(key, buffer);
    return { ok: true, buffer, cached: false, bytes: buffer.length, voice: info, mime: 'audio/mpeg' };
  } catch (err) {
    synthDownUntil = Date.now() + SYNTH_FAIL_PAUSE_MS;
    synthDownMessage = `Озвучка сейчас недоступна (${String(err.message || err).slice(0, 120)}). Пробуем ещё через минуту — можно выбрать голос без прослушивания, он сохранится.`;
    return { ok: false, reason: 'synth_failed', voice: info, message: synthDownMessage };
  }
}

/** Палитры для интерфейса: превью стиля рисуется прямо в браузере. */
export function styleOptions() {
  return {
    presets: STYLE_PRESETS.map((p) => ({
      ...p,
      colors: PALETTES[p.palette] ? [PALETTES[p.palette].a, PALETTES[p.palette].b, PALETTES[p.palette].accent] : [],
    })),
    paces: Object.entries(PACES).map(([id, rate]) => ({ id, rate })),
    captions: ['clean', 'bold', 'boxed'],
  };
}

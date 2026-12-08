// ─────────────────────────────────────────────────────────────────────────────
// Competitors Engine — изучение чужих каналов и «лучших решений» без копипаста.
//
// Что делает:
//   1) принимает канал по ссылке/@handle и снимает публичные цифры через
//      YouTube Data API (бесплатная квота 10 000 единиц в сутки — здесь тратится
//      ~3 единицы на канал, то есть сотни проверок в день);
//   2) хранит снимок в день → видно, кто растёт, а кто стоит;
//   3) разбирает последние ролики через бесплатную языковую модель: форматы,
//      хуки, ритм публикаций, чего в нише не хватает — и выдаёт идеи под НАШ
//      канал, а не «повтори за ними» (иначе это reused content и потеря канала);
//   4) складывает лучшие находки в общий дайджест по портфелю.
//
// Instagram и TikTok публичных API для этого не дают без бизнес-аккаунта, поэтому
// для них — ручной ввод цифр (30 секунд раз в неделю) и тот же ИИ-разбор по
// заголовкам, который владелец вставляет сам.
// ─────────────────────────────────────────────────────────────────────────────
import { db, getSettings, nowIso } from '../core/db.js';
import { log } from '../core/logger.js';
import { num, parseJson, uid } from '../core/utils.js';
import { overlap } from './originality.js';

const DAY = 86400000;
const API = 'https://www.googleapis.com/youtube/v3';

export const PLATFORM_ALIASES = { youtube: 'youtube', yt: 'youtube', instagram: 'instagram', ig: 'instagram', tiktok: 'tiktok', tt: 'tiktok', reels: 'instagram' };

function apiKey() {
  return process.env.YOUTUBE_API_KEY || getSettings().youtube_api_key || '';
}

export function apiKeyStatus() {
  const key = apiKey();
  return {
    configured: Boolean(key),
    source: process.env.YOUTUBE_API_KEY ? 'env' : (key ? 'settings' : null),
    hint: key ? '' : 'Вставьте ключ YouTube Data API v3 (бесплатно, 10 000 единиц в сутки) — тогда цифры конкурентов подтягиваются сами. Без ключа работает ручной ввод.',
  };
}

/** Разбираем всё, что пользователь вставил: ссылку, @handle, id канала. */
export function parseHandle(raw, platform = 'youtube') {
  const value = String(raw || '').trim();
  const p = PLATFORM_ALIASES[String(platform || 'youtube').toLowerCase()] || 'youtube';
  if (!value) throw new Error('Укажите канал: ссылку или @handle');
  if (p !== 'youtube') {
    const handle = value.replace(/^https?:\/\/(www\.)?(instagram\.com|tiktok\.com)\//i, '').replace(/[/?].*$/, '').replace(/^@/, '');
    return { platform: p, handle: handle || value, externalId: null };
  }
  const channelId = value.match(/channel\/(UC[\w-]{20,})/i)?.[1] || (/^UC[\w-]{20,}$/.test(value) ? value : null);
  if (channelId) return { platform: 'youtube', handle: channelId, externalId: channelId };
  const handle = value
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.|m\.)?youtube\.com\/?/i, '')
    .replace(/^(c|user|@)\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '')
    .trim();
  if (!handle) throw new Error('Не удалось разобрать ссылку на канал');
  return { platform: 'youtube', handle: handle.startsWith('@') ? handle : `@${handle}`, externalId: null };
}

async function ytGet(pathname, params) {
  const key = apiKey();
  if (!key) throw new Error('no_key');
  const url = new URL(`${API}/${pathname}`);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, String(v));
  url.searchParams.set('key', key);
  const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`YouTube API ${res.status}: ${text.slice(0, 160)}`);
  }
  return res.json();
}

/** Публичные цифры чужого канала и его последних роликов. */
export async function fetchYoutube(handle, externalId = null) {
  const params = { part: 'snippet,statistics,contentDetails' };
  if (externalId) params.id = externalId;
  else if (String(handle).startsWith('@')) params.forHandle = handle;
  else params.forUsername = String(handle).replace(/^@/, '');
  let data = await ytGet('channels', params);
  if (!data.items?.length && !externalId && String(handle).startsWith('@')) {
    // старые каналы живут по forUsername, новые — по forHandle: пробуем оба,
    // прежде чем сказать «не найден»
    data = await ytGet('channels', { part: 'snippet,statistics,contentDetails', forUsername: String(handle).replace(/^@/, '') });
  }
  const ch = data.items?.[0];
  if (!ch) throw new Error('Канал не найден по ссылке или @handle');

  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  let videos = [];
  if (uploads) {
    const list = await ytGet('playlistItems', { part: 'snippet', playlistId: uploads, maxResults: 12 });
    const ids = (list.items || []).map((i) => i.snippet?.resourceId?.videoId).filter(Boolean);
    if (ids.length) {
      const vids = await ytGet('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: 12 });
      videos = (vids.items || []).map((v) => ({
        id: v.id,
        title: v.snippet?.title || '',
        publishedAt: v.snippet?.publishedAt || null,
        views: num(v.statistics?.viewCount, 0),
        likes: num(v.statistics?.likeCount, 0),
        comments: num(v.statistics?.commentCount, 0),
        durationSec: isoDuration(v.contentDetails?.duration),
        url: `https://youtube.com/watch?v=${v.id}`,
      }));
    }
  }
  const followers = num(ch.statistics?.subscriberCount, 0);
  const totalViews = num(ch.statistics?.viewCount, 0);
  const avgViews = videos.length ? Math.round(videos.reduce((a, v) => a + v.views, 0) / videos.length) : 0;
  const days = videos.length > 1 && videos[videos.length - 1].publishedAt
    ? Math.max(1, (new Date(videos[0].publishedAt).getTime() - new Date(videos[videos.length - 1].publishedAt).getTime()) / DAY)
    : 0;
  return {
    externalId: ch.id,
    handle: ch.snippet?.customUrl || handle,
    name: ch.snippet?.title || handle,
    followers,
    totalViews,
    videoCount: num(ch.statistics?.videoCount, 0),
    avgViews,
    postsWeek: days ? Math.round(((videos.length - 1) / days) * 7 * 10) / 10 : 0,
    lastVideoAt: videos[0]?.publishedAt || null,
    videos,
    source: 'api',
  };
}

function isoDuration(iso) {
  const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (num(m[1], 0) * 3600) + (num(m[2], 0) * 60) + num(m[3], 0);
}

function snapshot(competitorId, { followers, views, posts, avgViews, meta = {} }) {
  const day = nowIso().slice(0, 10);
  db.prepare(`
    INSERT INTO competitor_snapshots (id, competitor_id, day, followers, views, posts, avg_views, meta, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(competitor_id, day) DO UPDATE SET
      followers = excluded.followers, views = excluded.views, posts = excluded.posts,
      avg_views = excluded.avg_views, meta = excluded.meta
  `).run(uid('cs_'), competitorId, day, num(followers, 0), num(views, 0), num(posts, 0), num(avgViews, 0), JSON.stringify(meta), nowIso());
}

/** Добавить конкурента: цифры сразу подтягиваются, если есть ключ. */
export async function addCompetitor({ url = '', platform = 'youtube', name = '', niche = '', projectId = null, accountId = null, notes = '', followers = 0, avgViews = 0, postsWeek = 0 } = {}) {
  const parsed = parseHandle(url, platform);
  const existing = db.prepare('SELECT * FROM competitors WHERE platform = ? AND handle = ?').get(parsed.platform, parsed.handle);
  if (existing) return { id: existing.id, exists: true, competitor: readCompetitor(existing) };

  const id = uid('cmp_');
  let fetched = null;
  let warning = '';
  if (parsed.platform === 'youtube') {
    if (apiKey()) {
      try { fetched = await fetchYoutube(parsed.handle, parsed.externalId); } catch (err) { warning = String(err.message || err); }
    } else {
      warning = 'Ключ YouTube API не задан — сохранены ручные цифры.';
    }
  }
  const now = nowIso();
  db.prepare(`
    INSERT INTO competitors (id, platform, handle, name, niche, external_id, followers, avg_views, posts_week,
      last_video_at, top_videos, notes, analysis, project_id, account_id, last_checked_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)
  `).run(
    id, parsed.platform,
    fetched?.handle || parsed.handle,
    fetched?.name || String(name || '').slice(0, 120) || parsed.handle,
    String(niche || '').slice(0, 80),
    fetched?.externalId || parsed.externalId || null,
    fetched?.followers ?? num(followers, 0),
    fetched?.avgViews ?? num(avgViews, 0),
    fetched?.postsWeek ?? num(postsWeek, 0),
    fetched?.lastVideoAt || null,
    JSON.stringify(fetched?.videos?.slice(0, 12) || []),
    String(notes || '').slice(0, 1000),
    projectId, accountId, fetched ? now : null, now, now,
  );
  snapshot(id, {
    followers: fetched?.followers ?? followers,
    views: fetched?.totalViews ?? 0,
    posts: fetched?.videoCount ?? 0,
    avgViews: fetched?.avgViews ?? avgViews,
    meta: { source: fetched ? 'api' : 'manual', videos: fetched?.videos?.length || 0 },
  });
  log({
    level: 'info', actor: 'competitors', action: 'competitor.added', entityType: 'competitor', entityId: id,
    message: `Конкурент добавлен: ${fetched?.name || parsed.handle}`,
    meta: { platform: parsed.platform, api: Boolean(fetched), warning },
  });
  return { id, exists: false, competitor: readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id)), warning };
}

function delta(id, days = 7) {
  const rows = db.prepare(`
    SELECT day, followers, views, avg_views FROM competitor_snapshots
     WHERE competitor_id = ? AND day >= ? ORDER BY day ASC
  `).all(id, new Date(Date.now() - days * DAY).toISOString().slice(0, 10));
  if (rows.length < 2) return { days: rows.length, followers: 0, views: 0, avgViews: 0 };
  const first = rows[0];
  const last = rows[rows.length - 1];
  return {
    days: rows.length,
    followers: (num(last.followers, 0) - num(first.followers, 0)),
    views: (num(last.views, 0) - num(first.views, 0)),
    avgViews: (num(last.avg_views, 0) - num(first.avg_views, 0)),
    span: `${first.day} → ${last.day}`,
  };
}

function readCompetitor(row) {
  if (!row) return null;
  const analysis = parseJson(row.analysis, {});
  return {
    id: row.id,
    platform: row.platform,
    handle: row.handle,
    name: row.name,
    niche: row.niche,
    url: row.platform === 'youtube'
      ? (String(row.external_id || '').startsWith('UC') ? `https://www.youtube.com/channel/${row.external_id}`
        : `https://www.youtube.com/${String(row.handle || '').startsWith('@') ? row.handle : `@${row.handle}`}`)
      : (row.platform === 'instagram' ? `https://www.instagram.com/${String(row.handle || '').replace(/^@/, '')}/` : `https://www.tiktok.com/@${String(row.handle || '').replace(/^@/, '')}`),
    followers: num(row.followers, 0),
    avgViews: num(row.avg_views, 0),
    postsWeek: num(row.posts_week, 0),
    lastVideoAt: row.last_video_at,
    videos: parseJson(row.top_videos, []),
    notes: row.notes || '',
    analysis,
    lastCheckedAt: row.last_checked_at,
    projectId: row.project_id,
    accountId: row.account_id,
    delta7: delta(row.id, 7),
    delta30: delta(row.id, 30),
  };
}

export function listCompetitors({ projectId = null, accountId = null } = {}) {
  const where = [];
  const args = [];
  if (projectId) { where.push('COALESCE(project_id, \'\') = ?'); args.push(projectId); }
  if (accountId) { where.push('COALESCE(account_id, \'\') = ?'); args.push(accountId); }
  const rows = db.prepare(`SELECT * FROM competitors ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY followers DESC`).all(...args);
  const items = rows.map(readCompetitor);
  return {
    items,
    total: items.length,
    api: apiKeyStatus(),
    analyzed: items.filter((i) => i.analysis?.at).length,
    growing: items.filter((i) => i.delta7.followers > 0).length,
    bestPractices: BEST_PRACTICES,
  };
}

/** Обновить цифры: API или ручной ввод. */
export async function refreshCompetitor(id) {
  const row = db.prepare('SELECT * FROM competitors WHERE id = ?').get(id);
  if (!row) throw new Error('Конкурент не найден');
  if (row.platform !== 'youtube' || !apiKey()) {
    snapshot(id, { followers: row.followers, views: 0, posts: 0, avgViews: row.avg_views, meta: { source: 'manual' } });
    return { ok: true, manual: true, competitor: readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id)) };
  }
  try {
    const fetched = await fetchYoutube(row.handle, row.external_id);
    db.prepare(`UPDATE competitors SET name = ?, handle = ?, external_id = ?, followers = ?, avg_views = ?,
      posts_week = ?, last_video_at = ?, top_videos = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`)
      .run(fetched.name, fetched.handle, fetched.externalId, fetched.followers, fetched.avgViews,
        fetched.postsWeek, fetched.lastVideoAt, JSON.stringify(fetched.videos || []), nowIso(), nowIso(), id);
    snapshot(id, { followers: fetched.followers, views: fetched.totalViews, posts: fetched.videoCount, avgViews: fetched.avgViews, meta: { source: 'api' } });
    db.prepare('UPDATE competitors SET avg_views = ? WHERE id = ?').run(fetched.avgViews, id);
    return { ok: true, competitor: readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id)) };
  } catch (err) {
    log({ level: 'warn', actor: 'competitors', action: 'competitor.refresh_failed', entityType: 'competitor', entityId: id, message: `Не обновлён: ${String(err.message || err).slice(0, 160)}` });
    return { ok: false, message: String(err.message || err), competitor: readCompetitor(row) };
  }
}

/** Ручное обновление цифр (Instagram/TikTok или канал без API). */
export function updateManual(id, { followers, avgViews, postsWeek, notes, name, niche, accountId } = {}) {
  const row = db.prepare('SELECT * FROM competitors WHERE id = ?').get(id);
  if (!row) throw new Error('Конкурент не найден');
  const next = {
    followers: followers != null ? Math.max(0, Math.round(num(followers, row.followers))) : row.followers,
    avg_views: avgViews != null ? Math.max(0, Math.round(num(avgViews, row.avg_views))) : row.avg_views,
    posts_week: postsWeek != null ? Math.max(0, num(postsWeek, row.posts_week)) : row.posts_week,
  };
  db.prepare(`UPDATE competitors SET followers = ?, avg_views = ?, posts_week = ?, notes = ?, name = ?, niche = ?,
    account_id = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`)
    .run(next.followers, next.avg_views, next.posts_week,
      notes != null ? String(notes).slice(0, 1000) : row.notes,
      name != null ? String(name).slice(0, 120) : row.name,
      niche != null ? String(niche).slice(0, 80) : row.niche,
      accountId !== undefined ? (accountId || null) : row.account_id,
      nowIso(), nowIso(), id);
  snapshot(id, { followers: next.followers, views: 0, posts: 0, avgViews: next.avg_views, meta: { source: 'manual' } });
  return readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id));
}

export function removeCompetitor(id) {
  const info = db.prepare('DELETE FROM competitors WHERE id = ?').run(id);
  db.prepare('DELETE FROM competitor_snapshots WHERE competitor_id = ?').run(id);
  return { removed: info.changes > 0 };
}

/**
 * ИИ-разбор конкурента. На вход — публичные заголовки, просмотры и ритм.
 * На выход — что у них работает, чего нет и 5 идей под НАШ канал с другим
 * углом: копировать формулировки нельзя (reused content).
 */
export async function analyzeCompetitor(id, { force = false } = {}) {
  const row = db.prepare('SELECT * FROM competitors WHERE id = ?').get(id);
  if (!row) throw new Error('Конкурент не найден');
  const current = parseJson(row.analysis, {});
  if (!force && current?.at && (Date.now() - new Date(current.at).getTime()) < 6 * 3600_000) {
    return { ok: true, cached: true, analysis: current, competitor: readCompetitor(row) };
  }
  const videos = parseJson(row.top_videos, []);
  const account = row.account_id ? db.prepare('SELECT handle, topic, display_name FROM accounts WHERE id = ?').get(row.account_id) : null;
  const llm = await import('../providers/llm.js');
  if (!llm.enabled()) {
    const fallback = heuristicAnalysis({ row, videos, account });
    db.prepare('UPDATE competitors SET analysis = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(fallback), nowIso(), id);
    return { ok: true, ai: false, analysis: fallback, competitor: readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id)) };
  }

  const prompt = [
    `Проанализируй YouTube-канал конкурента: ${row.name} (${row.handle}), ниша: ${row.niche || 'не указана'}.`,
    `Подписчиков: ${row.followers}, средние просмотры: ${row.avg_views}, публикаций в неделю: ${row.posts_week}.`,
    account ? `Наш канал: ${account.display_name} (@${account.handle}), тема: ${account.topic || 'не указана'}.` : 'Наш канал: тема не указана.',
    videos.length ? `Последние ролики (заголовок — просмотры):\n${videos.slice(0, 12).map((v) => `- ${v.title} — ${v.views}`).join('\n')}` : 'Список роликов недоступен: работай только с цифрами канала.',
    '',
    'Задачи:',
    '1) какие форматы и темы у них реально заходят (по просмотрам относительно среднего);',
    '2) какие приёмы в заголовках и хуках повторяются;',
    '3) ритм публикаций и что он даёт;',
    '4) чего в нише не хватает — где наш шанс;',
    '5) 5 идей под НАШ канал с другим углом (не копии их роликов, иначе это reused content и потеря монетизации);',
    '6) чего не делать: признаки шаблонного масс-продакшна и рискованные темы (здоровье, деньги, право — AI-персонам запрещено).',
    '',
    'Верни JSON: {"summary":"…","formats":[{"name":"…","why":"…"}],"hooks":["…"],"cadence":"…","gaps":["…"],"ideas":[{"title":"…","angle":"…"}],"avoid":["…"]}',
  ].join('\n');

  const res = await llm.completeJson({ prompt, maxTokens: 1100, temperature: 0.7, tag: 'competitors.analyze' });
  const analysis = res.ok && res.data?.summary
    ? {
      ...normalizeAnalysis(res.data),
      provider: res.provider,
      model: res.model,
      at: nowIso(),
      cached: Boolean(res.cached),
    }
    : { ...heuristicAnalysis({ row, videos, account }), provider: 'heuristic', note: res.reason || 'модель недоступна' };
  db.prepare('UPDATE competitors SET analysis = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(analysis), nowIso(), id);
  log({
    level: 'info', actor: 'competitors', action: 'competitor.analyzed', entityType: 'competitor', entityId: id,
    message: `Разбор конкурента ${row.name}: ${analysis.summary.slice(0, 140)}`,
    meta: { provider: analysis.provider, ideas: analysis.ideas?.length || 0 },
  });
  return { ok: true, ai: Boolean(analysis.provider && analysis.provider !== 'heuristic'), analysis, competitor: readCompetitor(db.prepare('SELECT * FROM competitors WHERE id = ?').get(id)) };
}

function normalizeAnalysis(data) {
  const arr = (v, n = 6) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? { name: String(x).slice(0, 160) } : x)).slice(0, n);
  return {
    summary: String(data.summary || '').slice(0, 900),
    formats: arr(data.formats, 6).map((f) => ({ name: String(f.name || '').slice(0, 120), why: String(f.why || '').slice(0, 240) })).filter((f) => f.name),
    hooks: arr(data.hooks, 8).map((h) => String(h.name || h).slice(0, 160)).filter(Boolean),
    cadence: String(data.cadence || '').slice(0, 240),
    gaps: arr(data.gaps, 6).map((g) => String(g.name || g).slice(0, 200)).filter(Boolean),
    ideas: arr(data.ideas, 6).map((i) => ({ title: String(i.title || '').slice(0, 140), angle: String(i.angle || '').slice(0, 200) })).filter((i) => i.title),
    avoid: arr(data.avoid, 6).map((a) => String(a.name || a).slice(0, 200)).filter(Boolean),
  };
}

/** Если модель недоступна — разбор по цифрам: без выдумок, только факты. */
function heuristicAnalysis({ row, videos, account }) {
  const avg = num(row.avg_views, 0) || 1;
  const hits = videos.filter((v) => num(v.views, 0) >= avg * 1.5).slice(0, 4);
  const flops = videos.filter((v) => num(v.views, 0) < avg * 0.5).slice(0, 3);
  return {
    summary: `${row.name}: ${fmt(row.followers)} подписчиков, средние ${fmt(avg)} просмотров, ${row.posts_week || 0} публикаций в неделю. ${hits.length ? `Выше среднего выходят: ${hits.map((h) => `«${h.title}»`).join(', ')}.` : 'Явных выбросов в последних роликах нет.'}`,
    formats: hits.map((h) => ({ name: h.title, why: `${fmt(h.views)} просмотров — в ${(h.views / avg).toFixed(1)} раза выше среднего` })),
    hooks: [],
    cadence: row.posts_week ? `${row.posts_week} публикаций в неделю` : 'ритм неизвестен — заполните вручную',
    gaps: ['Разбор без языковой модели: включите бесплатный ключ ИИ, чтобы получить форматы и идеи.'],
    ideas: [],
    avoid: flops.map((f) => `«${f.title}» почти не зашло (${fmt(f.views)}) — этот угол у них не работает`),
    provider: 'heuristic',
    at: nowIso(),
    account: account?.handle || null,
  };
}

function fmt(n) {
  return new Intl.NumberFormat('ru-RU').format(Math.round(num(n, 0)));
}

/** Идеи из разбора → в библиотеку канала, с защитой от дублей. */
export function importIdeas(id, { count = 5 } = {}) {
  const row = db.prepare('SELECT * FROM competitors WHERE id = ?').get(id);
  if (!row) throw new Error('Конкурент не найден');
  const analysis = parseJson(row.analysis, {});
  const source = (analysis.ideas || []).filter((i) => i?.title);
  if (!source.length) return { created: [], skipped: 0, message: 'В разборе нет идей — запустите анализ заново.' };
  const account = row.account_id ? db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.account_id) : null;
  const projectId = row.project_id || account?.project_id || db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get()?.id;
  if (!projectId) throw new Error('Нет проекта: сначала создайте канал');
  const existingTitles = db.prepare('SELECT title FROM ideas WHERE status <> \'rejected\'').all().map((r) => r.title);
  const insert = db.prepare(`
    INSERT INTO ideas (id, project_id, account_id, title, hook, angle, format, tags, score, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'competitor', 'new', ?)
  `);
  const created = [];
  let skipped = 0;
  for (const idea of source.slice(0, count)) {
    if (existingTitles.some((t) => overlap(t, idea.title) >= 0.6)) { skipped += 1; continue; }
    const id2 = uid('id_');
    insert.run(id2, projectId, account?.id || null, idea.title.slice(0, 140),
      idea.angle || analysis.summary || '', `Разбор конкурента ${row.name}: свой угол, не копия`,
      'story', JSON.stringify([]), 62, nowIso());
    existingTitles.push(idea.title);
    created.push({ id: id2, title: idea.title, angle: idea.angle || '' });
  }
  log({
    level: 'info', actor: 'competitors', action: 'competitor.ideas', entityType: 'competitor', entityId: id,
    message: `Идеи конкурента ${row.name} → в библиотеку: ${created.length}`,
    meta: { skipped },
  });
  return { created, skipped };
}

/**
 * Дайджест по всем конкурентам: повторяющиеся форматы и приёмы, которые
 * встречаются у нескольких каналов, — это и есть «лучшие решения» ниши.
 */
export function competitorDigest({ projectId = null } = {}) {
  const list = listCompetitors({ projectId });
  const formatCounts = new Map();
  const hookCounts = new Map();
  const gaps = new Set();
  for (const c of list.items) {
    for (const f of c.analysis?.formats || []) {
      const key = String(f.name || '').toLowerCase().trim();
      if (!key) continue;
      const prev = formatCounts.get(key) || { name: f.name, count: 0, example: '' };
      prev.count += 1;
      if (!prev.example && f.why) prev.example = f.why;
      formatCounts.set(key, prev);
    }
    for (const h of c.analysis?.hooks || []) {
      const key = String(h).toLowerCase().trim();
      if (!key) continue;
      hookCounts.set(key, (hookCounts.get(key) || 0) + 1);
    }
    for (const g of c.analysis?.gaps || []) gaps.add(String(g));
  }
  const formats = [...formatCounts.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  return {
    ...list,
    formats,
    hooks: [...hookCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count })),
    gaps: [...gaps].slice(0, 8),
    note: list.items.length
      ? 'Форматы, которые встречаются у нескольких конкурентов, — норма ниши. Что заходит у одного — шанс на дифференциацию.'
      : 'Добавьте 3–5 конкурентов по каждому каналу: без этого невозможно понять, что работает в нише.',
  };
}

export const BEST_PRACTICES = [
  { key: 'origin', title: 'Свой сценарий, а не пересказ', text: 'С 15.07.2025 YouTube применяет политику inauthentic content: однотипные ролики по шаблону и масс-продакшн лишают монетизации весь канал. Оригинальный текст + AI-визуализация — можно; копия чужого ролика — нельзя.' },
  { key: 'hook', title: 'Хук в первые 2 секунды', text: 'Shorts решают по «не свайпнули» в первые 1.5–2 с. Хук не повторяет заголовок: он обещает конкретный результат или обрывает историю на полуслове.' },
  { key: 'series', title: 'Серии и герои', text: 'Повторяющиеся герои и продолжения удерживают зрителя и выглядят оригинально. Одиночные «нарезки на тему» — наоборот, самый частый признак массовки.' },
  { key: 'cadence', title: 'Ритм важнее объёма', text: '3–5 роликов в неделю на канал стабильно лучше, чем 20 за неделю и месяц тишины: алгоритм и зритель одинаково реагируют на предсказуемость.' },
  { key: 'shorts', title: 'Shorts — трафик, длинные — деньги', text: 'Просмотры Shorts не входят в 4 000 часов. Часы дают длинные видео, а Shorts приводят людей на канал. В портфеле нужны оба формата.' },
  { key: 'original', title: 'Не быть «вторым таким же»', text: 'Перед публикацией проверяйте сходство с собственными прошлыми роликами: приложение считает его по шинглам и предупреждает заранее.' },
  { key: 'disclosure', title: 'Маркировка ИИ', text: 'Реалистичный синтез отмечается тумблером «altered or synthetic content». На охват и монетизацию это не влияет, а вот отсутствие маркировки — нарушение.' },
  { key: 'platform', title: 'Площадки не равны', text: 'В Instagram нет платы за просмотры Reels: деньги — подарки, подписки, бренды. В YouTube платят за просмотры, но только после YPP. Портфель должен опираться на обе модели.' },
];

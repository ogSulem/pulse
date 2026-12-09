// ─────────────────────────────────────────────────────────────────────────────
// Originality Engine — защита от «шаблонной массовки».
//
// Зачем это здесь: с 15.07.2025 у YouTube действует политика inauthentic
// content (бывшая repetitious): канал, который штампует однотипные ролики по
// одному шаблону с заменой темы, не только не монетизируется, но и теряет
// охват целиком. Разрешение автора не спасает и от reused content: чужой
// материал без существенной переработки — это страйк по всему каналу.
//
// Поэтому каждый сценарий сравнивается с тем, что канал уже выпускал:
// 3-граммы слов (шинглы), косинус по пересечению, отдельно — хук и заголовок.
// Порог предупреждения и порог «на проверку» настраиваются, а не зашиты:
// у канала новостей и у канала мистики разная норма повторов.
// ─────────────────────────────────────────────────────────────────────────────
import { db, getSettings, nowIso } from '../core/db.js';
import { parseJson } from '../core/utils.js';

const STOP = new Set(('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это как-то также поэтому который которые которая').split(' '));

/** Нормализация: регистр, ё→е, пунктуация и цифры — вон. */
export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function words(text) {
  return normalize(text).split(' ').filter((w) => w && !STOP.has(w));
}

/** Шинглы (n-граммы слов) — стандартная мера «переписанного заново» текста. */
export function shingles(text, n = 3) {
  const w = words(text);
  const set = new Set();
  for (let i = 0; i + n <= w.length; i += 1) set.add(w.slice(i, i + n).join(' '));
  if (!set.size && w.length) set.add(w.join(' '));
  return set;
}

export function overlap(a, b) {
  const A = a instanceof Set ? a : shingles(a);
  const B = b instanceof Set ? b : shingles(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter); // Жаккар
}

export function scriptText(episode) {
  const scenes = parseJson(episode?.scenes, []);
  if (!Array.isArray(scenes) || !scenes.length) return String(episode?.description || '');
  return scenes.map((s) => String(s?.text || '')).join(' ');
}

export function hookText(episode) {
  const scenes = parseJson(episode?.scenes, []);
  return String(scenes?.[0]?.text || episode?.title || '');
}

function corpusFor({ projectId = null, accountId = null, excludeId = null, limit = 60, otherChannels = false }) {
  const where = [`status IN ('published','scheduled','ready','review','generating')`];
  const args = [];
  if (otherChannels) {
    // ролики СОСЕДНИХ каналов портфеля: один бренд не должен выпускать одно и
    // то же на пяти каналах — площадки видят в этом ферму, а зритель — копию
    if (projectId) { where.push('project_id = ?'); args.push(projectId); }
    if (accountId) { where.push('COALESCE(account_id, \'\') <> ?'); args.push(accountId); }
  } else if (accountId) { where.push('account_id = ?'); args.push(accountId); }
  else if (projectId) { where.push('project_id = ?'); args.push(projectId); }
  if (excludeId) { where.push('id <> ?'); args.push(excludeId); }
  args.push(limit);
  return db.prepare(`
    SELECT id, title, scenes, published_at, created_at FROM episodes
     WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(published_at, created_at) DESC LIMIT ?
  `).all(...args);
}

/**
 * Проверка текста против недавних роликов канала.
 * Возвращает максимум сходства, ближайший ролик и уровень риска.
 */
export function check({ text = '', title = '', hook = '', projectId = null, accountId = null, excludeId = null, corpus = null, otherChannels = false } = {}) {
  const settings = getSettings();
  const warn = Number(settings.originality_warn) || 0.5;
  const block = Number(settings.originality_block) || 0.72;
  const rows = Array.isArray(corpus) ? corpus : corpusFor({ projectId, accountId, excludeId, otherChannels });
  const mine = shingles(text);
  const hookMine = shingles(hook, 2);
  let best = null;
  const similar = [];
  for (const row of rows) {
    const theirText = scriptText(row);
    if (normalize(theirText).length < 40) continue;
    const textScore = overlap(mine, shingles(theirText));
    const hookScore = hookMine.size ? overlap(hookMine, shingles(hookText(row), 2)) : 0;
    const titleScore = overlap(shingles(title, 2), shingles(row.title, 2));
    const score = Math.max(textScore, hookScore * 0.9, titleScore * 0.8);
    const item = { id: row.id, title: row.title, score: round(score), hookScore: round(hookScore), textScore: round(textScore) };
    similar.push(item);
    if (!best || item.score > best.score) best = item;
  }
  similar.sort((a, b) => b.score - a.score);
  const score = best?.score || 0;
  const level = score >= block ? 'high' : score >= warn ? 'warn' : 'ok';
  const advice = level === 'high'
    ? 'Слишком похоже на прежний ролик: смените угол, героя и финал — иначе это ровно та «массовка», за которую снимают монетизацию.'
    : level === 'warn'
      ? 'Есть заметное сходство с прошлым роликом: добавьте свой факт, деталь или точку зрения, чтобы текст не выглядел копией.'
      : 'Текст отличается от недавних роликов канала.';
  return {
    score, level, advice,
    compared: similar.length,
    corpus: rows.length,
    thresholds: { warn, block },
    best: best || null,
    similar: similar.filter((s) => s.score > 0).slice(0, 5),
    checkedAt: nowIso(),
  };
}

function round(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

/** Считает и сохраняет оригинальность эпизода (идемпотентно). */
export function evaluateEpisode(episodeId, { persist = true } = {}) {
  const episode = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
  if (!episode) return null;
  const result = check({
    text: scriptText(episode),
    title: episode.title,
    hook: hookText(episode),
    projectId: episode.project_id,
    accountId: episode.account_id,
    excludeId: episode.id,
  });
  // пересечение с другими каналами портфеля: своя история — ещё не всё,
  // один бренд не должен повторять себя на разных каналах
  let cross = null;
  if (episode.project_id && episode.account_id) {
    const settings = getSettings();
    const warn = Number(settings.cross_channel_warn) || 0.55;
    const other = check({
      text: scriptText(episode),
      title: episode.title,
      hook: hookText(episode),
      projectId: episode.project_id,
      accountId: episode.account_id,
      excludeId: episode.id,
      otherChannels: true,
    });
    if (other.compared) {
      const handle = other.best
        ? db.prepare('SELECT handle FROM accounts WHERE id = (SELECT account_id FROM episodes WHERE id = ?)').get(other.best.id)?.handle
        : null;
      cross = {
        score: other.score,
        level: other.score >= warn ? 'warn' : 'ok',
        handle: handle || null,
        title: other.best?.title || null,
        episodeId: other.best?.id || null,
      };
    }
  }
  result.cross = cross;
  if (persist) {
    db.prepare('UPDATE episodes SET originality = ?, originality_meta = ? WHERE id = ?')
      .run(Math.round(result.score * 100), JSON.stringify(result), episode.id);
  }
  return result;
}

/** Средняя оригинальность канала по последним роликам + худшие примеры. */
export function channelOriginality(accountId, { limit = 30 } = {}) {
  const rows = db.prepare(`
    SELECT id, title, originality, originality_meta, status, published_at, created_at
      FROM episodes WHERE account_id = ?
      ORDER BY COALESCE(published_at, created_at) DESC LIMIT ?
  `).all(accountId, limit);
  const scored = rows.filter((r) => Number(r.originality) > 0 || (r.originality_meta || '{}') !== '{}');
  const avg = scored.length ? Math.round((scored.reduce((a, r) => a + Number(r.originality || 0), 0) / scored.length)) : null;
  const worst = scored
    .map((r) => ({ id: r.id, title: r.title, score: Number(r.originality) || 0, advice: parseJson(r.originality_meta, {}).advice || '' }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  return {
    avg,                                  // 0..100: меньше — оригинальнее
    checked: scored.length,
    unchecked: rows.length - scored.length,
    worst,
    verdict: avg == null ? 'Мало данных: оригинальность считается по выпущенным роликам.'
      : avg < 25 ? 'Хорошо: тексты не повторяют друг друга.'
        : avg < 50 ? 'Нормально, но следите за однотипностью хуков.'
          : 'Высокое сходство: канал рискует попасть под политику inauthentic content.',
  };
}

/** Быстрая проверка «не дубль ли это» для библиотеки идей. */
export function isDuplicateTitle(title, existing = []) {
  const mine = shingles(title, 2);
  if (!mine.size) return false;
  return existing.some((t) => overlap(mine, shingles(t, 2)) >= 0.6);
}

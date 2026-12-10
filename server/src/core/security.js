// ─────────────────────────────────────────────────────────────────────────────
// Гигиена секретов и безопасных ответов.
//
// Три вещи, которые дешевле сделать один раз в ядре, чем ловить в 135 маршрутах:
//   1. журнал не хранит токены/ключи из meta и query-строк;
//   2. ошибка 500 не отдаёт наружу стек и текст внутреннего исключения;
//   3. токен в адресе (?token=) принимается только там, где он нужен для
//      скачивания файла, и только для GET.
// ─────────────────────────────────────────────────────────────────────────────

/** Ключ объекта, значение которого нельзя писать в журнал. */
const SECRET_KEY = /(token|secret|password|passphrase|credential|api[_-]?key|apikey|postback)/i;
export function isSecretKey(key) {
  const k = String(key || '');
  if (!k) return false;
  if (SECRET_KEY.test(k)) return true;
  // postback_key, youtube_api_key, webhook_key… но не «key» из лестницы монетизации
  return /key$/i.test(k) && k.toLowerCase() !== 'key' && k.toLowerCase() !== 'keys';
}

/** Секреты внутри строки: ?token=…, &key=…, Authorization: Bearer … */
export function redactText(value) {
  return String(value || '')
    .replace(/([?&](?:token|key|api[_-]?key|access_token|refresh_token|secret|signature|sig|password)=)([^&\s"'<>]+)/gi, '$1•••')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1•••');
}

const maskValue = (v) => {
  if (typeof v === 'string') return v ? `••• (${v.length} симв.)` : '•••';
  if (typeof v === 'number' || typeof v === 'boolean') return '•••';
  return '•••';
};

/**
 * Глубокая копия meta без секретов. Глубина ограничена: в meta иногда попадают
 * объекты провайдеров, и защита от цикла важнее полноты.
 */
export function redactMeta(meta, depth = 0) {
  if (meta == null || depth > 6) return meta;
  if (typeof meta === 'string') return redactText(meta);
  if (typeof meta !== 'object') return meta;
  if (Array.isArray(meta)) return meta.slice(0, 200).map((v) => redactMeta(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (isSecretKey(k)) out[k] = maskValue(v);
    else out[k] = redactMeta(v, depth + 1);
  }
  return out;
}

// ── Токен в ссылке ──────────────────────────────────────────────────────────
// Скачивание файлов исторически работало как /api/backup?token=… (человек
// открывает ссылку в браузере, заголовок не подставить). Для остальных
// маршрутов токен в адресе — утечка через историю, Referer и логи прокси,
// поэтому там нужен только заголовок или cookie.
const QUERY_TOKEN_ROUTES = [/^\/backup(\/db|\.db)?\/?$/, /^\/export\/[a-z_]+$/, /^\/covers\/[^/]+$/];

export function queryTokenAllowed(method, pathname) {
  if (String(method).toUpperCase() !== 'GET') return false;
  const clean = String(pathname || '').split('?')[0].replace(/\/+$/, '') || '/';
  return QUERY_TOKEN_ROUTES.some((re) => re.test(clean));
}

// ── SPA-фолбэк ──────────────────────────────────────────────────────────────
// Адрес с расширением — это файл, а не страница приложения. Отдавать на него
// index.html с кодом 200 нельзя: браузер получает HTML вместо скрипта и падает
// на «Unexpected token <», а старое удалённое видео «оживает» пустой страницей.
const FILE_LIKE = /\.[a-z0-9]{2,8}$/i;
export function looksLikeFile(pathname) {
  const clean = String(pathname || '').split('?')[0];
  if (clean.includes('/assets/')) return true;
  return FILE_LIKE.test(clean);
}

// ── Ответ на ошибку ─────────────────────────────────────────────────────────
// Клиенту — короткий JSON, в журнал — сообщение и стек (обрезанный).
export function publicError(err) {
  const raw = Number(err?.status || err?.statusCode) || 500;
  const status = raw >= 400 && raw <= 599 ? raw : 500;
  if (status >= 500) {
    return {
      status: 500,
      body: { error: 'internal', message: 'Внутренняя ошибка сервера — подробности в журнале' },
    };
  }
  return {
    status,
    body: {
      error: String(err?.code || 'bad_request').slice(0, 40),
      message: String(err?.message || 'Ошибка запроса').slice(0, 300),
    },
  };
}

/** Экспорт CSV без исполняемых формул: Excel выполняет ячейки с = + - @. */
export function escapeCsvCell(value) {
  const raw = value == null ? '' : String(value);
  // \t и \r тоже начало формулы в некоторых таблицах, а NUL ломает импорт
  const dangerous = /^[=+\-@\t\r]/.test(raw);
  const clean = raw.replace(/\u0000/g, '');
  const cell = dangerous ? `'${clean}` : clean;
  return /[",;\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

// ── Куда серверу можно ходить ───────────────────────────────────────────────
// Адрес публичной проверки вводит владелец, но проверка идёт с сервера. Без
// фильтра это SSRF: http://169.254.169.254/latest/meta-data (метаданные облака)
// или http://localhost:8099/api/backup от имени самого приложения. Разрешаем
// только http(s) и только публичные диапазоны.
const PRIVATE_HOST = [
  /^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i,
  /^127\./, /^10\./, /^192\.168\./, /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^0\./, /^\[?::1\]?$/i, /^\[?f[cd][0-9a-f]{2}:/i,
];

export function isPrivateHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (PRIVATE_HOST.some((re) => re.test(host))) return true;
  // 100.64.0.0/10 — CGNAT, 198.18/15 — тестовые сети, 169.254 — link-local
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) {
    const [, a, b] = v4.map(Number);
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 0 || a === 127) return true;
  }
  return false;
}

/** Проверка адреса перед серверным запросом: что и зачем именно запрещено. */
export function assertPublicUrl(raw, { allowLoopback = false } = {}) {
  let url;
  try { url = new URL(String(raw || '')); } catch { return { ok: false, reason: 'это не ссылка' }; }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: 'нужен адрес http:// или https://' };
  if (url.username || url.password) return { ok: false, reason: 'логин и пароль в адресе не нужны' };
  if (!allowLoopback && isPrivateHost(url.hostname)) {
    return { ok: false, reason: 'адрес ведёт внутрь сети — так панель не проверить снаружи' };
  }
  return { ok: true, url: url.toString() };
}

// ── Что стоит сжимать ───────────────────────────────────────────────────────
// Уже сжатые форматы (mp4, jpg, woff2) от gzip только теряют время процессора
// и байты: заголовок gzip больше, чем экономия. Определяем по типу и расширению.
const ALREADY_PACKED = /^image\/(jpeg|png|webp|avif|gif|svg\+xml)|^video\/|^audio\/|^font\/|woff2?$|^application\/zip$|^application\/gzip$/i;

export function shouldCompress(contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!type) return false;
  if (/^text\//.test(type)) return true;
  if (/^application\/(json|javascript|xml|x-www-form-urlencoded|manifest\+json|ld\+json)$/.test(type)) return true;
  if (type === 'image/svg+xml') return true;
  return !ALREADY_PACKED.test(type);
}

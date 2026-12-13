const TOKEN_KEY = 'pulse.token';

// Токен держим в двух местах: localStorage и памяти вкладки.
//
// Зачем память. На телефоне localStorage бывает недоступен — приватный режим
// Safari, «Блокировать все cookie», встроенный браузер мессенджера. Раньше вход
// в этом случае молча не срабатывал: пароль верный, токен не сохранился, и
// первый же запрос уходил без него (401 → снова экран входа). Теперь сессия
// живёт до перезагрузки в памяти, а сервер дополнительно ставит HttpOnly-cookie,
// поэтому вход держится и после перезагрузки.
let memoryToken = null;

/** Есть ли рабочее хранилище. Нужно, чтобы честно предупредить человека. */
export function storageBlocked() {
  try {
    const probe = '__pulse_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return false;
  } catch {
    return true;
  }
}

export const getToken = () => {
  try {
    const saved = localStorage.getItem(TOKEN_KEY);
    if (saved) return saved;
  } catch { /* хранилище недоступно — живём на памяти и cookie */ }
  return memoryToken;
};
export const setToken = (token) => {
  memoryToken = token || null;
  try { token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY); } catch {}
};

class HttpError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

// fetch не умеет объяснять причину: «Failed to fetch» одинаково у обрыва
// интернета, у выключенного сервера и у блокировки запроса. Человеку нужна
// причина и что делать, поэтому сетевые сбои переводим в свои слова.
const networkError = (err) => {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return new HttpError(
    offline
      ? 'Нет интернета — проверьте соединение и повторите'
      : 'Сервер не отвечает — проверьте, что панель запущена, и повторите',
    0,
    { error: 'network', offline, cause: String(err?.message || err) },
  );
};

// «Озвучка недоступна» на минуту: ключ → когда пробовать снова и что сказать.
const voiceDown = new Map();

// Повтор на «сеть пропала». Мобильный интернет рвётся на секунду — и раньше
// это выглядело как ошибка: тост «Нет связи», пустой экран, человек жмёт
// «Обновить». Один быстрый повтор с паузой 350 мс лечит почти все такие
// обрывы, а настоящую недоступность сервера не маскирует (второй запрос
// тоже упадёт и вернёт ту же ошибку).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchWithRetry(url, init, { retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (err) {
      lastErr = err;
      // обрыв на первом круге — ждём и пробуем ещё раз; отмену не повторяем
      if (attempt < retries && err?.name !== 'AbortError') { await sleep(350); continue; }
      throw err;
    }
  }
  throw lastErr;
}

async function request(path, { method = 'GET', body, raw = false } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetchWithRetry(`/api${path}`, {
      method, headers, credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw networkError(err);
  }
  if (res.status === 401) {
    setToken(null);
    if (!path.startsWith('/auth/login')) {
      window.dispatchEvent(new CustomEvent('pulse:unauthorized'));
    }
    const data = await res.json().catch(() => ({}));
    throw new HttpError(data.message || 'Требуется вход', 401, data);
  }
  if (raw) {
    if (!res.ok) throw new HttpError('Ошибка запроса', res.status);
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(data.message || `Ошибка ${res.status}`, res.status, data);
  return data;
}


/**
 * Скачивание файла через fetch: токен уходит заголовком, а не в адресе.
 * Раньше ссылка выглядела как `/api/backup?token=…` — токен попадал в историю
 * браузера, в логи сервера и в Referer. Cookie-сессия это позволяла и раньше,
 * но полагаться на неё одной мало: в приватном режиме её могло не быть.
 */
async function download(path, fallbackName = 'pulse-export') {
  const token = getToken();
  const res = await fetch(`/api${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'same-origin',
  });
  if (!res.ok) {
    let message = `Не удалось скачать (${res.status})`;
    try { message = (await res.json()).message || message; } catch { /* не JSON */ }
    throw new HttpError(message, res.status);
  }
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const name = match ? match[1] : fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // iOS Safari не всегда отпускает blob сразу — освобождаем с запасом
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { ok: true, name, bytes: blob.size };
}

export const api = {
  login: (password) => request('/auth/login', { method: 'POST', body: { password } }),
  logout: () => request('/auth/logout', { method: 'POST', body: {} }),
  me: () => request('/auth/me'),
  bootstrap: () => request('/bootstrap'),
  // стартовый экран одним запросом: деньги, «ждут шага», сводка роста
  today: () => request('/today'),

  projects: () => request('/projects'),
  createProject: (payload) => request('/projects', { method: 'POST', body: payload }),
  updateProject: (id, payload) => request(`/projects/${id}`, { method: 'PATCH', body: payload }),
  archiveProject: (id) => request(`/projects/${id}`, { method: 'DELETE' }),

  ideas: (params = {}) => request(`/ideas?${new URLSearchParams(params)}`),
  generateIdeas: (projectId, count) => request('/ideas/generate', { method: 'POST', body: { projectId, count } }),
  updateIdea: (id, payload) => request(`/ideas/${id}`, { method: 'PATCH', body: payload }),
  ideaToPipeline: (id) => request(`/ideas/${id}/episodes`, { method: 'POST', body: {} }),
  rejectIdea: (id) => request(`/ideas/${id}`, { method: 'DELETE' }),

  episodes: (params = {}) => request(`/episodes?${new URLSearchParams(params)}`),
  episode: (id) => request(`/episodes/${id}`),
  createEpisode: (payload) => request('/episodes', { method: 'POST', body: payload }),
  updateEpisode: (id, payload) => request(`/episodes/${id}`, { method: 'PATCH', body: payload }),
  episodeAction: (id, action, extra = {}) => request(`/episodes/${id}/action`, { method: 'POST', body: { action, ...extra } }),
  bulkApprove: (payload) => request('/episodes/bulk', { method: 'POST', body: payload }),
  deleteEpisode: (id) => request(`/episodes/${id}`, { method: 'DELETE' }),

  pipelineStatus: () => request('/pipeline/status'),
  // Лёгкий опрос: сервер сравнивает отпечатки и отвечает только изменившимся
  live: (params = {}) => request(`/live?${new URLSearchParams(params)}`),
  runPipeline: (payload) => request('/pipeline/run', { method: 'POST', body: payload }),
  drain: () => request('/pipeline/drain', { method: 'POST', body: {} }),
  requeue: () => request('/pipeline/requeue', { method: 'POST', body: {} }),

  accounts: () => request('/accounts'),
  createAccount: (payload) => request('/accounts', { method: 'POST', body: payload }),
  updateAccount: (id, payload) => request(`/accounts/${id}`, { method: 'PATCH', body: payload }),
  connectAccount: (id, payload) => request(`/accounts/${id}/connect`, { method: 'POST', body: payload }),
  disconnectAccount: (id) => request(`/accounts/${id}/connect`, { method: 'DELETE' }),
  accountLimit: (id) => request(`/accounts/${id}/limit`),
  // OAuth: вход в канал одной кнопкой вместо ручного токена
  oauthStatus: () => request('/oauth/status'),
  oauthStart: (platform, accountId = '') => request(`/oauth/${platform}/start${accountId ? `?accountId=${accountId}` : ''}`),
  // Студия PulseStudio: чек-лист запуска и состояние интеграций
  studioOverview: () => request('/studio/overview'),
  deleteAccount: (id) => request(`/accounts/${id}`, { method: 'DELETE' }),

  products: () => request('/products'),
  createProduct: (payload) => request('/products', { method: 'POST', body: payload }),
  updateProduct: (id, payload) => request(`/products/${id}`, { method: 'PATCH', body: payload }),
  deleteProduct: (id) => request(`/products/${id}`, { method: 'DELETE' }),
  checkProductLink: (id, url = '') => request(`/products/${id}/check`, { method: 'POST', body: { url } }),

  growthOverview: (params = {}) => request(`/growth/overview?${new URLSearchParams(params)}`),
  growthTrends: (params = {}) => request(`/growth/trends?${new URLSearchParams(params)}`),
  growthHooks: (params = {}) => request(`/growth/hooks?${new URLSearchParams(params)}`),
  growthRetention: (payload) => request('/growth/retention', { method: 'POST', body: payload }),
  growthMonetization: () => request('/growth/monetization'),
  growthPlaybook: (accountId) => request(`/growth/playbook/${accountId}`),
  growthPlan: (params = {}) => request(`/growth/plan?${new URLSearchParams(params)}`),
  growthKnowledge: () => request('/growth/knowledge'),
  // РФ-рынок: площадки, программы, дорожная карта и чек-лист готовности
  ruMarket: () => request('/ru/market'),
  ruReadiness: (params = {}) => request(`/ru/readiness?${new URLSearchParams(params)}`),
  /** Автор выложил ролик вручную в VK/RUTUBE — фиксируем выход */
  markUploaded: (id, url = '') => request(`/publications/${id}/uploaded`, { method: 'POST', body: { url } }),
  setPublicationStats: (id, stats) => request(`/publications/${id}/stats`, { method: 'POST', body: stats }),
  growthAudit: () => request('/growth/audit'),
  episodeGate: (id) => request(`/episodes/${id}/gate`),

  // Студия: собрать пакет ролика, поставить в очередь, пересобрать креатив
  studioOptions: () => request('/studio/options'),
  studioBuild: (payload) => request('/studio', { method: 'POST', body: payload }),
  studioQueue: (payload) => request('/studio/queue', { method: 'POST', body: payload }),
  regeneratePackage: (id, payload = {}) => request(`/episodes/${id}/package/regenerate`, { method: 'POST', body: payload }),

  // Уведомления в Telegram: статус, проверка связи, суточная сводка
  notifyStatus: () => request('/notify/status'),
  notifyTest: () => request('/notify/test', { method: 'POST', body: {} }),
  notifyDigest: (force = false) => request('/notify/digest', { method: 'POST', body: { force } }),

  // Запуск «на деньги»: полный автопилот одним вызовом и проверка публичного адреса
  launchStart: (payload = {}) => request('/launch/start', { method: 'POST', body: payload }),
  launchStop: () => request('/launch/stop', { method: 'POST', body: {} }),
  checkPublicUrl: (url = null) => request('/launch/check-url', { method: 'POST', body: { url } }),

  // ИИ: статус мультироутера, живой тест ключа, пересборка текста серии
  deployReady: () => request('/deploy/ready'),
  storage: () => request('/storage'),
  storagePrune: (payload = {}) => request('/storage/prune', { method: 'POST', body: payload }),
  storageBackup: () => request('/storage/backup', { method: 'POST', body: {} }),
  aiStatus: () => request('/ai/status'),
  aiChain: () => request('/ai/chain'),
  aiTest: () => request('/ai/test', { method: 'POST', body: {} }),
  composeSeriesEpisodeAi: (id) => request(`/series/episodes/${id}/ai`, { method: 'POST', body: {} }),

  // Нарезка из фильмов: исходник → разбор → клипы → очередь
  movies: () => request('/movies'),
  movieInfo: () => request('/movies/info'),
  movie: (id) => request(`/movies/${id}`),
  updateMovie: (id, payload) => request(`/movies/${id}`, { method: 'PATCH', body: payload }),
  scanMovies: () => request('/movies/scan', { method: 'POST', body: {} }),
  analyzeMovie: (id, count) => request(`/movies/${id}/analyze`, { method: 'POST', body: { count: count || null } }),
  renderMovie: (id) => request(`/movies/${id}/render`, { method: 'POST', body: {} }),
  renderClip: (id) => request(`/clips/${id}/render`, { method: 'POST', body: {} }),
  queueMovie: (id, payload = {}) => request(`/movies/${id}/queue`, { method: 'POST', body: payload }),
  deleteMovie: (id) => request(`/movies/${id}`, { method: 'DELETE' }),
  deleteClip: (id) => request(`/clips/${id}`, { method: 'DELETE' }),
  uploadSubtitles: async (id, text, name = 'subtitles.srt') => {
    const token = getToken();
    const res = await fetch(`/api/movies/${id}/subtitles?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      credentials: 'same-origin',
      body: text,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(data.message || 'Не удалось приложить субтитры', res.status, data);
    return data;
  },
  // Загрузка фильма: fetch не умеет прогресс отправки, поэтому XHR.
  // Токен — заголовком, файл — телом; сервер пишет его сразу на диск.
  uploadMovie: (file, { onProgress = null } = {}) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const token = getToken();
    xhr.open('POST', `/api/movies/upload?name=${encodeURIComponent(file.name)}`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* не JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      if (xhr.status === 401) {
        setToken(null);
        window.dispatchEvent(new CustomEvent('pulse:unauthorized'));
      }
      reject(new HttpError(data.message || `Ошибка загрузки (${xhr.status})`, xhr.status, data));
    };
    xhr.onerror = () => reject(new HttpError('Соединение прервалось: файл не загружен', 0));
    xhr.onabort = () => reject(new HttpError('Загрузка отменена', 0));
    xhr.send(file);
  }),

  // Сериалы: библия → сезон → серия → озвучка → сборка → публикация
  seriesOverview: () => request('/series'),
  seriesGenres: () => request('/series/genres'),
  createSeries: (payload) => request('/series', { method: 'POST', body: payload }),
  seriesOne: (id) => request(`/series/${id}`),
  updateSeries: (id, payload) => request(`/series/${id}`, { method: 'PATCH', body: payload }),
  rebuildBible: (id, payload = {}) => request(`/series/${id}/bible`, { method: 'POST', body: payload }),
  planSeason: (id, payload = {}) => request(`/series/${id}/plan`, { method: 'POST', body: payload }),
  seriesEpisodes: (id) => request(`/series/${id}/episodes`),
  createSeriesEpisode: (id, payload = {}) => request(`/series/${id}/episodes`, { method: 'POST', body: payload }),
  previewSeriesEpisode: (id, payload = {}) => request(`/series/${id}/preview`, { method: 'POST', body: payload }),
  seriesEpisode: (id) => request(`/series/episodes/${id}`),
  updateSeriesEpisode: (id, payload) => request(`/series/episodes/${id}`, { method: 'PATCH', body: payload }),
  recomposeSeriesEpisode: (id, payload = {}) => request(`/series/episodes/${id}/recompose`, { method: 'POST', body: payload }),
  voiceSeriesEpisode: (id, payload = {}) => request(`/series/episodes/${id}/voice`, { method: 'POST', body: payload }),
  renderSeriesEpisode: (id, params = {}) => request(`/series/episodes/${id}/render${params.wait ? '?wait=1' : ''}`, { method: 'POST', body: {} }),
  planSeriesCuts: (id, payload = {}) => request(`/series/episodes/${id}/cuts`, { method: 'POST', body: payload }),
  renderSeriesCuts: (id) => request(`/series/episodes/${id}/cuts/render`, { method: 'POST', body: {} }),
  queueSeriesCuts: (id, payload = {}) => request(`/series/episodes/${id}/cuts/queue`, { method: 'POST', body: payload }),
  publishSeriesEpisode: (id, payload = {}) => request(`/series/episodes/${id}/publish`, { method: 'POST', body: payload }),
  scheduleSeriesEpisode: (id, payload = {}) => request(`/series/episodes/${id}/schedule`, { method: 'POST', body: payload }),
  seriesEconomics: (id) => request(`/series/${id}/economics`),

  adsOverview: () => request('/ads/overview'),
  brands: () => request('/brands'),
  createBrand: (payload) => request('/brands', { method: 'POST', body: payload }),
  campaigns: () => request('/campaigns'),
  campaign: (id) => request(`/campaigns/${id}`),
  createCampaign: (payload) => request('/campaigns', { method: 'POST', body: payload }),
  updateCampaign: (id, payload) => request(`/campaigns/${id}`, { method: 'PATCH', body: payload }),
  deleteCampaign: (id) => request(`/campaigns/${id}`, { method: 'DELETE' }),
  payCampaign: (id, amount) => request(`/campaigns/${id}/pay`, { method: 'POST', body: { amount } }),
  attachCampaign: (id, episodeId) => request(`/campaigns/${id}/attach`, { method: 'POST', body: { episodeId } }),
  autofillCampaigns: (limit = 5) => request('/ads/autofill', { method: 'POST', body: { limit } }),
  episodeCampaign: (id) => request(`/episodes/${id}/campaign`),
  detachCampaign: (id) => request(`/episodes/${id}/campaign`, { method: 'DELETE' }),

  analytics: (params = {}) => request(`/analytics/overview?${new URLSearchParams(params)}`),
  scheduleInsights: (params = {}) => request(`/insights/schedule?${new URLSearchParams(params)}`),
  forecast: (episodeId) => request(`/insights/forecast?episodeId=${encodeURIComponent(episodeId)}`),
  growth: (params = {}) => request(`/insights/growth?${new URLSearchParams(params)}`),
  applyPolicy: () => request('/insights/apply-policy', { method: 'POST', body: {} }),
  abSummary: (params = {}) => request(`/abtest/summary?${new URLSearchParams(params)}`),
  evaluateAB: () => request('/abtest/evaluate', { method: 'POST', body: {} }),
  money: (params = {}) => request(`/money?${new URLSearchParams(params)}`),
  transparency: () => request('/transparency'),
  checkEpisode: (id, payload = {}) => request(`/episodes/${id}/check`, { method: 'POST', body: payload }),
  patchCaption: (id, payload) => request(`/episodes/${id}/caption`, { method: 'PATCH', body: payload }),
  publications: (params = {}) => request(`/analytics/publications?${new URLSearchParams(params)}`),

  // ── Пульт каналов и монетизация ────────────────────────────────────────────
  channels: (params = {}) => request(`/channels?${new URLSearchParams(params)}`),
  channelsMeta: () => request('/channels/meta'),
  channel: (id, params = {}) => request(`/channels/${encodeURIComponent(id)}?${new URLSearchParams(params)}`),
  updateChannel: (id, payload) => request(`/channels/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  channelIdeas: (id, count = 6) => request(`/channels/${encodeURIComponent(id)}/ideas`, { method: 'POST', body: { count } }),
  monetization: (params = {}) => request(`/monetization?${new URLSearchParams(params)}`),
  // Прослушивание голоса: заголовок авторизации не поставить в <audio src>,
  // поэтому тянем mp3 запросом и играем из blob-ссылки (с отзывом URL).
  voicePreview: async (voice, rate = 0) => {
    const token = getToken();
    // Свой мини-кеш на минуту: если провайдер только что отказал, повторный
    // клик не должен ждать сети и крутить спиннер — сервер уже сказал, когда
    // пробовать снова (Retry-After). Ошибку отдаём сразу и ту же самую.
    const key = `voice:${voice}:${rate}`;
    const known = voiceDown.get(key);
    if (known && known.until > Date.now()) throw new HttpError(known.message, 503);
    if (known) voiceDown.delete(key);
    const res = await fetch(`/api/channels/voice-preview?voice=${encodeURIComponent(voice)}&rate=${encodeURIComponent(rate)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'same-origin',
    });
    if (!res.ok) {
      let message = `Озвучка недоступна (${res.status})`;
      let retryInSec = 0;
      try { const body = await res.json(); message = body.message || message; retryInSec = Number(body.retryInSec) || 0; } catch { /* не JSON */ }
      const wait = retryInSec || Number(res.headers.get('Retry-After')) || 60;
      if (res.status === 503) voiceDown.set(key, { until: Date.now() + wait * 1000, message });
      throw new HttpError(message, res.status);
    }
    const url = URL.createObjectURL(await res.blob());
    return { url, revoke: () => URL.revokeObjectURL(url) };
  },

  // ── Конкуренты ─────────────────────────────────────────────────────────────
  competitors: (params = {}) => request(`/competitors?${new URLSearchParams(params)}`),
  competitorsDigest: (params = {}) => request(`/competitors/digest?${new URLSearchParams(params)}`),
  addCompetitor: (payload) => request('/competitors', { method: 'POST', body: payload }),
  updateCompetitor: (id, payload) => request(`/competitors/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  deleteCompetitor: (id) => request(`/competitors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  refreshCompetitor: (id) => request(`/competitors/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: {} }),
  analyzeCompetitor: (id, force = false) => request(`/competitors/${encodeURIComponent(id)}/analyze`, { method: 'POST', body: { force } }),
  competitorIdeas: (id, count = 5) => request(`/competitors/${encodeURIComponent(id)}/ideas`, { method: 'POST', body: { count } }),
  saveYoutubeKey: (apiKey) => request('/competitors/settings', { method: 'POST', body: { apiKey } }),

  logs: (params = {}) => request(`/logs?${new URLSearchParams(params)}`),
  settings: () => request('/settings'),
  updateSettings: (payload) => request('/settings', { method: 'PATCH', body: payload }),
  reseed: () => request('/demo/reseed', { method: 'POST', body: {} }),
  // файлы скачиваются запросом с заголовком авторизации — без токена в адресе
  exportFile: (type) => download(`/export/${type}`, `pulse-${type}.csv`),
  backupFile: () => download('/backup', 'pulse-backup.json'),
  backupDb: () => download('/backup/db', 'pulse.db'),
  coverUrl: (seed, title, sub, extra = '') =>
    `/api/covers/${encodeURIComponent(seed)}.svg?title=${encodeURIComponent(title || 'Pulse')}&sub=${encodeURIComponent(sub || 'reel')}${extra}`,
  health: () => fetch('/api/health').then((r) => r.json()),
};

export { HttpError };

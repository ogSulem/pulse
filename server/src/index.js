import './core/net.js'; // потолок времени на все исходящие запросы
import { boot, bootBanner } from './core/boot.js';
import express from 'express';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate } from './core/db.js';
import { api } from './modules/api.js';
import { drain, jobStats, recoverStale, recoverOrphans, cleanupJobs } from './core/queue.js';
import { log } from './core/logger.js';
import { seedIfEmpty } from './seed/seed.js';
import './engine/pipeline.js'; // регистрирует обработчики конвейера
import './engine/movie.js'; // нарезка из фильмов: обработчики movie.analyze / movie.render
import { collectAnalytics, sweepDueEpisodes, recoverEpisodeStates } from './engine/pipeline.js';
import { recoverSourceStates } from './engine/movie.js';
import { refreshSeriesMetrics, sweepDueSeriesEpisodes, seriesAutopilot } from './engine/series.js';
import { snapshotChannels } from './engine/monetize.js';
import { enqueue } from './core/queue.js';
import { recordClick, simulateTraffic } from './engine/money.js';
import { MEDIA_DIR } from './engine/render.js';
import { publicError, looksLikeFile, shouldCompress } from './core/security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Railway/Render/Fly передают PORT; PULSE_PORT — для docker compose.
const PORT = boot.port;

app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// Базовая гигиена ответов. Важно: не ставим X-Frame-Options — панель
// открывается во встроенном предпросмотре и может быть встроена в iframe.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // CSP: панель грузит только свои файлы (шрифты теперь в сборке, внешних
  // CDN нет), поэтому политику можно держать строгой. 'unsafe-inline' нужен
  // инлайновому скрипту темы до первой отрисовки и style-атрибутам React.
  // frame-ancestors оставлен открытым: панель открывают во встроенном
  // предпросмотре, и X-Frame-Options мы сознательно не ставим.
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; " +
    "form-action 'self'; base-uri 'self'; frame-ancestors *",
  );
  // HSTS — только когда запрос действительно пришёл по https (за Caddy).
  if (String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || req.secure) {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// ── Сжатие ─────────────────────────────────────────────────────────────────
// Индекс панели — 481 кБ JS и 71 кБ CSS; со сжатием это 113 кБ и 19 кБ, то есть
// первый экран на мобильном интернете грузится в четыре раза быстрее. Пакет
// compression проверен годами и умеет главное, чего не умеет наивная обёртка
// res.end: он решает по каждому ответу (сжимать ли), убирает Content-Length и
// не трогает Range-запросы видео — плеер должен получать байты как есть.
app.use(compression({
  // уровень 6: по размеру почти как максимальный, по процессору заметно дешевле
  level: 6,
  // мелочь сжимать дороже, чем передать: заголовок gzip съедает экономию
  threshold: 700,
  filter: (req, res) => {
    if (req.headers.range) return false;
    const type = res.getHeader('Content-Type');
    return shouldCompress(type);
  },
}));

// ?token= в адресе не должен попадать в журнал запросов и в Referer. Чистим его
// из originalUrl до маршрутизации: авторизация читает req.query.token (он уже
// разобран express), а логи и редиректы видят адрес без секрета.
app.use((req, _res, next) => {
  if (req.query?.token) {
    const clean = String(req.originalUrl || '').replace(/([?&])token=[^&]*/g, '$1').replace(/[?&]$/, '');
    req.originalUrl = clean || req.originalUrl;
  }
  next();
});

app.use('/api', api);

// ── Медиа: готовые ролики и обложки ────────────────────────────────────────
// Раздаём из data/media с Range-поддержкой (express.static) — видео играется
// в браузере, скачивается и проверяется до публикации.
fs.mkdirSync(MEDIA_DIR, { recursive: true });
app.use('/media', express.static(MEDIA_DIR, {
  // Имя файла — id эпизода, и оно НЕ меняется при пересборке ролика. «immutable»
  // на неделю означало бы, что после retry телефон ещё семь дней показывает
  // старый mp4. Час кэша — компромисс: плеер не дёргает диск, а новая сборка
  // видна сразу после истечения. Файлы приватные (панель одного владельца).
  maxAge: '1h',
  setHeaders: (res) => res.set('Cache-Control', 'private, max-age=3600'),
}));

// ── Короткая ссылка: клик → учёт → редирект на лендинг ─────────────────────
app.get('/t/:token', (req, res) => {
  const pub = recordClick(req.params.token, { ua: req.headers['user-agent'], ref: req.headers.referer, ip: req.ip });
  if (!pub) return res.status(404).type('html').send('<body style="background:#0b0710;color:#eee;font-family:system-ui;padding:48px">Ссылка не найдена или устарела.</body>');
  const target = pub.product_link || '/';
  res.redirect(302, target);
});

// ── Статика SPA ─────────────────────────────────────────────────────────────
const webDist = path.resolve(__dirname, '../../web/dist');
if (fs.existsSync(webDist)) {
  // Кэш разделён по типу файла, и это не микрооптимизация.
  // Файлы в /assets содержат хеш в имени — их можно кэшировать навсегда.
  // А index.html кэшировать нельзя: после обновления телефон ещё час открывал
  // старую страницу, которая ссылалась на уже удалённые файлы, и показывал
  // пустой экран. Со стороны это «с мобильного вообще не заходит», хотя сервер
  // отвечает 200.
  app.use('/assets', express.static(path.join(webDist, 'assets'), {
    maxAge: '365d',
    immutable: true,
  }));
  app.use(express.static(webDist, {
    index: false,
    extensions: ['html'],
    setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    },
  }));
  // SPA-фолбэк отдаёт index.html только на «страницы» приложения. Файловые
  // адреса (/assets/app.js, /media/x.mp4, /logo.png) получают честный 404:
  // иначе опечатка в имени файла или удалённое старое видео отдавали HTML с
  // кодом 200, и браузер падал на «Unexpected token <».
  app.get(/^\/(?!api).*/, (req, res) => {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    if (looksLikeFile(req.path)) {
      return res.status(404).json({ error: 'not_found', message: `Файл не найден: ${req.path}` });
    }
    res.sendFile(path.join(webDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => res.type('html').send(`
    <body style="background:#0b0710;color:#eee;font-family:system-ui;padding:48px;line-height:1.6">
      <h1 style="color:#a78bfa">Pulse API работает</h1>
      <p>Фронтенд ещё не собран. Выполните <code>npm run build</code> или используйте Docker-образ (сборка включена).</p>
      <p>API: <a style="color:#c4b5fd" href="/api/health">/api/health</a></p>
    </body>`));
}

// ── Ошибки: JSON вместо HTML со стеком ──────────────────────────────────────
// Раньше необработанное исключение в маршруте отдавало express-страницу с
// путями и версиями (а в консоли — стек). Клиенту нужен короткий JSON,
// разработчику — запись в журнале.
app.use((err, req, res, next) => {
  const { status, body } = publicError(err);
  if (status >= 500) {
    log({
      level: 'error', actor: 'http', action: 'http.error',
      message: `${req.method} ${String(req.originalUrl || '').split('?')[0]}: ${String(err?.message || err).slice(0, 300)}`,
    });
  }
  if (res.headersSent) return next(err);
  res.status(status).json(body);
});

// ── Старт ───────────────────────────────────────────────────────────────────
migrate();
// задачи, которые выполнялись в момент прошлого убийства/рестарта контейнера,
// возвращаются в очередь сразу — иначе ролик ждёт истечения 5-минутного lease
recoverOrphans();
await seedIfEmpty();
log({ level: 'info', actor: 'system', action: 'server.start', message: `Pulse запущен в режиме ${process.env.PULSE_MODE || 'demo'}` });

// Готовность хостинга считается один раз на старте и печатается в лог: на Railway
// сразу видно, подключён ли том и задан ли пароль, а не через сутки по пустой базе.
try {
  const { deployReadiness, readinessLine } = await import('./engine/deploy.js');
  const ready = deployReadiness();
  log({
    level: ready.ok ? 'info' : 'warn',
    actor: 'system',
    action: 'deploy.readiness',
    message: readinessLine(ready),
    meta: { platform: ready.platform, blockers: ready.blockers, counts: ready.counts, publicUrl: ready.publicUrl },
  });
  console.log(`  → ${readinessLine(ready)}`);
  if (ready.blockers.length) console.log(`  ! ${ready.blockers.map((b) => b.title).join('; ')}`);
} catch (err) {
  log({ level: 'warn', actor: 'system', action: 'deploy.readiness_failed', message: String(err?.message || err) });
}

// Первичное наполнение трафика (только demo): клики и конверсии из счётчиков
// площадок, чтобы экран «Деньги» с первой секунды показывал реальные записи.
if ((process.env.PULSE_MODE || 'demo') !== 'live') {
  setTimeout(() => {
    try {
      const t = simulateTraffic({ budget: 20000 });
      if (t.clicks || t.conversions) log({ level: 'info', actor: 'system', action: 'traffic.backfill', message: `Трафик: +${t.clicks} кликов, +${t.conversions} конверсий` });
    } catch (err) {
      log({ level: 'warn', actor: 'system', action: 'traffic.backfill_failed', message: String(err.message || err) });
    }
  }, 1200);
}

// Таймауты HTTP. Node по умолчанию держит keep-alive 5 с, а заголовки — до
// 60 с: на мобильном интернете «полуоткрытое» соединение висит минуту и ест
// сокет, при этом новый запрос ждёт, пока освободится слот. Явные значения
// снимают обе проблемы: keep-alive живёт чуть дольше опроса (6 с), но не
// бесконечно, а запрос без заголовков обрывается за 20 с.
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  ▲ Pulse — панель управления контент-конвейером`);
  console.log(bootBanner());
  console.log(`  → API: http://localhost:${PORT}/api/health\n`);
});

server.keepAliveTimeout = 6500;
server.headersTimeout = 20000;
server.requestTimeout = 120000; // долгие отчёты (backup, экспорт) не рубим
server.timeout = 120000;

// ── Планировщик: разбирает очередь и обновляет аналитику ────────────────────
// Очередь и планировщик работают раздельно. Раньше тик ждал `drain(4)`, а рендер
// ролика занимает минуту: пока он шёл, не обновлялась аналитика, не срабатывал
// автопилот и не восстанавливались зависшие задачи — со стороны это выглядело
// как «очередь стоит, обработано 0».
// Обслуживание: уборка диска, кэшей, задач и копия базы. Раньше это был
// единственный setInterval на 6 часов — то есть после каждого перезапуска
// контейнера отсчёт начинался заново, и на Railway, где контейнер обновляется
// регулярно, уборка не запускалась вообще никогда.
// Теперь: первая уборка через полторы минуты после старта, дальше — раз в
// 6 часов. Копия базы создаётся сама раз в сутки (хранится 7 штук).
const runMaintenance = () => import('./engine/housekeeping.js')
  .then(({ autoPrune }) => autoPrune())
  .then((result) => {
    if (result?.media?.removed || result?.temp?.removed || result?.cache?.removed || result?.backup) {
      const freed = (result.media?.freedBytes || 0) + (result.temp?.freedBytes || 0) + (result.cache?.freedBytes || 0);
      console.log(`  ⌫ обслуживание: освобождено ${Math.round(freed / 1024 ** 2)} МБ${result.backup ? ', копия базы готова' : ''}`);
    }
  })
  .catch((err) => log({ level: 'warn', actor: 'system', action: 'storage.prune_failed', message: String(err?.message || err) }));
setTimeout(runMaintenance, 90 * 1000).unref();

// Прогрев кешей: первое открытие аналитики считает «часы × площадки» с нуля
// (260 мс на трёх площадках) и на это время занимает цикл событий. Считаем
// один раз в фоне через 3 секунды после старта, когда сервер уже ответил на
// первые запросы, — дальше кеш живёт и обновляется сам.
setTimeout(() => {
  import('./engine/schedule.js')
    .then(({ scheduleInsights }) => { try { scheduleInsights(); } catch { /* демо-данных может не быть */ } })
    .catch(() => {});
}, 3000).unref();
setInterval(runMaintenance, 6 * 3600 * 1000).unref();

let working = false;
async function work() {
  if (working) return;
  working = true;
  try {
    await drain(4, { wait: false });
  } catch (err) {
    log({ level: 'warn', actor: 'worker', action: 'worker.error', message: String(err?.message || err) });
  } finally {
    working = false;
  }
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const lastAutopilot = Number(globalThis.__lastAutopilot || 0);
    if (Date.now() - lastAutopilot > 20000) {
      globalThis.__lastAutopilot = Date.now();
      // dedupe: пока предыдущий тик не разобран, второй не нужен. Иначе при
      // занятой очереди (рендер идёт минуту) в pending копились десятки
      // одинаковых тиков — каждый со своим проходом по всем проектам.
      enqueue('autopilot.tick', {}, { delayMs: 0, priority: 8, dedupeKey: 'autopilot' });
      await collectAnalytics();
      simulateTraffic({ budget: 250 });
      sweepDueEpisodes();
      sweepDueSeriesEpisodes();
      // раз в 10 минут: держим серии сочинёнными на несколько выпусков вперёд
      if (Date.now() - Number(globalThis.__lastSeriesAuto || 0) > 600000) {
        globalThis.__lastSeriesAuto = Date.now();
        try { seriesAutopilot(); } catch (err) { log({ level: 'warn', actor: 'series', action: 'autopilot.failed', message: String(err.message || err) }); }
      }
      // сериалы считаются отдельно: у них свои метрики и своя ставка RPM
      await refreshSeriesMetrics().catch((err) => log({ level: 'warn', actor: 'series', action: 'metrics.failed', message: String(err.message || err) }));
      // дневной снимок каналов: без своей истории не видно, какой из 50 каналов
      // растёт, и не посчитать «когда дотянем до порога монетизации»
      try { snapshotChannels(); } catch (err) { log({ level: 'warn', actor: 'channels', action: 'snapshot.failed', message: String(err.message || err) }); }
    }
    if (Date.now() - Number(globalThis.__lastCleanup || 0) > 600000) {
      globalThis.__lastCleanup = Date.now();
      cleanupJobs();
    }
    if (Date.now() - Number(globalThis.__lastRecover || 0) > 60000) {
      globalThis.__lastRecover = Date.now();
      recoverStale();
      recoverEpisodeStates();
      recoverSourceStates();
    }
  } catch (err) {
    log({ level: 'error', actor: 'scheduler', action: 'scheduler.error', message: String(err.message || err) });
  } finally {
    ticking = false;
  }
}
setInterval(work, 2500);
setInterval(tick, 3000);

// Суточная сводка в Telegram: проверяем раз в 10 минут, но отправляем не чаще
// раза в 20 часов — рестарты контейнера не должны спамить владельца.
setInterval(() => {
  import('./engine/notify.js')
    .then((notify) => {
      if (notify.digestDue()) return notify.sendDigest();
      return null;
    })
    .catch((err) => log({ level: 'warn', actor: 'notify', action: 'digest.check_failed', message: String(err.message || err) }));
}, 10 * 60 * 1000);
setTimeout(work, 600);
setTimeout(tick, 800);

process.on('SIGTERM', () => {
  console.log('Pulse: graceful shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000);
});

process.on('unhandledRejection', (err) => {
  log({ level: 'error', actor: 'system', action: 'unhandled.rejection', message: String(err?.message || err) });
  console.error('unhandledRejection:', err);
});

// Синхронное исключение вне try/catch раньше убивало процесс без следа в
// журнале: в панели просто «всё пропало», в docker — рестарт по политике.
// Теперь причина в базе и в логах контейнера, а супервизор перезапускает.
process.on('uncaughtException', (err) => {
  try {
    log({ level: 'error', actor: 'system', action: 'uncaught.exception', message: String(err?.stack || err).slice(0, 900) });
  } catch { /* база может быть уже недоступна */ }
  console.error('uncaughtException:', err);
  // даём минуту на завершение текущего ffmpeg и выходим: Docker поднимет заново
  setTimeout(() => process.exit(1), 1000).unref();
});

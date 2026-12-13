import React, { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken, setToken } from './lib/api.js';
import Icon, { Logo } from './components/Icons.jsx';
import { ToastProvider, useToast } from './components/ui.jsx';
import { plural } from './lib/format.js';
import { SECTIONS, resolveRoute, routeHash, sectionById } from './lib/nav.js';

// Экраны грузятся по требованию. Раньше все двадцать страниц лежали в одном
// файле на 481 кБ, и телефон скачивал «Сериалы», «Рекламу» и «Журнал» до того,
// как человек увидел первый экран. Теперь в стартовом файле — оболочка и
// «Сегодня», остальное подтягивается при переходе (и кешируется навсегда).
// Suspense-заглушка не «прыгает»: у неё та же высота, что у страницы.
const page = (load) => lazy(load);
const Login = page(() => import('./pages/Login.jsx'));
// «Сегодня» — стартовый экран: его тянем сразу, чтобы первый экран не ждал
// лишнего круга сети. Остальные вкладки — по требованию.
import Today from './pages/Today.jsx';
const Studio = page(() => import('./pages/Studio.jsx'));
const Queue = page(() => import('./pages/Queue.jsx'));
const Calendar = page(() => import('./pages/Calendar.jsx'));
const Series = page(() => import('./pages/Series.jsx'));
const Clips = page(() => import('./pages/Clips.jsx'));
const Projects = page(() => import('./pages/Projects.jsx'));
const Analytics = page(() => import('./pages/Analytics.jsx'));
const Money = page(() => import('./pages/Money.jsx'));
const Growth = page(() => import('./pages/Growth.jsx'));
const Desk = page(() => import('./pages/Desk.jsx'));
const Competitors = page(() => import('./pages/Competitors.jsx'));
const Monetization = page(() => import('./pages/Monetization.jsx'));
const Russia = page(() => import('./pages/Russia.jsx'));
const Accounts = page(() => import('./pages/Accounts.jsx'));
const Transparency = page(() => import('./pages/Transparency.jsx'));
const Products = page(() => import('./pages/Products.jsx'));
const Ads = page(() => import('./pages/Ads.jsx'));
const Logs = page(() => import('./pages/Logs.jsx'));
const Settings = page(() => import('./pages/Settings.jsx'));
const HostingCard = lazy(() => import('./components/HostingCard.jsx'));
const LaunchModal = lazy(() => import('./components/LaunchModal.jsx'));

// Пятнадцать пунктов в сайдбаре — это не удобство, а ежедневный поиск «где что
// лежит». Меню теперь из пяти разделов (см. lib/nav.js), внутри раздела —
// вкладки. Старые адреса вроде #/money/analytics работают: они разрешаются в пару
// «раздел/вкладка», поэтому ссылки и закладки не ломаются.
const ROUTE_TITLES = {
  'today/today': ['Сегодня', 'Один следующий шаг, деньги и то, что мешает зарабатывать'],
  'create/studio': ['Студия', 'Запуск: каналы, темы, продукты, ИИ и автопилот'],
  'create/queue': ['Очередь роликов', 'Каждый этап, статус и ручные правки'],
  'create/calendar': ['Расписание', 'Слоты по аккаунтам и площадкам'],
  'create/clips': ['Нарезка из фильма', 'ИИ находит моменты, вертикальные клипы и график'],
  'create/series': ['Сериалы', 'Длинные истории: библия, сезон, фото-ряд, мид-роллы'],
  'create/themes': ['Темы и идеи', 'Ниша, продукт и генерация идей'],
  'channels/desk': ['Пульт каналов', 'Все каналы: цифры, голос, стиль и путь к деньгам'],
  'channels/competitors': ['Конкуренты', 'Разбор ниши: что работает и где свободный угол'],
  'channels/growth': ['Рост и охваты', 'Алгоритмы площадок, хуки, удержание, монетизация'],
  'channels/accounts': ['Аккаунты', 'Подключение, квоты и защита от блокировок'],
  'channels/trust': ['Правила', 'Что автоматизировано, где нужен человек, какие лимиты'],
  'money/totals': ['Деньги', 'Доход, расход, ROI и окупаемость каждого ролика'],
  'money/russia': ['Заработок в России', 'Где платят, тренды РФ и мультики: маршрут к первым деньгам'],
  'money/monetization': ['Монетизация', 'Пороги YouTube, VK и RUTUBE и когда канал их пройдёт'],
  'money/analytics': ['Аналитика', 'Просмотры, CTR, подписчики и эффективность тем'],
  'money/ads': ['Реклама и бренды', 'Кампании, маркировка ОРД и спонсорские деньги'],
  'money/products': ['Продукты', 'Ссылки, UTM и шаблоны интеграции'],
  'settings/main': ['Настройки', 'Режим, провайдеры, правила конвейера'],
  'settings/hosting': ['Хостинг', 'Том, адрес, пароль, место на диске'],
  'settings/logs': ['Журнал', 'Что произошло и когда — по каждому ролику'],
};

const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

const currentRoute = () => resolveRoute(window.location.hash);

// Заглушка на время загрузки куска: держит высоту и не даёт экрану «схлопнуться».
// Без неё переход на тяжёлую вкладку выглядел как мигание пустоты.
function PageFallback() {
  return (
    <div className="page">
      <div className="page-grid grid-4">{[0, 1, 2, 3].map((i) => <div className="skeleton" key={i} style={{ height: 108 }} />)}</div>
      <div className="skeleton" style={{ height: 300 }} />
    </div>
  );
}

// Хостинг — отдельная вкладка настроек: это разовая проверка, а не ежедневный
// экран. Раньше она стояла в Студии рядом с «Запустить» и мешала.
function SettingsHosting() {
  return (
    <div className="page">
      <HostingCard />
      <div className="notice">
        <Icon name="info" size={14} />
        <span>
          Чек-лист по шагам, тарифы и разбор сбоев — в{' '}
          <a className="link-btn" href="https://github.com/ogSulem/pulse/blob/main/docs/RAILWAY.md" target="_blank" rel="noreferrer">docs/RAILWAY.md <Icon name="arrowUpRight" size={10} /></a>
          . Всё, что можно проверить кодом, платформа проверяет сама и показывает здесь с готовым действием.
        </span>
      </div>
    </div>
  );
}

function Shell({ data, refresh, refreshLight, loading }) {
  const [route, setRoute] = useState(currentRoute());
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'dark');
  const [launch, setLaunch] = useState(false);
  const toast = useToast();

  useEffect(() => {
    const onHash = () => { setRoute(currentRoute()); setMenuOpen(false); window.scrollTo({ top: 0 }); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = (hash) => { window.location.hash = hash; };
  const section = sectionById(route.section);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    // адресная строка мобильного браузера тоже меняет цвет — иначе светлая
    // тема на телефоне остаётся с чёрной полосой сверху
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#f7f5fb' : '#07050b');
    try { localStorage.setItem('pulse.theme', next); } catch {}
  };

  const activeCount = (data.pipeline?.queued || 0) + (data.pipeline?.generating || 0);
  const reviewCount = data.pipeline?.review || 0;
  const badgeValue = (kind) => (kind === 'review' ? reviewCount : kind === 'active' ? activeCount : 0);
  // заголовок вкладки; описание раздела живёт в самом экране, а не в шапке
  const meta = { title: (ROUTE_TITLES[`${route.section}/${route.tab}`] || [section.title])[0] };

  // Один экран на пару «раздел/вкладка». Ничего не грузится заранее: вкладка
  // открывается по клику, поэтому первый экран остаётся быстрым.
  const screens = {
    'today/today': <Today onLaunch={() => setLaunch(true)} />,
    'create/studio': <Studio />,
    'create/queue': <Queue onLaunch={() => setLaunch(true)} />,
    'create/calendar': <Calendar />,
    'create/clips': <Clips />,
    'create/series': <Series />,
    'create/themes': <Projects />,
    'channels/desk': <Desk />,
    'channels/competitors': <Competitors />,
    'channels/growth': <Growth />,
    'channels/accounts': <Accounts />,
    'channels/trust': <Transparency />,
    'money/totals': <Money />,
    'money/russia': <Russia />,
    'money/monetization': <Monetization />,
    'money/analytics': <Analytics />,
    'money/ads': <Ads />,
    'money/products': <Products />,
    'settings/main': <Settings refresh={refresh} />,
    'settings/hosting': <SettingsHosting />,
    'settings/logs': <Logs />,
  };
  const screen = screens[`${route.section}/${route.tab}`] || screens['today/today'];

  const queue = data.pipeline?.queue || {};

  return (
    <div className="app">
      {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <a className="brand" href="#/" onClick={() => setMenuOpen(false)}>
          <Logo size={34} />
          <div>
            <div className="brand-name">Pulse</div>
            <div className="brand-sub">content engine</div>
          </div>
        </a>

        {/* Пять разделов. Внутри раздела — вкладки: так в меню не бывает
            пятнадцати строк, а всё нужное остаётся в одном клике. */}
        <nav className="col" style={{ gap: 2 }}>
          {SECTIONS.map((sec) => {
            const active = sec.id === route.section;
            return (
              <div key={sec.id}>
                <button
                  className={`nav-item ${active ? 'active' : ''}`}
                  onClick={() => go(routeHash(sec.id))}
                >
                  <Icon name={sec.icon} size={16} />
                  {sec.label}
                  {sec.badge && badgeValue(sec.badge) > 0 && <span className={`nav-badge ${sec.badge}`}>{badgeValue(sec.badge)}</span>}
                </button>
                {active && sec.tabs.length > 1 && (
                  <div className="nav-sub">
                    {sec.tabs.map((t) => (
                      <button
                        key={t.id}
                        className={`nav-sub-item ${route.tab === t.id ? 'on' : ''}`}
                        onClick={() => go(routeHash(sec.id, t.id))}
                      >
                        {t.label}
                        {t.id === 'queue' && reviewCount > 0 && <span className="nav-badge review">{reviewCount}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="mode-card">
            <div className="mode-line">
              <span>Режим</span>
              <b style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 5, height: 5, borderRadius: 9, background: 'var(--green)', boxShadow: '0 0 8px var(--green)' }} />
                {(data.settings?.mode || 'demo') === 'live' ? 'live' : 'demo'}
              </b>
            </div>
            <div className="mode-line"><span>В очереди</span><b>{queue.pending ?? 0}</b></div>
            <div className="mode-line"><span>Автопилот</span><b>{String(data.settings?.autopilot_global) === '1' ? 'вкл' : 'выкл'}</b></div>
          </div>
          <div className="user-card">
            <div className="avatar">PS</div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 650 }}>Owner</div>
              <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Pulse Studio</div>
            </div>
            <button className="btn btn-ghost btn-icon" title="Тема" onClick={toggleTheme}>
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
            </button>
            <button className="btn btn-ghost btn-icon" title="Выйти" onClick={async () => {
              // Сначала гасим cookie на сервере, иначе на телефоне вход вернётся
              // при следующей загрузке (cookie осталась бы живой).
              try { await api.logout(); } catch { /* уже не авторизованы — не страшно */ }
              setToken(null);
              window.location.reload();
            }}>
              <Icon name="logout" size={15} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <div className="mobile-bar">
          <button className="btn btn-ghost btn-icon" onClick={() => setMenuOpen(true)} aria-label="Меню"><Icon name="menu" /></button>
          <Logo size={26} />
          <span style={{ fontWeight: 750, letterSpacing: '-0.02em' }}>Pulse</span>
          <div style={{ marginLeft: 'auto' }}>
            <button className="btn btn-primary btn-sm" onClick={() => setLaunch(true)}><Icon name="plus" size={14} />Запуск</button>
          </div>
        </div>

        {section.tabs.length > 1 && (
          <div className="section-tabs">
            {section.tabs.map((t) => (
              <button
                key={t.id}
                className={`section-tab ${route.tab === t.id ? 'on' : ''}`}
                onClick={() => go(routeHash(section.id, t.id))}
              >
                <Icon name={t.icon} size={13} />{t.label}
              </button>
            ))}
          </div>
        )}

        <header className="topbar">
          {/* Одна строка: где я и что происходит. Подзаголовок раздела убран —
              он дублировал вкладки и заголовок самого экрана. */}
          <div>
            <div className="topbar-title">{meta.title}</div>
            <div className="topbar-sub">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 5, height: 5, borderRadius: 9, background: activeCount ? 'var(--violet-2)' : 'var(--green)', boxShadow: `0 0 8px ${activeCount ? 'var(--violet-2)' : 'var(--green)'}` }} />
                {activeCount ? `${activeCount} ${plural(activeCount, 'ролик', 'ролика', 'роликов')} в работе` : 'конвейер свободен'}
              </span>
              {reviewCount > 0 && <span>· {reviewCount} ждут подтверждения</span>}
            </div>
          </div>
          <div className="topbar-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => { refreshLight({ full: true }); toast.push({ title: 'Данные обновлены', tone: 'info' }); }} title="Обновить">
              <Icon name="refresh" size={14} className={loading ? 'spin' : ''} />
            </button>
            <button className={`btn btn-sm ${String(data.settings?.autopilot_global) === '1' ? 'btn-soft' : ''}`}
              onClick={async () => {
                const next = String(data.settings?.autopilot_global) === '1' ? '0' : '1';
                await api.updateSettings({ autopilot_global: next });
                refresh();
                toast.push({ title: next === '1' ? 'Автопилот включён' : 'Автопилот на паузе', tone: next === '1' ? 'success' : 'info', text: next === '1' ? 'Новые ролики будут выходить по расписанию' : 'Конвейер остановит публикации, черновики останутся' });
              }}>
              <Icon name={String(data.settings?.autopilot_global) === '1' ? 'pause' : 'play'} size={13} />
              {String(data.settings?.autopilot_global) === '1' ? 'Пауза' : 'Продолжить'}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => setLaunch(true)}>
              <Icon name="zap" size={14} />Запустить конвейер
            </button>
          </div>
        </header>

        {/* Честная рамка: в demo цифры и публикации симулированы. Без этой
            строки легко решить, что панель уже зарабатывает. */}
        {(data.settings?.mode || 'demo') !== 'live' && !loading && (
          <div className="demo-strip">
            <Icon name="info" size={14} />
            <span>
              <b>Демо-режим.</b> Ролики и доход симулируются. Для заработка: <code>PULSE_MODE=live</code>,
              каналы и ключи — дальше всё считает автопилот.
            </span>
            <a className="link-btn" href="#/settings/main">Настройки <Icon name="arrowUpRight" size={11} /></a>
          </div>
        )}

        {loading && !data.projects.length ? (
          <div className="page">
            <div className="page-grid grid-4">{[0, 1, 2, 3].map((i) => <div className="skeleton" key={i} style={{ height: 128 }} />)}</div>
            <div className="skeleton" style={{ height: 320 }} />
          </div>
        ) : (
          <Suspense fallback={<PageFallback />}>{screen}</Suspense>
        )}
      </div>

      <Suspense fallback={null}>
        <LaunchModal open={launch} onClose={() => setLaunch(false)} onDone={() => { refresh(); window.location.hash = '#/create/queue'; }} />
      </Suspense>
    </div>
  );
}

export default function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  // Обрыв связи видно сразу, а не через «Нет связи» на действии. Телефон в
  // метро теряет сеть на минуту — без полосы человек думает, что сломалась
  // панель, и начинает её перезагружать.
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  // Срезы, которые сервер обновляет по отдельности (см. GET /api/live).
  const [data, setData] = useState({ projects: [], accounts: [], products: [], settings: {}, pipeline: {}, episodes: [], logs: [], revs: {} });
  const [loading, setLoading] = useState(true);
  // Ошибка загрузки. Раньше сбой сети или 500 оставлял пустой экран без единого
  // слова — на телефоне это выглядело как «панель не работает». Теперь причина
  // и кнопка «Повторить» на виду.
  const [loadError, setLoadError] = useState('');

  // Отпечатки, которые уже показаны на экране. Уходят в следующий опрос, чтобы
  // сервер не присылал то же самое второй раз.
  const known = useRef({ rev: '', slices: {} });
  const remember = (res) => { if (res?.rev) known.current = { rev: res.rev, slices: res.revs || {} }; };

  /* Накатываем ответ /api/live по срезам.
     Ключевое: не пришедший срез остаётся тем же объектом. Страницы подписаны на
     конкретные значения (data.revs.episodes, data.pipeline.published) и не
     перезапускают загрузку, если их срез не менялся. Если не поменялось ничего
     вообще — возвращаем прежнее состояние, React не перерисовывает ничего. */
  const apply = useCallback((res) => {
    setData((prev) => {
      const next = { ...prev };
      let dirty = false;
      for (const key of ['pipeline', 'logs', 'projects', 'settings']) {
        if (res[key] !== undefined) { next[key] = res[key]; dirty = true; }
      }
      const prevRevs = prev.revs || {};
      if (res.revs && Object.keys(res.revs).some((k) => prevRevs[k] !== res.revs[k])) {
        next.revs = res.revs;
        dirty = true;
      }
      return dirty ? next : prev;
    });
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await api.bootstrap();
      remember(res);
      setData(res);
      setLoadError('');
    } catch (err) {
      if (err.status === 401) setAuthed(false);
      // status 0 — наш сетевой слой (см. lib/api.js): у него уже человеческий
      // текст («нет интернета» / «сервер не отвечает»), дублировать не нужно
      else if (!err.status) setLoadError(err.message || 'Нет связи с сервером');
      else setLoadError(`Сервер ответил ${err.status}. ${err.message || ''}`.trim());
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshing = useRef(false);
  // Возвращает true, если на сервере что-то изменилось: по этому признаку
  // опрос замедляется, когда панель открыта «на посмотреть».
  const refreshLight = useCallback(async (opts = {}) => {
    // Один запрос за раз: на медленном мобильном интернете ответы приходят
    // позже следующего тика, и без флага они наслаивались друг на друга.
    if (refreshing.current) return false;
    refreshing.current = true;
    try {
      const query = opts.full ? {} : { rev: known.current.rev, ...known.current.slices };
      const res = await api.live(query);
      remember(res);
      // Ничего не изменилось — не трогаем состояние и не перерисовываем панель
      if (res?.unchanged) return false;
      apply(res);
      return true;
    } catch (err) {
      if (err.status === 401) setAuthed(false);
      return false;
    } finally {
      refreshing.current = false;
    }
  }, [apply]);

  useEffect(() => {
    if (!authed) return;
    load();

    // Опрос адаптивный: пока в панели что-то происходит — раз в 6 секунд,
    // если пять тиков подряд ничего не изменилось — реже (12 → 20 → 60 с).
    // Панель часто оставляют открытой на весь день; ровный шестисекундный
    // стук тратил батарею телефона без всякой пользы. Как только данные
    // сдвинулись (или человек вернулся на вкладку) — снова 6 секунд.
    let stopped = false;
    let idle = 0;
    let timer = null;
    const delay = () => (idle >= 20 ? 60000 : idle >= 10 ? 20000 : idle >= 5 ? 12000 : 6000);

    const tick = async () => {
      if (stopped) return;
      if (!document.hidden) {
        const changed = await refreshLight();
        idle = changed ? 0 : idle + 1;
      }
      if (!stopped) timer = setTimeout(tick, delay());
    };

    timer = setTimeout(tick, 6000);
    const onVisible = () => {
      // Вернулись на вкладку — показываем актуальное сразу и возвращаем частоту
      if (document.hidden || stopped) return;
      idle = 0;
      clearTimeout(timer);
      tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authed, load, refreshLight]);

  useEffect(() => {
    const onUnauth = () => setAuthed(false);
    window.addEventListener('pulse:unauthorized', onUnauth);
    return () => window.removeEventListener('pulse:unauthorized', onUnauth);
  }, []);

  const value = useMemo(() => ({ data, refresh: load, refreshLight, loading }), [data, load, refreshLight, loading]);

  if (!authed) {
    return (
      <ToastProvider>
        <Suspense fallback={<div className="login-wrap"><div className="login-card"><div className="skeleton" style={{ height: 210 }} /></div></div>}>
          <Login onSuccess={() => { setAuthed(true); setLoading(true); }} />
        </Suspense>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      {!online && (
        <div className="offline-strip" role="status">
          <Icon name="alert" size={13} />
          Нет сети — показываем последние данные, действия подождут подключения
        </div>
      )}
      <AppCtx.Provider value={value}>
        {loadError && !data.projects.length ? (
          <div className="login-wrap">
            <div className="login-card" style={{ textAlign: 'center' }}>
              <div className="row" style={{ justifyContent: 'center', marginBottom: 14 }}><Logo size={34} /></div>
              <h1 style={{ fontSize: 18 }}>Панель не отвечает</h1>
              <p className="lead" style={{ marginTop: 6 }}>{loadError}</p>
              <div className="row" style={{ gap: 8, marginTop: 18, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button className="btn btn-primary" onClick={() => { setLoading(true); load().then(() => refreshLight()); }}>
                  <Icon name="refresh" size={14} />Повторить
                </button>
                <button className="btn btn-ghost" onClick={async () => {
                  try { await api.logout(); } catch { /* не авторизованы */ }
                  setToken(null);
                  window.location.reload();
                }}>
                  Войти заново
                </button>
              </div>
              <p className="field-hint" style={{ marginTop: 14 }}>
                Если панель открыта по IP без HTTPS, проверьте, что контейнер поднят:
                <span className="mono"> docker compose ps</span>
              </p>
            </div>
          </div>
        ) : (
          <Shell data={data} refresh={load} refreshLight={refreshLight} loading={loading} />
        )}
      </AppCtx.Provider>
    </ToastProvider>
  );
}

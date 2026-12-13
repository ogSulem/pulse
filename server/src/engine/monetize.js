// ─────────────────────────────────────────────────────────────────────────────
// Monetize Engine — «сколько осталось до денег» для каждого канала.
//
// Пороги проверены в 2026 году по официальным правилам и обзорам:
//   • YouTube Partner Program: 1 000 подписчиков и (4 000 часов просмотра
//     за 365 дней ИЛИ 10 млн просмотров Shorts за 90 дней). Нижний уровень
//     (членства, Super Chat, Shopping) — 500 подписчиков и (3 000 часов ИЛИ
//     3 млн просмотров Shorts) плюс 3 публичные загрузки за 90 дней.
//   • С 1 февраля 2027 года для НОВЫХ заявок те же пороги удваиваются:
//     8 000 часов или 20 млн просмотров Shorts. Кто подал заявку до этой даты
//     (и принял обновлённые условия), проходит по старым порогам — поэтому
//     приложение показывает дедлайн и считает «успеваем ли».
//   • Выплаты из пула Shorts идут только при ≥10 млн просмотров Shorts за
//     90 дней; при падении ниже выплаты по Shorts встают на паузу, а доход
//     с длинных видео продолжает капать. Деление пула: 55% длинные, 45% Shorts.
//   • Активность канала (иначе монетизация отключается): 1 000 часов за
//     365 дней, или 1 млн просмотров Shorts за 90 дней, или 2 длинных /
//     5 Shorts за 90 дней.
//   • Instagram: Gifts на Reels — 500 подписчиков, 18+, профессиональный
//     аккаунт, $0.01 за Star; Subscriptions — 10 000; Creator Marketplace —
//     1 000; Bonuses — только по приглашению (США/Корея, ≥5 млн просмотров
//     за 3 месяца). Прямой рекламной доли за просмотры Reels нет — деньги
//     приходят подарками, подписками и брендами, и приложение говорит это
//     честно, а не рисует «доход с просмотров».
// ─────────────────────────────────────────────────────────────────────────────
import { db, getSettings, nowIso } from '../core/db.js';
import { rpmFor } from './money.js';
import { VK_VIDEO_PROGRAM, RUTUBE_PROGRAM, RU_PLATFORMS } from './ru.js';

const DAY = 86400000;

export const YPP = {
  ads: { subs: 1000, watchHours: 4000, shortsViews: 10_000_000 },
  // с 01.02.2027 новые заявители считаются по удвоенным порогам
  ads2027: { subs: 1000, watchHours: 8000, shortsViews: 20_000_000 },
  fan: { subs: 500, watchHours: 3000, shortsViews: 3_000_000, uploads: 3 },
  shortsPool: 10_000_000,
  activity: { watchHours: 1000, shortsViews: 1_000_000, longForm: 2, shorts: 5 },
  split: { long: 55, shorts: 45 },
  deadline: '2027-02-01',
};

export const TT = {
  // Creator Rewards: 10 000 подписчиков, 100 000 просмотров за 30 дней и видео
  // длиннее минуты. Программа работает в 8 странах; России в списке нет, поэтому
  // для РФ честный путь — бренды, партнёрки и трафик на свой продукт.
  rewards: { followers: 10_000, views30: 100_000, minDurationSec: 61, countries: 8, ru: false },
  gifts: { followers: 1000 },
};

export const IG = {
  gifts: { followers: 500, starsUsd: 0.01 },
  subscriptions: { followers: 10_000 },
  marketplace: { followers: 1000 },
  bonuses: { views3m: 5_000_000, regions: ['US', 'KR'], inviteOnly: true },
};

/**
 * Действующие пороги. До дедлайна — обычные; после — удвоенные для новых
 * заявок. Если канал уже в программе, пороги не важны: плашка говорит «есть».
 */
export function ytRules({ asOf = new Date(), rulesDate = null } = {}) {
  const settings = getSettings();
  const cut = String(rulesDate || settings.ypp_rules_date || YPP.deadline).slice(0, 10);
  const now = asOf instanceof Date ? asOf : new Date(asOf);
  const passed = now.toISOString().slice(0, 10) >= cut;
  return {
    deadline: cut,
    pastDeadline: passed,
    ads: passed ? YPP.ads2027 : YPP.ads,
    adsBefore: YPP.ads,
    adsAfter: YPP.ads2027,
    fan: YPP.fan,
    shortsPool: YPP.shortsPool,
    activity: YPP.activity,
    split: YPP.split,
    note: passed
      ? 'Пороги для новых заявок удвоены: 8 000 часов или 20 млн просмотров Shorts.'
      : `До ${cut} заявка проходит по прежним порогам (4 000 часов или 10 млн Shorts). После — пороги удваиваются.`,
  };
}

const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

/** Просмотры Shorts и загрузки за окно (по умолчанию 90 дней). */
export function shortsWindow(accountId, { days = 90 } = {}) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(views),0) views, COUNT(*) uploads
      FROM publications
     WHERE account_id = ? AND status = 'published'
       AND COALESCE(published_at, created_at) >= ?
  `).get(accountId, iso(days)) || {};
  return { views: Number(row.views) || 0, uploads: Number(row.uploads) || 0 };
}

/** Длинные видео сериала: часы просмотра за 365 дней (привязка — канал сериала). */
export function longFormWindow(accountId, { days = 365 } = {}) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(e.views * COALESCE(NULLIF(e.duration_sec,0), s.episode_sec, 0)),0) secs,
           COUNT(*) episodes,
           COALESCE(SUM(e.revenue_cents),0) cents
      FROM series_episodes e
      JOIN series s ON s.id = e.series_id
     WHERE s.account_id = ? AND e.stage = 'published'
       AND COALESCE(e.published_at, e.updated_at) >= ?
  `).get(accountId, iso(days)) || {};
  const secs = Number(row.secs) || 0;
  return {
    hours: Math.round((secs / 3600) * 10) / 10,
    episodes: Number(row.episodes) || 0,
    revenueCents: Number(row.cents) || 0,
  };
}

/** Сколько подписчиков прибавилось за N дней — по дневной истории канала. */
export function followerPace(accountId, { days = 30 } = {}) {
  const rows = db.prepare(`
    SELECT day, followers FROM channel_daily
     WHERE account_id = ? AND day >= ? ORDER BY day ASC
  `).all(accountId, iso(days).slice(0, 10));
  if (rows.length < 2) return { delta: 0, perDay: 0, days: rows.length };
  const delta = (Number(rows[rows.length - 1].followers) || 0) - (Number(rows[0].followers) || 0);
  const span = Math.max(1, rows.length - 1);
  return { delta, perDay: delta / span, days: rows.length };
}

function pct(have, need) {
  if (!need) return 100;
  return Math.max(0, Math.min(100, Math.round((have / need) * 1000) / 10));
}

function etaDays(missing, perDay) {
  if (missing <= 0) return 0;
  if (!perDay || perDay <= 0) return null;
  return Math.ceil(missing / perDay);
}

/**
 * Лестница монетизации одного канала: что уже есть, чего не хватает, когда
 * будет при текущем темпе и что делать в первую очередь.
 */
export function channelLadder(accountOrId, { asOf = new Date() } = {}) {
  const account = typeof accountOrId === 'string'
    ? db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountOrId)
    : accountOrId;
  if (!account) return null;
  const settings = getSettings();
  const rules = ytRules({ asOf, rulesDate: settings.ypp_rules_date });
  const platform = String(account.platform || 'youtube');
  const followers = Number(account.followers) || 0;
  const tier = String(account.ypp_tier || '');
  const pace = followerPace(account.id);
  const views90 = shortsWindow(account.id, { days: 90 });
  const views30 = shortsWindow(account.id, { days: 30 });
  const long = longFormWindow(account.id, { days: 365 });
  const long30 = longFormWindow(account.id, { days: 30 });

  // У каждой площадки своя модель денег. Считать TikTok по порогам YouTube —
  // значит обещать владельцу то, чего площадка не платит.
  const family = platform === 'instagram' || platform === 'reels'
    ? 'instagram'
    : platform === 'tiktok' ? 'tiktok' : 'youtube';

  if (family === 'tiktok') return tiktokLadder({ account, pace, followers, views30 });
  if (RU_PLATFORMS[platform]) return ruLadder({ account, pace });

  if (family === 'instagram') {
    const igViews90 = db.prepare(`
      SELECT COALESCE(SUM(views),0) v FROM publications
       WHERE account_id = ? AND status = 'published'
         AND COALESCE(published_at, created_at) >= ?
    `).get(account.id, iso(90))?.v || 0;
    const gifts = followers >= IG.gifts.followers;
    const subs = followers >= IG.subscriptions.followers;
    const rows = [
      { key: 'gifts', label: 'Подарки (Gifts) на Reels', have: followers, need: IG.gifts.followers, unit: 'подписчиков', pct: pct(followers, IG.gifts.followers), etaDays: etaDays(IG.gifts.followers - followers, pace.perDay), done: gifts, hint: '500 подписчиков, 18+, профессиональный аккаунт. $0.01 за Star, выплата ~21-го числа.' },
      { key: 'marketplace', label: 'Creator Marketplace', have: followers, need: IG.marketplace.followers, unit: 'подписчиков', pct: pct(followers, IG.marketplace.followers), etaDays: etaDays(IG.marketplace.followers - followers, pace.perDay), done: followers >= IG.marketplace.followers, hint: 'Заказы брендов и коллаборации — основной доход в Reels.' },
      { key: 'subscriptions', label: 'Подписки (Subscriptions)', have: followers, need: IG.subscriptions.followers, unit: 'подписчиков', pct: pct(followers, IG.subscriptions.followers), etaDays: etaDays(IG.subscriptions.followers - followers, pace.perDay), done: subs, hint: '10 000 подписчиков — платные подписки на закрытый контент.' },
      { key: 'bonuses', label: 'Бонусы за Reels', have: Number(igViews90), need: IG.bonuses.views3m, unit: 'просмотров за 90 дней', pct: pct(igViews90, IG.bonuses.views3m), etaDays: null, done: false, hint: 'Только по приглашению (США, Корея), ≥5 млн просмотров за 3 месяца. В России недоступно — не обещаем.' },
    ];
    const stage = subs ? 'subscriptions' : gifts ? 'gifts' : 'building';
    // ближайший незакрытый порог с известным темпом — это и есть «когда»
    const near = rows.find((r) => !r.done && r.etaDays != null) || null;
    return {
      platform: 'instagram',
      etaDays: near ? near.etaDays : (gifts ? 0 : null),
      etaDate: near ? new Date(Date.now() + near.etaDays * DAY).toISOString().slice(0, 10) : null,
      followerCount: followers,
      pace,
      views90: Number(igViews90),
      views30: Number(views30.views),
      stage,
      next: rows.find((r) => !r.done) || null,
      progress: rows,
      revenueNote: 'Прямой платы за просмотры Reels нет: деньги — подарки Stars, подписки, бренды и партнёрские ссылки.',
      notes: [
        'Профессиональный аккаунт и подключённый payout-аккаунт — обязательное условие выплат.',
        'Без payout-аккаунта лимит $500 на инструмент и $1 500 за 3 месяца.',
      ],
    };
  }

  // ── YouTube ───────────────────────────────────────────────────────────────
  const target = tier === 'ads' ? rules.adsBefore : rules.ads;
  const uploadsOk = views90.uploads >= rules.fan.uploads;
  const hoursDone = long.hours >= target.watchHours;
  const shortsDone = views90.views >= target.shortsViews;
  const fanHoursDone = long.hours >= rules.fan.watchHours;
  const fanShortsDone = views90.views >= rules.fan.shortsViews;
  const adsReady = followers >= target.subs && (hoursDone || shortsDone);
  const fanReady = followers >= rules.fan.subs && uploadsOk && (fanHoursDone || fanShortsDone);
  const activityOk = long.hours >= rules.activity.watchHours
    || views90.views >= rules.activity.shortsViews
    || (long.episodes >= rules.activity.longForm && views90.uploads >= rules.activity.shorts)
    || (long.episodes + views90.uploads) >= 2;

  const stage = tier === 'ads' ? 'ads' : tier === 'fan' ? 'fan' : adsReady ? 'ready_ads' : fanReady ? 'ready_fan' : 'building';
  const nextTier = tier === 'ads' ? null : adsReady ? 'ads' : fanReady ? 'fan' : 'fan';

  const shortsRate = views30.views / 30;                        // просмотров в день
  const hoursRate = long30.hours / 30;                          // часов в день (по последнему месяцу)
  const needViewTarget = tier === 'ads' ? null : target;
  const rows = [
    {
      key: 'subs',
      label: 'Подписчики',
      have: followers,
      need: target.subs,
      unit: '',
      pct: pct(followers, target.subs),
      etaDays: etaDays(target.subs - followers, pace.perDay),
      done: followers >= target.subs,
      hint: 'Подписчик считается один раз — накрутка и «взаимные подписки» ведут к отказу.',
    },
    {
      key: 'hours',
      label: 'Часы просмотра длинных видео (365 дней)',
      have: long.hours,
      need: target.watchHours,
      unit: 'ч',
      pct: pct(long.hours, target.watchHours),
      etaDays: hoursDone ? 0 : etaDays(target.watchHours - long.hours, hoursRate),
      done: hoursDone,
      hint: 'Часы берутся только с длинных видео. Просмотры Shorts сюда не входят.',
    },
    {
      key: 'shorts',
      label: 'Просмотры Shorts (90 дней)',
      have: views90.views,
      need: target.shortsViews,
      unit: '',
      pct: pct(views90.views, target.shortsViews),
      etaDays: etaDays(target.shortsViews - views90.views, shortsRate),
      done: shortsDone,
      hint: 'В счёт идут «вовлечённые» просмотры Shorts: короткие свайпы не считаются.',
    },
    {
      key: 'uploads',
      label: 'Публичные загрузки (90 дней)',
      have: views90.uploads,
      need: rules.fan.uploads,
      unit: '',
      pct: pct(views90.uploads, rules.fan.uploads),
      etaDays: etaDays(rules.fan.uploads - views90.uploads, views90.uploads > 0 ? views90.uploads / 90 : 0),
      done: uploadsOk,
      hint: 'Для нижнего уровня нужно минимум 3 публичных видео за 90 дней.',
    },
  ];

  // «Когда» считаем по логике требований, а не по самой медленной строке:
  // подписчики обязательны (AND), а часы и Shorts — альтернатива (OR), поэтому
  // нужен самый быстрый из двух путей, а не самый медленный.
  const subsEta = followers >= target.subs ? 0 : etaDays(target.subs - followers, pace.perDay);
  const paths = [hoursDone ? 0 : (hoursRate > 0 ? etaDays(target.watchHours - long.hours, hoursRate) : null),
    shortsDone ? 0 : (shortsRate > 0 ? etaDays(target.shortsViews - views90.views, shortsRate) : null)]
    .filter((v) => v != null);
  const pathEta = paths.length ? Math.min(...paths) : null;
  const parts = [subsEta, pathEta].filter((v) => v != null);
  const etaDaysFinal = adsReady || fanReady ? 0 : (parts.length ? Math.max(...parts) : null);
  const etaDate = etaDaysFinal != null ? new Date(Date.now() + etaDaysFinal * DAY).toISOString().slice(0, 10) : null;

  const notes = [];
  if (rules.pastDeadline) notes.push('Дедлайн 01.02.2027 прошёл: заявка считается по удвоенным порогам.');
  else if (needsMoreThanHalf({ rules, long, views90 })) notes.push(`Успеваем до ${rules.deadline}: подайте заявку раньше — дальше пороги удваиваются.`);
  if (tier === 'ads') notes.push('Канал уже в YPP — пороги пройдены, следим за активностью (1 000 часов/1 млн Shorts за 90 дней).');
  if (tier === 'fan') notes.push('Открыт нижний уровень: членства, Super Chat, Shopping. До рекламы — пороги выше.');
  if (views90.views > 0 && views90.views < rules.shortsPool) notes.push(`До выплат из пула Shorts нужно 10 млн просмотров за 90 дней (сейчас ${fmt(views90.views)}). Длинные видео платят независимо.`);
  if (!long.episodes) notes.push('Длинных видео нет — путь через часы просмотра закрыт. Либо запускать сериал, либо идти к 10 млн просмотров Shorts.');
  if (!activityOk) notes.push('Активность ниже порога — при долгом простое монетизация отключается. Нужна хотя бы одна публикация в месяц.');
  if (Number(account.strikes) > 0) notes.push('Есть страйки: заявку в YPP не одобрят, пока действует страйк.');

  return {
    platform: 'youtube',
    followerCount: followers,
    pace,
    views90: views90.views,
    views30: views30.views,
    uploads90: views90.uploads,
    longForm: long,
    stage,
    tier: tier || null,
    adsReady,
    fanReady,
    next: nextTier,
    progress: rows,
    etaDays: etaDaysFinal,
    etaDate,
    rules: {
      deadline: rules.deadline,
      pastDeadline: rules.pastDeadline,
      current: needViewTarget || target,
      doubled: rules.adsAfter,
      note: rules.note,
    },
    split: rules.split,
    revenueNote: 'Доход с просмотров появляется только после подключения YPP; до этого просмотры — это охват, а не деньги.',
    notes,
  };
}

/** TikTok: подарки в прямых эфирах и Creator Rewards (в РФ недоступна). */
function tiktokLadder({ account, pace, followers, views30 }) {
  const rewards = TT.rewards;
  const rows = [
    {
      key: 'gifts', label: 'Подарки в эфирах (LIVE)', have: followers, need: TT.gifts.followers, unit: 'подписчиков',
      pct: pct(followers, TT.gifts.followers), etaDays: etaDays(TT.gifts.followers - followers, pace.perDay),
      done: followers >= TT.gifts.followers, hint: '1 000 подписчиков и 18+ — подарки за эфиры.',
    },
    {
      key: 'rewards', label: 'Creator Rewards (просмотры)', have: Number(views30.views), need: rewards.views30, unit: 'просмотров/30 дн',
      pct: pct(views30.views, rewards.views30), etaDays: etaDays(rewards.views30 - Number(views30.views), Number(views30.views) / 30),
      done: Number(views30.views) >= rewards.views30, hint: '10 000 подписчиков, 100 000 просмотров за 30 дней, видео длиннее минуты. Работает в 8 странах — России среди них нет.',
    },
    {
      key: 'followers', label: 'Подписчики для программы', have: followers, need: rewards.followers, unit: '',
      pct: pct(followers, rewards.followers), etaDays: etaDays(rewards.followers - followers, pace.perDay),
      done: followers >= rewards.followers, hint: 'Подписчики считаются без накрутки: за неё программу закрывают.',
    },
  ];
  const gifts = followers >= TT.gifts.followers;
  const rewardsReady = followers >= rewards.followers && Number(views30.views) >= rewards.views30;
  const stage = rewardsReady ? 'ads' : gifts ? 'gifts' : 'building';
  return {
    platform: 'tiktok',
    followerCount: followers,
    pace,
    views90: Number(views30.views),
    views30: Number(views30.views),
    stage,
    next: rewardsReady ? null : 'rewards',
    progress: rows,
    etaDays: rewardsReady ? 0 : (rows[0].etaDays ?? null),
    etaDate: rows[0].etaDays != null ? new Date(Date.now() + rows[0].etaDays * DAY).toISOString().slice(0, 10) : null,
    revenueNote: 'В России TikTok не платит за просмотры: деньги — бренды, партнёрские ссылки и трафик на свой продукт. Просмотры здесь работают как охват.',
    notes: [
      'Creator Rewards доступна в 8 странах; для РФ это ориентир, а не обещание.',
      'Подарки в прямых эфирах требуют 1 000 подписчиков — это самый быстрый путь к первым деньгам на площадке.',
    ],
  };
}

/**
 * Лестница для российских площадок. Считать VK по порогам YouTube — значит
 * обещать выплаты, которых нет: у VK часы идут только с горизонтали от 3 минут,
 * у RUTUBE порог в просмотрах, а клипы не монетизируются вообще.
 */
function ruLadder({ account, pace }) {
  const platform = String(account.platform);
  const info = RU_PLATFORMS[platform];
  const followers = Number(account.followers) || 0;
  const stat = (() => {
    try {
      const q = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(p.views),0) views,
          COALESCE(SUM(CASE WHEN p.status = 'published' THEN 1 ELSE 0 END),0) published
        FROM publications p WHERE p.account_id = ?`).get(account.id);
      return { posts: Number(q?.published || 0), views: Number(q?.views || 0) };
    } catch { return { posts: 0, views: 0 }; }
  })();
  // минуты смотрят только у горизонтали: вертикаль в программу VK не входит
  const watchMinutes = db.prepare(`SELECT COALESCE(SUM(CASE WHEN p.watch_avg > 0 THEN p.views * p.watch_avg / 100.0 ELSE p.views * 0.35 END),0) m
    FROM publications p WHERE p.account_id = ? AND p.platform = 'vk_video' AND p.status = 'published'`).get(account.id)?.m || 0;

  if (platform === 'vk_video') {
    const prog = VK_VIDEO_PROGRAM;
    const rows = [
      { key: 'followers', label: 'Подписчики канала', have: followers, need: prog.followers, unit: '', pct: pct(followers, prog.followers), etaDays: etaDays(prog.followers - followers, pace.perDay), done: followers >= prog.followers, hint: 'Клипы и вертикаль в программу не входят — подписчиков набираем горизонталью.' },
      { key: 'minutes', label: 'Минуты просмотра (90 дней)', have: Math.round(watchMinutes), need: prog.watchMinutes, unit: 'мин', pct: pct(watchMinutes, prog.watchMinutes), etaDays: null, done: watchMinutes >= prog.watchMinutes, hint: `500 часов за 90 дней — это ${fmt(prog.watchMinutes)} минут. Считает VK, у нас — оценка по досмотру.` },
      { key: 'long', label: 'Ролики от 3 минут', have: 0, need: prog.longVideos, unit: '', pct: 0, etaDays: null, done: false, hint: 'Минимум три горизонтальных ролика от 3 минут, один из них — свежий (180 дней).' },
      { key: 'ai', label: 'Авторский видеоряд, а не ИИ-слайдшоу', have: 0, need: 1, unit: '', pct: 0, etaDays: null, done: false, hint: 'VK вправе не засчитывать видео, созданное с помощью ИИ: финальный монтаж, голос и правки — авторские.' },
    ];
    return {
      platform: 'vk_video', followerCount: followers, pace, stage: 'building',
      etaDays: rows[0].etaDays, etaDate: rows[0].etaDays != null ? new Date(Date.now() + rows[0].etaDays * DAY).toISOString().slice(0, 10) : null,
      next: rows.find((r) => !r.done) || null, progress: rows,
      revenueNote: 'Партнёрская программа VK Видео платит за горизонтальные ролики от минуты; ставка не публикуется — зависит от рекламы и темы.',
      notes: prog.notes,
    };
  }

  if (platform === 'rutube') {
    const prog = RUTUBE_PROGRAM;
    const rows = [
      { key: 'views', label: 'Просмотры с 2021 года', have: stat.views, need: prog.views, unit: '', pct: pct(stat.views, prog.views), etaDays: null, done: stat.views >= prog.views, hint: 'Считаются все просмотры канала с 1 января 2021; зачётный просмотр — непрерывные 60+ секунд.' },
      { key: 'videos', label: 'Видео с доступом «Для всех»', have: stat.posts, need: prog.videosForAll, unit: '', pct: pct(stat.posts, prog.videosForAll), etaDays: null, done: stat.posts >= prog.videosForAll, hint: 'Минимум два публичных видео; приватные и «по ссылке» не считаются.' },
      { key: 'status', label: 'Статус самозанятого или ИП', have: 0, need: 1, unit: '', pct: 0, etaDays: null, done: false, hint: 'Физлицам монетизация недоступна: статус оформляется за пару минут в «Мой налог».' },
      { key: 'unique', label: 'Уникальный видеоряд', have: 0, need: 1, unit: '', pct: 0, etaDays: null, done: false, hint: 'Тот же файл, опубликованный на другой площадке, для монетизации не засчитают.' },
    ];
    return {
      platform: 'rutube', followerCount: followers, pace, stage: stat.views >= prog.views ? 'ready' : 'building',
      etaDays: null, etaDate: null, next: rows.find((r) => !r.done) || null, progress: rows,
      revenueNote: 'RUTUBE платит по охватам, ставка не публикуется; минимальная выплата 3000 ₽, заявку рассматривают до 30 дней.',
      notes: prog.notes,
    };
  }

  // Клипы и Telegram: доход не от площадки. Показываем не «порог», а воронку —
  // сколько зрителей ушло дальше. Пустые проценты здесь были бы обманом.
  return {
    platform, followerCount: followers, pace, stage: 'funnel',
    etaDays: null, etaDate: null, next: null,
    progress: [
      { key: 'reach', label: 'Просмотры (охват воронки)', have: stat.views, need: 0, unit: '', pct: 100, etaDays: null, done: true, hint: 'Просмотры не оплачиваются — они приводят зрителя в сообщество и на продукт.' },
      { key: 'posts', label: 'Клипов вышло', have: stat.posts, need: 0, unit: '', pct: 100, etaDays: null, done: true, hint: 'Регулярность важнее количества: 1 клип в день лучше 20 за один вечер.' },
    ],
    revenueNote: info?.money || 'Прямого дохода с площадки нет: деньги приходят через продукт и переходы.',
    notes: info?.warnings || [],
  };
}

function needsMoreThanHalf({ rules, long, views90 }) {
  const hoursLeft = rules.adsBefore.watchHours - long.hours;
  const viewsLeft = rules.adsBefore.shortsViews - views90.views;
  return hoursLeft > 0 && viewsLeft > 0;
}

function fmt(n) {
  return new Intl.NumberFormat('ru-RU').format(Math.round(Number(n) || 0));
}

/** Сводка по всем каналам: кто ближе всех к деньгам и сколько до первой выплаты. */
export function monetizationBoard({ projectId = null } = {}) {
  const accounts = projectId
    ? db.prepare('SELECT * FROM accounts WHERE project_id = ? ORDER BY followers DESC').all(projectId)
    : db.prepare('SELECT * FROM accounts ORDER BY followers DESC').all();
  const rows = accounts.map((a) => ({
    account: {
      id: a.id,
      handle: a.handle,
      platform: a.platform,
      name: a.display_name,
      followers: Number(a.followers) || 0,
      avatar_hue: Number(a.avatar_hue) || 270,
      ypp_tier: a.ypp_tier || '',
      project_id: a.project_id || null,
    },
    ladder: channelLadder(a),
  }));
  const ready = rows.filter((r) => ['ads', 'ready_ads', 'subscriptions', 'gifts'].includes(r.ladder?.stage));
  const next = rows.filter((r) => r.ladder?.etaDays != null).sort((a, b) => a.ladder.etaDays - b.ladder.etaDays)[0] || null;
  return {
    rules: ytRules(),
    accounts: rows,
    summary: {
      total: rows.length,
      monetized: ready.length,
      youtube: rows.filter((r) => r.ladder?.platform === 'youtube').length,
      instagram: rows.filter((r) => r.ladder?.platform === 'instagram').length,
      // РФ-срез: сколько каналов на площадках, которые реально платят в России
      ru: {
        vk_video: rows.filter((r) => r.account.platform === 'vk_video').length,
        rutube: rows.filter((r) => r.account.platform === 'rutube').length,
        vk_clips: rows.filter((r) => r.account.platform === 'vk_clips').length,
        telegram: rows.filter((r) => r.account.platform === 'telegram').length,
      },
      nearest: next ? { accountId: next.account.id, handle: next.account.handle, etaDays: next.ladder.etaDays, etaDate: next.ladder.etaDate } : null,
    },
  };
}

/**
 * Дневной снимок каналов: подписчики, просмотры, публикации, деньги.
 * Идемпотентно (одна строка на канал в день) — можно звать сколько угодно раз.
 */
export function snapshotChannels({ day = null } = {}) {
  const date = (day || nowIso()).slice(0, 10);
  const since = new Date(Date.now() - 30 * DAY).toISOString();
  const accounts = db.prepare('SELECT * FROM accounts').all();
  const insert = db.prepare(`
    INSERT INTO channel_daily (account_id, day, followers, views, posts, revenue_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, day) DO UPDATE SET
      followers = excluded.followers, views = excluded.views,
      posts = excluded.posts, revenue_cents = excluded.revenue_cents
  `);
  let written = 0;
  for (const a of accounts) {
    const pub = db.prepare(`
      SELECT COALESCE(SUM(views),0) v, COUNT(*) c FROM publications
       WHERE account_id = ? AND status = 'published' AND COALESCE(published_at, created_at) >= ?
    `).get(a.id, since) || {};
    const long = longFormWindow(a.id, { days: 30 });
    insert.run(a.id, date, Number(a.followers) || 0, Number(pub.v) || 0, Number(pub.c) || 0, long.revenueCents, nowIso());
    written += 1;
  }
  return { day: date, accounts: written };
}

/** История одного канала для графика (по умолчанию 30 дней). */
export function channelHistory(accountId, { days = 30 } = {}) {
  const rows = db.prepare(`
    SELECT day, followers, views, posts, revenue_cents FROM channel_daily
     WHERE account_id = ? AND day >= ? ORDER BY day ASC
  `).all(accountId, new Date(Date.now() - days * DAY).toISOString().slice(0, 10));
  return rows.map((r) => ({
    day: r.day,
    followers: Number(r.followers) || 0,
    views: Number(r.views) || 0,
    posts: Number(r.posts) || 0,
    revenue: Math.round((Number(r.revenue_cents) || 0) / 100),
  }));
}

/** Оценка денег канала за 30 дней: факт по сериям + оценка по RPM для монетизированных. */
export function channelRevenue(account, ladder, { days = 30 } = {}) {
  const actual = longFormWindow(account.id, { days }).revenueCents / 100;
  if (!ladder || !['ads', 'ready_ads', 'subscriptions', 'gifts'].includes(ladder.stage)) {
    return { rub: Math.round(actual), estimated: false, note: 'просмотры ещё не монетизированы' };
  }
  const views = db.prepare(`
    SELECT COALESCE(SUM(views),0) v FROM publications
     WHERE account_id = ? AND status = 'published' AND COALESCE(published_at, created_at) >= ?
  `).get(account.id, new Date(Date.now() - days * DAY).toISOString())?.v || 0;
  const est = (Number(views) / 1000) * rpmFor(String(account.platform || 'youtube'));
  return { rub: Math.round(actual + est), estimated: true, note: 'оценка по RPM площадки' };
}

export function monetizationMeta() {
  const settings = (() => { try { return getSettings(); } catch { return {}; } })();
  return {
    // РФ-программы: пороги и оговорки, которые нельзя смягчать
    ru: {
      vk: VK_VIDEO_PROGRAM,
      rutube: RUTUBE_PROGRAM,
      taxStatus: settings.tax_status || 'person',
      inPrograms: { vk: Number(settings.vk_program) === 1, rutube: Number(settings.rutube_program) === 1 },
    },
    youtube: {
      ads: YPP.ads,
      ads2027: YPP.ads2027,
      fan: YPP.fan,
      deadline: getSettings().ypp_rules_date || YPP.deadline,
      shortsPool: YPP.shortsPool,
      activity: YPP.activity,
      split: YPP.split,
    },
    instagram: IG,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Лимиты площадок — единственный источник правды.
// Раньше потолки были продублированы в четырёх местах (пайплайн, прозрачность,
// гейт публикации, API аккаунта) и расходились: например, гейт показывал 50 для
// Shorts, а публикация упиралась в 20. Теперь считаем здесь.
// ─────────────────────────────────────────────────────────────────────────────
import { num } from '../core/utils.js';

// Российские площадки стоят рядом с прежними: для РФ-рынка VK и RUTUBE —
// основной канал охвата и единственные площадки, которые реально платят
// резиденту РФ за просмотры (см. engine/ru.js).
export const PLATFORMS = ['reels', 'tiktok', 'youtube', 'vk_clips', 'vk_video', 'rutube', 'telegram'];

/** Площадки, которые Pulse публикует сам, через API площадки. */
export const API_PLATFORMS = ['reels', 'tiktok', 'youtube'];

/** Площадки с ручной загрузкой: у VK и RUTUBE нет открытого API публикации. */
export const MANUAL_PLATFORMS = ['vk_clips', 'vk_video', 'rutube', 'telegram'];

export const PLATFORM_LABELS = {
  reels: 'Instagram Reels',
  tiktok: 'TikTok',
  youtube: 'YouTube Shorts',
  vk_clips: 'VK Клипы',
  vk_video: 'VK Видео',
  rutube: 'RUTUBE',
  telegram: 'Telegram',
};

/** Горизонтальные площадки: там живут длинные ролики и деньги, а не охват. */
export const HORIZONTAL_PLATFORMS = ['vk_video', 'rutube'];

export const platformLabel = (platform) => PLATFORM_LABELS[platform] || platform;

/**
 * Технические лимиты API площадок (не наши настройки) — факты, на которые
 * опирается расчёт. Порядок величин проверен по документации площадок на 2026 год.
 */
export const PLATFORM_API_LIMITS = {
  tiktok: {
    per24h: 15, initPerMin: 6,
    description: 2200, comment: 150, hashtags: 8,
    note: 'Content Posting API: ~15 постов/24 ч на креатора, 6 init/мин; ссылки в описании не кликабельны',
  },
  reels: {
    per24h: 50, initPerMin: 25,
    description: 2200, comment: 2200, hashtags: 30,
    note: 'Instagram Graph API: 50 публикаций в скользящие 24 ч, ссылка в описании кликабельна',
  },
  youtube: {
    per24h: 100, initPerMin: 6,
    description: 5000, title: 100, tags: 4600, hashtags: 15,
    note: 'YouTube Data API: 100 videos.insert в сутки (квота проекта, сброс в полночь PT); заголовок ≤100, описание ≤5000 байт',
  },
  // ── РФ-площадки ──────────────────────────────────────────────────────────
  // У VK и RUTUBE нет открытого API публикации для авторов, поэтому «лимит API»
  // здесь — это лимит самой платформы на загрузку и метаданные. Pulse не
  // выдумывает вызовы, которых нет: публикация готовится и отдаётся файлом,
  // а отметка о выходе ставится вручную или вебхуком.
  vk_clips: {
    per24h: 10, initPerMin: 3,
    description: 2200, title: 100, hashtags: 15, videoMaxSec: 180,
    note: 'VK Клипы: вертикаль до 3 минут, ручная загрузка. Выплат за клипы нет — только охват и донаты.',
  },
  vk_video: {
    per24h: 10, initPerMin: 3,
    description: 5000, title: 100, hashtags: 15, videoMaxSec: 43200,
    note: 'VK Видео: горизонталь от 3 минут для партнёрской программы; ИИ-видео VK вправе не засчитать',
  },
  rutube: {
    per24h: 10, initPerMin: 3,
    description: 5000, title: 100, hashtags: 15, videoMaxSec: 10800,
    note: 'RUTUBE: горизонталь и Shorts 2 с – 3 мин; видео «Для всех», уникальный видеоряд, статус самозанятого',
  },
  telegram: {
    per24h: 20, initPerMin: 5,
    description: 4096, title: 100, hashtags: 10, videoMaxSec: 180,
    note: 'Telegram: короткие видео до 3 минут и кружки; выплат за просмотры нет — это трафик на продукт',
  },
};

/**
 * Рабочий потолок Pulse: заметно ниже технического лимита, потому что алгоритму
 * нужен ровный темп, а не выжигание квоты за час. Зависит от настроенного темпа
 * на аккаунт (`max_daily_per_account`).
 */
export function platformCap(platform, settings) {
  const perAccount = num(settings?.max_daily_per_account, 3);
  const hard = PLATFORM_API_LIMITS[platform]?.per24h || 50;
  // Ручные площадки не жгут квоту API: у них потолок — время автора, а не
  // ошибка 429. Держим тот же темп, что и у остальных, но без множителя на
  // «сколько успеет API».
  const soft = platform === 'tiktok'
    ? perAccount * 5
    : platform === 'youtube'
      ? perAccount * 5
      : platform === 'vk_clips' || platform === 'telegram'
        ? perAccount * 4
        : platform === 'vk_video' || platform === 'rutube'
          ? perAccount
          : perAccount * 17;
  return Math.min(soft, hard);
}

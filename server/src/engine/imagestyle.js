// ─────────────────────────────────────────────────────────────────────────────
// Стили изображения: фотореализм, мультик, аниме, пластилин, пиксель-арт.
//
// Раньше `stylizePrompt` всегда добавлял «cinematic film still, photorealistic»,
// поэтому «нейросетевой мультик» в Pulse был физически невозможен: любой кадр
// получался фотореалистичным. Теперь стиль — часть запроса к модели и часть
// библии серии, а не константа в провайдере.
//
// Контракт: styleOf(id) → { id, label, prompt, negative, palette, craft }.
// `palette` — палитра процедурных плашек, чтобы кадр и плашка не спорили
// по цвету, когда провайдер картинок недоступен.
// ─────────────────────────────────────────────────────────────────────────────

export const IMAGE_STYLES = {
  photo: {
    id: 'photo',
    label: 'Фотореализм',
    short: 'фото',
    prompt: 'cinematic film still, photorealistic, dramatic lighting, shallow depth of field, 35mm, film grain',
    negative: 'cartoon, anime, illustration, 3d render, flat colors',
    palette: 'ash',
    craft: 'Документальная камера: работает на серьёзных историях, но не на детской аудитории.',
  },
  cartoon: {
    id: 'cartoon',
    label: 'Мультфильм',
    short: 'мультик',
    // Ключевые слова подобраны под бесплатные модели (Flux/SD): без «2d flat
    // vector» они уходят в 3D-рендер, а нам нужна рисованная фактура.
    prompt: '2d animated cartoon still, bold clean outlines, flat cel shading, expressive faces, hand-drawn background, warm saturated colors, children animation',
    negative: 'photorealistic, photograph, 3d render, cgi, realistic skin, gritty, noisy texture',
    palette: 'amber',
    craft: 'Постоянный герой и яркая палитра: мультик узнают по силуэту, а не по сюжету.',
  },
  anime: {
    id: 'anime',
    label: 'Аниме',
    short: 'аниме',
    prompt: 'anime key visual, cel shaded, clean lineart, detailed background art, dramatic rim light, studio quality',
    negative: 'photorealistic, photograph, 3d render, western cartoon, ugly, extra fingers',
    palette: 'violet',
    craft: 'Драматургия кадра: аниме держит паузу и крупный план глаз — это работает на 8–14 лет.',
  },
  clay: {
    id: 'clay',
    label: 'Пластилин',
    short: 'пластилин',
    prompt: 'claymation still, handmade plasticine characters, visible fingerprints, stop-motion set, soft studio light, tilt-shift miniature',
    negative: 'photorealistic, photograph, 2d flat, anime, digital painting, glossy cgi',
    palette: 'moss',
    craft: 'Тактильность: пластилин прощает несовершенство и отлично смотрится в коротких сериях.',
  },
  pixel: {
    id: 'pixel',
    label: 'Пиксель-арт',
    short: 'пиксель',
    prompt: 'pixel art scene, 16-bit retro game aesthetic, limited palette, crisp pixels, dithering, side-scroller composition',
    negative: 'photorealistic, photograph, 3d render, smooth gradients, blurry, anti-aliased',
    palette: 'ice',
    craft: 'Ностальгия по 90-м: сильный крючок для 25–40, но плохо читается в мелких деталях.',
  },
  storybook: {
    id: 'storybook',
    label: 'Книжная иллюстрация',
    short: 'книга',
    prompt: 'children storybook illustration, watercolor and gouache, soft paper texture, gentle light, hand-painted, classic fairy tale',
    negative: 'photorealistic, photograph, 3d render, harsh contrast, neon, anime',
    palette: 'dusk',
    craft: 'Спокойный темп и «вечерний» тон: хорошо для сказок на ночь и семейной аудитории.',
  },
};

export const STYLE_IDS = Object.keys(IMAGE_STYLES);

export function styleOf(id) {
  return IMAGE_STYLES[id] || IMAGE_STYLES.photo;
}

/** Стиль по жанру серии: у мультжанров он задан, у остальных — фотореализм. */
export function styleForGenre(genre = '') {
  const g = String(genre);
  if (g === 'cartoon') return 'cartoon';
  if (g === 'anime' || g === 'kids-anime') return 'anime';
  if (g === 'clay' || g === 'plasticine') return 'clay';
  return 'photo';
}

/**
 * Итоговый промпт: сцена + стиль + запреты. Именно здесь раньше терялся стиль:
 * теперь он либо берётся из аргумента, либо из библии, либо — фотореализм.
 */
export function stylizePrompt(prompt, { style = 'photo', extra = '' } = {}) {
  const s = styleOf(style);
  return [
    String(prompt || '').trim(),
    s.prompt,
    extra ? String(extra).trim() : '',
    s.negative ? `avoid: ${s.negative}` : '',
    'no text, no watermark, no caption, no logo',
  ].filter(Boolean).join(', ');
}

/** Подсказка для автора: что этот стиль даёт и чем рискует. */
export function styleGuide(style = 'photo') {
  const s = styleOf(style);
  return {
    id: s.id,
    label: s.label,
    palette: s.palette,
    prompt: s.prompt,
    negative: s.negative,
    craft: s.craft,
    // скорость и цена у бесплатных моделей почти не зависят от стиля, но
    // сложные детали (пластилин, пиксель) чаще требуют перегенерации
    retries: s.id === 'clay' || s.id === 'pixel' ? 'high' : 'normal',
  };
}

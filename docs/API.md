# Pulse API

Базовый URL: `http://<host>:<port>/api` · формат: JSON · кодировка: UTF-8.
Авторизация: `Authorization: Bearer <token>` (кроме `/health`, `/covers/*`, `/auth/login`).
Тот же вход принимается cookie `pulse_session` — она ставится при логине (`HttpOnly`, `SameSite=Lax`,
`Secure` на https) и нужна устройствам, где браузер запрещает `localStorage`.

```bash
# вход (лимит: 12 попыток на адрес и 20 на сервер в минуту, ответ 429 с Retry-After)
curl -s -X POST http://localhost:8080/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"password":"pulse"}'
# → { "token": "eyJzdWIi…", "cookie": true, "user": { "name": "Owner", "role": "owner" } }
# + Set-Cookie: pulse_session=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600
```

Выход: `POST /api/auth/logout` — стирает cookie (`Max-Age=0`). Клиент дополнительно чистит токен.

Дальше во всех примерах `TOKEN` — это значение `token`.

**Токен в адресе (`?token=…`)** принимается только для GET-скачиваний, которые открывают
ссыкой в браузере: `/backup`, `/export/{ideas|episodes}`, `/covers/*`. Остальные маршруты
такой токен игнорируют (ответ `401`) — в адресе он остаётся в истории браузера, `Referer`
и логах прокси. Используйте заголовок `Authorization` или cookie.

**Ошибки** всегда JSON: `400 {"error":"bad_request"}` — битое тело запроса,
`404 {"error":"not_found"}` — нет маршрута или объекта,
`500 {"error":"internal"}` — текст исключения и стек в ответ не попадают, только в журнал.
**Секреты** (ключи, токены, пароли) маскируются в журнале: `meta` и сообщения пишутся
через `core/security.js → redactMeta`.

**Сжатие и кеширование.** Ответы сжимаются gzip (кроме видео, картинок и шрифтов — их
сжимать бессмысленно), а GET-ответы отдают `ETag` и `Cache-Control: private, no-cache`:
браузер хранит копию, но переспрашивает, и при отсутствии изменений получает `304` без тела.
Тяжёлые отчёты (`/money`, `/analytics/overview`) кешируются на сервере на 5 секунд с
инвалидацией по факту записи: цифры не устаревают, а панель, открытая на отчёте, не
занимает цикл событий.

**`GET /api/today`** — стартовый экран одним запросом: `{ money, waiting, audit, pipeline, revs }`.
Заменяет три вызова (`/money?days=30`, `/episodes?status=review&light=1`, `/growth/audit`)
и отдаётся в пять раз меньше по весу.

**Коды ошибок**

| Код | Тело | Когда |
|-----|------|-------|
| 400 | `{ "error": "validation", "message": "…" }` | не хватает полей |
| 401 | `{ "error": "unauthorized", "message": "Требуется вход в панель" }` | нет/просрочен токен |
| 404 | `{ "error": "not_found" }` | объект не найден |
| 429 | `{ "error": "too_many_attempts" }` | >12 попыток входа в минуту |
| 500 | `{ "error": "server_error", "message": "…" }` | внутренняя ошибка (пишется в журнал) |

---

## 1. Проекты

Создать проект (минимум два поля — название и ниша; в ответе сразу приходят первые темы):

```bash
curl -s -X POST http://localhost:8080/api/projects \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "name": "Momentum",
    "niche": "психология привычек и продуктивность",
    "description": "Приложение-трекер привычек для 20–35 лет",
    "product_url": "https://momentum.app",
    "format": "before-after",
    "posts_per_day": 2,
    "ab_tests": true
  }'
```

```json
{
  "id": "pr_9f2c…",
  "name": "Momentum",
  "autopilot": true,
  "posts_per_day": 2,
  "ideas": [
    { "id": "id_71ab…", "title": "Почему отдых не восстанавливает", "score": 82, "format": "before-after" }
  ]
}
```

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/projects` | список с числом роликов |
| GET | `/projects/{id}` | один проект |
| PATCH | `/projects/{id}` | изменить ритм, формат, автопилот, A/B |
| DELETE | `/projects/{id}` | в архив (данные сохраняются) |

---

## 2. Темы и сценарии

```bash
# сгенерировать ещё 6 тем
curl -s -X POST http://localhost:8080/api/ideas/generate \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"projectId":"pr_9f2c…","count":6}'

# отправить тему в конвейер
curl -s -X POST http://localhost:8080/api/ideas/id_71ab…/episodes \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{}'

# поправить сценарий вручную
curl -s -X PATCH http://localhost:8080/api/scripts/sc_55de… \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "hook": "Ты не ленивый. Ты просто устал.",
    "scenes": [
      { "n": 1, "text": "Ты не ленивый. Ты просто устал.", "visual": "кадр на камеру", "seconds": 5 },
      { "n": 2, "text": "Отдых не помогает, если мозг не выключил задачи.", "visual": "схема на экране", "seconds": 8 },
      { "n": 3, "text": "Одна привычка вечером меняет утро.", "visual": "b-roll: чай, окно", "seconds": 7 }
    ],
    "hashtags": ["привычки", "психология", "саморазвитие"]
  }'
```

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/ideas?projectId=&status=` | библиотека тем с оценками |
| POST | `/ideas/generate` | сгенерировать темы |
| PATCH | `/ideas/{id}` | править текст/статус |
| DELETE | `/ideas/{id}` | отклонить тему |
| GET | `/scripts?projectId=` | сценарии |
| PATCH | `/scripts/{id}` | правка сцен/CTA/описания |

---

## 3. Запуск конвейера

```bash
curl -s -X POST http://localhost:8080/api/pipeline/run \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"projectId":"pr_9f2c…","count":3,"startInMinutes":5}'
```

```json
{
  "started": 3,
  "episodes": [
    { "id": "ep_2a91…", "title": "Почему отдых не восстанавливает",
      "status": "queued", "stage": "idea", "progress": 4 },
    { "id": "ep_88f0…", "status": "queued", "stage": "idea", "progress": 4 },
    { "id": "ep_1c47…", "status": "queued", "stage": "idea", "progress": 4 }
  ]
}
```

| Метод | Путь | Назначение |
|-------|------|-----------|
| POST | `/pipeline/run` | создать N роликов и поставить задачи |
| GET | `/pipeline/status` | статусы, этапы, очередь, активные ролики, провайдеры |
| POST | `/pipeline/drain` | принудительно обработать пачку задач (демо/отладка) |
| POST | `/pipeline/requeue` | вернуть dead-letter и зависшие lease |

**Статус конвейера:**

```bash
curl -s http://localhost:8080/api/pipeline/status -H "Authorization: Bearer $TOKEN"
```

```json
{
  "byStatus": { "queued": 1, "generating": 2, "review": 1, "scheduled": 3, "published": 104, "failed": 1 },
  "stages": [{ "stage": "voice", "n": 1 }, { "stage": "footage", "n": 1 }],
  "queue": { "pending": 3, "running": 0, "done": 128, "dead": 0, "nextRunAt": "2026-10-21T08:12:00.000Z" },
  "active": [
    { "id": "ep_2a91…", "title": "Почему отдых не восстанавливает",
      "status": "generating", "stage": "voice", "progress": 46, "risk": 22 }
  ],
  "upcoming": [{ "id": "ep_88f0…", "scheduled_at": "2026-10-21T09:30:00.000Z" }]
}
```

---

## 4. Ролики: просмотр, правки, действия

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/episodes?status=active&projectId=&limit=` | список (`active` = queued+generating+review); `light=1` — карточки для лент |
| GET | `/episodes/{id}` | ролик + публикации + события |
| POST | `/episodes` | создать вручную (`projectId`, `accountId`, `topic`, `control`) |
| PATCH | `/episodes/{id}` | title, description, hashtags, scenes, scheduled_at, autopilot |
| POST | `/episodes/{id}/action` | `approve`, `run_step`, `revise`, `set_control`, `publish_now`, `pause`, `resume`, `retry`, `reschedule`, `duplicate` |
| POST | `/episodes/bulk` | массовое одобрение шага: `{"action":"approve","gate":"script","limit":25}` |
| DELETE | `/episodes/{id}` | удалить и снять задачи |

```bash
# подтвердить спорный ролик и поставить на 19:30
curl -s -X POST http://localhost:8080/api/episodes/ep_2a91…/action \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"approve","scheduledAt":"2026-10-21T19:30:00+03:00"}'

# снять с конвейера
curl -s -X POST http://localhost:8080/api/episodes/ep_2a91…/action \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"pause"}'

# пошаговый режим: одобрить текущий шаг и идти дальше
curl -s -X POST http://localhost:8080/api/episodes/ep_2a91…/action \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"approve"}'
# одобрить и снять остановки для этого ролика
# -d '{"action":"approve","auto":true}'
# ручной запуск конкретного шага: script | voice | render | publish
# -d '{"action":"run_step","step":"voice"}'
# переписать сценарий заново, сохранив идею и канал
# -d '{"action":"revise"}'
# режим контроля только для этого ролика (пустая строка — наследовать канал)
# -d '{"action":"set_control","control":"steps"}'
```

Массовое одобрение берёт ролики в статусе `review` с указанным `gate`
(или `ids`), максимум 50 за вызов, и возвращает `{ done, skipped, episodes }`.
Без `ids` порядок — от старых к новым, чтобы ночная партия разбиралась сверху.

```bash
curl -s -X POST http://localhost:8080/api/episodes/bulk \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"approve","gate":"script","limit":25}'
```

`GET /episodes/{id}` отдаёт состояние контроля: `gate` — на каком шаге ждёт
человек (`script`, `voice`, `ready`), `gateLabel` — готовая подпись,
`control` — фактический режим (`auto`, `review`, `steps`, `manual`),
`controlLabel` — его название. Режим ищется от частного к общему:
ролик → канал → проект → `settings.control_mode`.

---

## 5. Аналитика

```bash
curl -s "http://localhost:8080/api/analytics/overview?days=14&projectId=all" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "days": 14,
  "totals": {
    "views": 891234, "likes": 61234, "comments": 4210, "shares": 7030,
    "clicks": 17012, "followers": 3120, "posts": 168,
    "avgViews": 5305, "engagement": 8.2, "ctr": 1.9,
    "viewsChange": 18.4, "clicksChange": 12.1, "followersChange": 9.7
  },
  "series": [{ "day": "2026-10-20", "label": "10.20", "views": 74600, "clicks": 1410, "followers": 260 }],
  "byProject": [{ "id": "pr_9f2c…", "name": "Momentum", "posts": 62, "views": 402311, "clicks": 7810, "followers": 1401 }],
  "byFormat": [{ "format": "meme", "label": "Мем / новость", "posts": 18, "views": 198442, "avg_views": 11024 }],
  "byTheme": [{ "theme": "почему отдых не восстанавливает", "views": 88120, "posts": 4, "clicks": 1502 }],
  "top": [{ "id": "pb_77aa…", "title": "Нейросети, которые делают работу", "platform": "reels",
            "views": 76293, "clicks": 1421, "ctr": 1.9, "cover_seed": "ep_…-A" }],
  "ab": [{ "episode_id": "ep_88f0…", "a_views": 45079, "b_views": 36170, "winner": "A", "lift": 24 }]
}
```

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/analytics/overview?days=&projectId=` | KPI, ряды, разрезы, топ, A/B |
| GET | `/analytics/publications?limit=&projectId=` | таблица публикаций с CTR |
| GET | `/export/{ideas\|episodes\|scripts\|analytics\|publications}` | CSV (UTF-8 BOM, `;`) |
| GET | `/backup` | полный JSON-дамп (17 таблиц, включая клики и конверсии) |
| GET | `/backup/db` | копия базы `.db` через SQLite Backup API — то, что реально восстанавливается |

---

## 6. Аккаунты и квоты

```bash
# добавить аккаунт (стартует в прогреве)
curl -s -X POST http://localhost:8080/api/accounts \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"platform":"reels","handle":"momentum.app","daily_limit":3,"min_gap_min":95}'

# перевести в блокировку — нагрузка уйдёт на другие аккаунты
curl -s -X PATCH http://localhost:8080/api/accounts/ac_31bd… \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"blocked"}'
```

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/accounts` | аккаунты + остаток квоты на сегодня |
| POST | `/accounts` | добавить (`platform`: `reels` / `tiktok` / `youtube`, `project_id` — бренд аккаунта) |
| PATCH | `/accounts/{id}` | лимиты, окно, статус, качество, площадка, `project_id` (`""` — универсальный) |
| DELETE | `/accounts/{id}` | удалить |
| POST | `/accounts/{id}/connect` | подключить реальный API: `{ token, externalId?, expiresAt? }` |
| DELETE | `/accounts/{id}/connect` | отозвать токен (аккаунт остаётся в списке) |
| GET | `/accounts/{id}/limit` | остаток квоты площадки из её же API |

### Подключение реального аккаунта

```bash
# токен приходит один раз, в БД уходит шифротекст AES-256-GCM
curl -s -X POST http://localhost:8080/api/accounts/ac_31bd…/connect \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"token":"EAAG…","externalId":"17841400000000000"}'
# → { "ok": true, "account": { "id":"ac_…", "connected": true, "has_token": true, "token_hint": "…9f2c" } }

# сколько ещё можно постить по мнению площадки
curl -s http://localhost:8080/api/accounts/ac_31bd…/limit -H "Authorization: Bearer $TOKEN"
# → { "platform":"reels", "connected":true, "limit":{"quota_total":50,"usage":7,"remaining":43,"window_sec":86400}, "source":"api" }
```

Правила ответов:

* токен **никогда** не возвращается — только `has_token`, `token_hint` (4 последних знака), `connected`;
* `POST` принимает токен длиной ≥16 символов, иначе `400`; `has_token` становится `true` сразу;
* `GET /limit` в demo-режиме или без токена возвращает `connected:false`, `limit:null` и `note` с причиной,
  а не выдуманные числа;
* `DELETE` оставляет историю публикаций — отвязывается только доступ.

---

## 7. Продукты (монетизация)

```bash
curl -s -X POST http://localhost:8080/api/products \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "name":"Pulse Pro",
    "url":"https://pulse.studio/pro",
    "pitch":"30 роликов в месяц без монтажёра",
    "proof":"18 000 роликов за квартал",
    "template":"review",
    "utm_campaign":"pro-launch"
  }'
```

`GET/PATCH/DELETE /products/{id}` — то же поле объекта.

---

## 8. Настройки, журнал, служебное

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/bootstrap` | всё для первого рендера панели (проекты, аккаунты, продукты, настройки, статусы, журнал) |
| GET | `/settings` · PATCH `/settings` | `autopilot_global`, `manual_review`, `risk_threshold`, `max_daily_per_account`, `timezone` |
| GET | `/logs?limit=&level=&q=` | журнал действий |
| GET | `/health` | **без токена**: `{ ok, mode, uptimeSec, queue }` |
| GET | `/covers/{seed}.svg?title=&sub=&i=` | **без токена**: детерминированная обложка 9:16 |
| POST | `/demo/reseed` | пересоздать демо-данные |

---

## 9. Live-режим: реальная публикация и OAuth

Публикация через API площадок уже реализована в провайдерах (`providers/social/tiktok.js`,
`providers/social/instagram.js`) и включается автоматически, когда у аккаунта есть токен и `PULSE_MODE=live`.
Ниже — контракты, которые остаются на стороне OAuth и вебхуков.

```http
POST /providers/video/jobs          → { externalId, provider }
GET  /providers/video/jobs/{id}     → { status: "queued|rendering|done|failed", url, thumb }
POST /providers/tts                 → { audioUrl, durationSec }

POST /accounts/{id}/oauth/start     → { authUrl }        # Meta / TikTok OAuth
GET  /oauth/callback?code=&state=   → сохраняет токен в Vault, возвращает secret_ref

POST /publications/{id}/publish     → { url, externalId }  # идемпотентно по (episode, platform, variant)
POST /webhooks/meta                 → приём статусов публикации
POST /webhooks/tiktok               → приём статусов публикации

GET  /r/{publicationId}             → 302 на продукт с UTM (считает клик и подмешивает партнёрский параметр)
```

**Идемпотентность.** Все изменяющие вызовы принимают заголовок `Idempotency-Key`.
Для публикации ключ по умолчанию `episode_id:platform:variant` — повторный запрос
возвращает существующую публикацию, а не создаёт дубль.

**Вебхуки** проверяются по подписи (`X-Hub-Signature-256` для Meta, `TikTok-Signature`),
без валидной подписи — `401`. Тело складывается в `logs` с `action = "webhook.received"`
и обрабатывается асинхронно.

**Swagger** в .NET-версии: `/swagger/v1/swagger.json`, доступ только из внутренней сети
(наружу — через BFF).

## 10. v2: медиа, проверки, деньги и postback

### Медиа

```http
GET /media/<episodeId>.mp4          # готовый ролик (Range-запросы, кеш 7 дней)
GET /media/<episodeId>-A.jpg        # обложка A
GET /media/<episodeId>-B.jpg        # обложка B
```

Публичные маршруты, без токена: файл можно скачать и загрузить в площадку вручную.

### Проверка ролика до публикации

```http
POST /api/episodes/{id}/check
Content-Type: application/json
{ "description": "текст описания", "hashtags": ["тег"], "platform": "tiktok" }
```

Ответ:

```json
{
  "compliance": {
    "ok": false, "score": 60, "platform": "tiktok",
    "blocking": [{ "id": "health-cure", "reason": "Медицинские обещания лечения…" }],
    "warnings": [{ "id": "ad-disclosure", "reason": "Есть признаки рекламы, но нет пометки" }],
    "limits": { "captionMax": 2200, "hashtagsRecommended": 6, "publishPer24h": 15 }
  },
  "viral": {
    "score": 60, "grade": "medium",
    "factors": [{ "id": "hook", "label": "Хук первой фразы", "value": 68, "weight": 0.3, "detail": "…" }],
    "advice": ["Перепишите первую фразу: вопрос, число или конфликт…"],
    "confidence": "эвристика по 6 признакам, не прогноз алгоритма"
  },
  "disclosure": "Реклама: Pulse Studio. Видео создано с помощью ИИ."
}
```

Результат сохраняется в эпизод — его видно в списке и на экране «Прозрачность».

```http
PATCH /api/episodes/{id}/caption
{ "description": "новое описание", "hashtags": ["тег1", "тег2"] }
```

Быстрая правка перед публикацией: текст и теги, без пересборки ролика.

### Интеллект: расписание, прогноз, A/B

| Метод | Путь | Что возвращает |
|-------|------|----------------|
| GET | `/insights/schedule?days=&projectId=` | профиль 24 часов по площадкам, лучшие часы, источник (`prior`/`data`), следующий слот с причиной |
| GET | `/insights/forecast?episodeId=` | прогноз охвата, дохода, прибыли и ROI ролика + разложение по множителям |
| GET | `/insights/growth?days=` | здоровье проектов (`scale`/`hold`/`fix`/`pause`), A/B-сводка, качество аккаунтов, рейтинг роликов по прогнозу |
| POST | `/insights/apply-policy` | применить темп автопилота по деньгам (1–6 постов в день), вернуть что изменилось |
| GET | `/abtest/summary?projectId=` | сколько тестов закрыто, средний разрыв, предпочитаемый вариант проекта |
| POST | `/abtest/evaluate` | принудительно закрыть созревшие тесты и вернуть решения |
| POST | `/insights/recalibrate` | пересчитать веса вирусного скора на своих роликах |

```bash
curl -s "http://localhost:8080/api/insights/schedule" -H "Authorization: Bearer $TOKEN"
# → { "timezone": "Europe/Moscow",
#     "platforms": [{ "platform": "reels", "learned": true, "samples": 153,
#                     "best": [{ "hour": 19, "score": 1.02, "samples": 54, "source": "data" }, …] }],
#     "plan": { "at": "2026-10-22T16:07:00.000Z", "hour": 19, "source": "data",
#               "reason": "19:07 — ваш лучший час по 54 публикациям (скор 1.02)" } }

curl -s "http://localhost:8080/api/insights/forecast?episodeId=ep_…" -H "Authorization: Bearer $TOKEN"
# → { "expectedViews": 4628, "revenue": 63.4, "cost": 66, "profit": -2.6, "roi": -4,
#     "factors": { "baseline": 3200, "baselineSource": "project", "viral": {…}, "hour": {…}, "account": {…} } }
```

`POST /abtest/evaluate` отвечает списком решений: `{ episodeId, winner: "A"|"B"|"tie", lift, ctrA, ctrB }`.
Разница считается симметрично (A/B = 5000/2000 → `+60%`), а при разнице меньше 8% тест закрывается как `tie`.

### Деньги

```http
GET /api/money?days=30&projectId=all
```

```json
{
  "currency": "₽",
  "totals": {
    "views": 989158, "clicks": 11835, "conversions": 41,
    "revenue": 76712.46, "revenueAds": 20562.96, "revenueConv": 56149.5,
    "cost": 6864, "profit": 69848.46, "roi": 1017.6,
    "rpmAvg": 20.79, "ctr": 1.2, "cr": 0.35, "epc": 4.74,
    "profitPerVideo": 313.22, "costPerVideo": 30.78
  },
  "byPlatform": [{ "id": "reels", "name": "Instagram Reels", "profit": 40082.48, "roi": 787.01 }],
  "byProject": [{ "id": "prj_…", "name": "Pulse Studio", "profit": 70805.46 }],
  "top": [{ "title": "…", "profit": 211.3, "rpm": 25, "ctr": 1.4 }],
  "series": [{ "day": "2026-10-20", "views": 41230, "ads": 1030.75, "conversions": 3, "convRevenue": 4108.5 }],
  "assumptions": { "rpmReels": 25, "rpmTiktok": 10, "convRate": 1.6, "price": 2490, "margin": 0.55, "costPerVideo": 66 }
}
```

### Короткая ссылка и postback

```http
GET /t/{click_token}
```
Публичный маршрут: пишет клик в `clicks`, увеличивает `publications.clicks`, редиректит 302 на лендинг продукта.
Если токен неизвестен — 404 с человеческим текстом.

```http
POST /api/postback
Content-Type: application/json
{ "click_id": "cl_…", "value": 2490, "status": "paid", "external_id": "order-1234" }
```
или `{ "token": "<click_token>", "value": 2490 }`.
Если в настройках задан `postback_key`, обязателен заголовок `x-pulse-key` (или `?key=`).
Идемпотентно по `external_id`: повторный вызов не создаёт вторую конверсию.

### Прозрачность

```http
GET /api/transparency
```

Возвращает проверки системы (`ok`/`warn`), фактическое потребление лимитов площадок за 24 ч,
эпизоды, заблокированные правилами, эпизоды с низким вирусным скором, ошибки конвейера,
статистику медиа и состояние рендера (`ffmpeg`, `sharp`, шрифты, размер кадра).

---

## 11. Реклама: бренды, кампании, маркировка

Каждая кампания — это данные, а не переписка в мессенджере: бюджет, модель оплаты, сроки, @бренд,
хештеги, erid и бриф. Конвейер читает их сам.

| Метод | Путь | Что делает |
|-------|------|------------|
| GET | `/api/ads/overview` | кампании со статистикой, итоги (начислено / оплачено / дебиторка / CPM / ROI), риски маркировки, ближайшие дедлайны |
| GET | `/api/brands` | список брендов (юрлицо, ИНН, контакт) |
| POST | `/api/brands` | создать бренд |
| GET | `/api/campaigns` | кампании со статистикой (`stats`) |
| POST | `/api/campaigns` | создать кампанию (можно сразу с новым брендом по `brandName`) |
| GET | `/api/campaigns/{id}` | кампания + выходы (`posts`) + привязанные ролики (`episodes`) + текст маркировки |
| PATCH | `/api/campaigns/{id}` | изменить бюджет, ставку, статус, дедлайн, erid и т. д. |
| DELETE | `/api/campaigns/{id}` | удалить кампанию вместе с историей выходов |
| POST | `/api/campaigns/{id}/pay` | записать оплату (`{ "amount": 20000 }`) — дебиторка уменьшается |
| POST | `/api/campaigns/{id}/attach` | привязать кампанию к ролику (`{ "episodeId": "ep_…" }`) |
| GET | `/api/episodes/{id}/campaign` | кампания ролика, готовый текст маркировки и превью описания |
| DELETE | `/api/episodes/{id}/campaign` | отвязать кампанию от ролика |
| POST | `/api/ads/autofill` | разложить кампании по свободным роликам (`{ "limit": 5 }`) |

### Создание кампании

```http
POST /api/campaigns
Authorization: Bearer <token>
Content-Type: application/json

{
  "brandName": "Nordwind", "legalName": "ООО «Нордвинд»", "inn": "7701234567",
  "name": "Зимняя капсула", "model": "fixed",
  "budget": 180000, "rate": 45000, "postsTarget": 4, "dailyCap": 1,
  "endsAt": "2026-12-01", "erid": "2VtzqxP9dKf",
  "mention": "@nordwind", "hashtags": ["#nordwind", "#зима"],
  "brief": "Показать 3 вещи из капсулы, без «купите»"
}
```

`model`:

| Модель | Как считается начисление за выход |
|--------|-----------------------------------|
| `fixed` | `rate / posts_target` — фиксированная сумма, разложенная по выходам договора |
| `cpm` | `просмотры / 1000 × rate` |
| `cpa` | `конверсии × rate` (конверсии по публикации из `conversions`) |
| `barter` | 0 — деньги не начисляются, но выходы, сроки и маркировка учитываются |

### Ответ `/api/ads/overview`

```json
{
  "campaigns": [
    { "id": "cm_…", "name": "FitFlow — приложение тренировок", "modelLabel": "за 1000 показов",
      "brand_name": "FitFlow", "status": "active", "erid": "2VtzqwR4mNp",
      "stats": { "posts": 14, "postsTarget": 24, "revenue": 25765.76, "paid": 10874.3,
                 "receivable": 14891.46, "cpm": 320, "views": 80471, "postsLeft": 10,
                 "budgetLeft": 64234.24, "todayPosts": 0, "dailyCap": 2, "canPost": true } }
  ],
  "totals": { "active": 2, "all": 4, "revenue": 93565.76, "paid": 69554.3, "receivable": 24011.46,
              "spend": 1056, "profit": 92509.76, "roi": 8760, "budget": 420000,
              "budgetLeft": 326434.24, "views": 212657, "cpm": 439.98, "posts": 36 },
  "risks": [],
  "deadlines": [{ "campaignId": "cm_…", "name": "FitFlow — приложение тренировок", "postsLeft": 10, "days": 20 }]
}
```

### Маркировка

Пометка собирается из данных кампании и попадает в описание при публикации (идемпотентно —
повторная обработка не дублирует блок):

```
Реклама. ООО «Нордвинд». ИНН 7701234567. erid: 2VtzqxP9dKf
```

`GET /api/episodes/{id}/campaign` возвращает готовый `disclosure` и `preview` описания:

```json
{ "campaign": { "name": "…", "modelLabel": "фикс за ролик", "stats": { "…": "…" } },
  "disclosure": "Реклама. ИП Соколова А. В. ИНН 770987654321. erid: 2VtzqwR4mNp",
  "preview": "Три вещи из капсулы…\n\n@nordwind\n\n#nordwind #зима\n\n#реклама\n\nРеклама. …" }
```

Если у кампании `marking = "erid"` нет токена, публикация блокируется проверкой комплаенса
(`ad-erid-missing`), а отсутствие пометки «Реклама» в описании — правилом `ad-marking-missing`.

---

## 12. Рост (v6): портфель, хуки, удержание, монетизация

Экран «Рост» опирается на шесть эндпоинтов. Все они читают те же таблицы, что и движок, поэтому
цифры в интерфейсе и в решениях автопилота совпадают.

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/growth/overview?days=30` | всё для экрана одним запросом |
| GET | `/growth/trends?days=30` | радар трендов и собственные форматы |
| GET | `/growth/hooks?topic=…&platform=…` | лаборатория хуков |
| POST | `/growth/retention` | проверка удержания по сценарию |
| GET | `/growth/monetization` | путь к деньгам по всем каналам |
| GET | `/growth/playbook/{accountId}` | план ведения аккаунта |
| GET | `/episodes/{id}/gate` | вердикт перед публикацией |

### `GET /api/growth/overview`

```json
{ "portfolio": { "accounts": [ { "handle": "pulse.studio", "platform": "youtube", "platformLabel": "YouTube Shorts",
      "followers": 9800, "views30": 113000, "retention": 62.3, "retentionTarget": 65,
      "usedToday": 0, "leftToday": 2, "health": 95,
      "nextAction": { "tone": "success", "text": "Продолжать темп и тестировать новый хук", "action": "scale" } } ],
    "platforms": [ { "platform": "youtube", "label": "YouTube Shorts", "accounts": 3, "followers": 14150,
      "retention": 60.7, "retentionTarget": 65, "idealSec": [22, 45], "capacity": 5 } ],
    "totals": { "accounts": 8, "followers": 117250, "views30": 1591761, "avgRetention": 58.6,
      "capacityPerDay": 16, "demandPerDay": 5, "headroom": 11 } },
  "trends": { "trends": [ { "label": "Зацикленный ролик (loop)", "status": "hot", "verdict": "снимай сейчас" } ] },
  "monetization": { "programs": [ { "id": "youtube-ypp-1", "progress": 69, "etaText": "204 дн." } ] },
  "ads": { "totals": { "revenue": 83286 }, "campaigns": [] },
  "platforms": { "…": "плейбуки площадок: окно хука, длительность, темп" } }
```

`days` принимает 7/14/30; влияет на окно охвата в портфеле и на радар трендов.

### `GET /api/growth/hooks`

```bash
curl -s "http://localhost:8080/api/growth/hooks?topic=привычки&platform=youtube" -H "Authorization: Bearer $TOKEN"
```

```json
{ "topic": "привычки", "platform": "youtube", "platformLabel": "YouTube Shorts",
  "best": { "id": "pain-question", "text": "Почему «привычки» не даёт результата?",
            "score": 70, "hookScore": 76, "viralScore": 54, "fitsWindow": true, "readableSec": 2.8 },
  "hooks": [ "…7 вариантов с оценками…" ],
  "guidance": [ "Решение о свайпе: 2.1 с — хук должен звучать сразу, без «привет, друзья».",
                "Длительность: 22–45 с, досмотр целимся в 65%." ] }
```

`topic` необязателен: без него берётся тема проекта или эпизода (`projectId` / `episodeId`).

### `POST /api/growth/retention`

```json
{ "platform": "youtube", "title": "Почему Shorts не залетают",
  "scenes": [ { "text": "Первые 2 секунды решают всё", "seconds": 4 } ],
  "hashtags": ["#shorts", "#youtube", "#контент"] }
```

```json
{ "verdict": "tune", "predictedCompletion": 71, "targetCompletion": 65, "durationSec": 9,
  "hook": { "text": "Первые 2 секунды решают всё", "seconds": 2, "score": 76, "windowSec": 2.1 },
  "checks": [ { "id": "duration", "ok": false, "severity": "warn",
                "text": "Длительность 9 с (оптимум 22–45 с)", "fix": "Добавьте смысла до 22 с" } ] }
```

`verdict`: `ready` (0–1 замечание), `tune` (2–3), `rewrite` (4+), `fix` (есть блокирующее).
Без `hashtags` теги считаются из описания.

### `GET /api/growth/monetization`

Пять программ с прогрессом по каждому условию и ETA по фактической скорости:

```json
{ "totals": { "followers": 117250, "views30": 1591761, "youtubeAccounts": 3, "tiktokFollowers": 53800 },
  "programs": [
    { "id": "youtube-ypp-1", "name": "YouTube Partner Program — ранний доступ", "progress": 69,
      "etaText": "204 дн.", "requirements": [ { "label": "просмотры Shorts за 90 дней", "have": 224000, "need": 3000000 } ] },
    { "id": "youtube-ypp-2", "progress": 51, "etaText": "больше года",
      "note": "Shorts-просмотры не конвертируются в 4000 часов: у Shorts свой порог." },
    { "id": "tiktok-rewards", "progress": 100, "regionLimited": true,
      "regionNote": "Только US, UK, DE, FR, JP, KR, MX, BR" },
    { "id": "brand-deals", "progress": 84 }, { "id": "own-product", "progress": 100 } ] }
```

`regionLimited` — не украшение: TikTok Creator Rewards реально недоступна РФ-аккаунтам, и UI
проговаривает это прямо, вместо обещания «100% готово».

### `GET /api/episodes/{id}/gate`

```json
{ "verdict": "go", "score": 89, "platform": "reels", "platformLabel": "Instagram Reels",
  "blockers": [], "warnings": [],
  "retention": { "predictedCompletion": 60, "targetCompletion": 60 },
  "viral": { "score": 67 }, "forecast": { "expectedViews": 1642 },
  "quota": { "left": 7, "cap": 50 } }
```

`verdict`: `go` — можно публиковать, `fix` — есть замечания (публикация возможна, но хуже),
`block` — блокирующее правило (комплаенс, маркировка, нет файла). `score` 0..100 — та же величина,
которую видит автопилот при решении.

### `GET /api/growth/playbook/{accountId}`

```json
{ "account": { "handle": "fitflow.daily", "platform": "reels", "status": "warmup", "followers": 6122 },
  "phase": "warmup", "phaseLabel": "Прогрев",
  "cadence": { "daily": 2, "weekly": 14 },
  "ramp": [ { "week": 1, "perDay": 1 } ],
  "rules": [ "…" ], "issues": [ "…" ],
  "benchmarks": { "hookWindowSec": 1.3, "idealSec": [20, 45], "completionTarget": 0.6 } }
```


---

## 13. План, аудит и база знаний (v6.1)

| Метод | Путь | Назначение |
|-------|------|-----------|
| GET | `/growth/plan?days=7&projectId=` | календарь: что, когда и на какой аккаунт выйдет |
| GET | `/growth/audit` | что мешает охвату и деньгам, с действиями |
| GET | `/growth/knowledge` | лимиты, алгоритмы, монетизация и границы |

### `GET /api/growth/plan`

```json
{ "days": 7,
  "plan": [ { "date": "2026-10-22", "weekday": "чт", "slots": [
      { "platform": "tiktok", "platformLabel": "TikTok", "project": "Pulse Studio",
        "account": { "id": "ac_…", "handle": "pulse.studio" }, "time": "12:07",
        "topic": "Нейросети, которые реально делают работу за тебя",
        "format": "before-after",
        "hook": "Почему «Нейросети, которые реально делают» не даёт результата?",
        "hookScore": 70, "fitsWindow": true, "expectedViews": 2900, "expectedRevenue": 29.5,
        "targetSec": "45–90", "why": "1.3 с на хук · досмотр 55% · тема из библиотеки" } ] } ],
  "totals": { "posts": 68, "perWeek": 68, "expectedViews": 184775, "expectedRevenue": 4147.94,
              "byPlatform": { "reels": 42, "tiktok": 14, "youtube": 12 } },
  "rules": [ "Один ролик — один аккаунт внутри площадки…" ] }
```

Слоты создаются только для активных аккаунтов бренда и в пределах `daily_limit`; у Shorts — не больше
одного выхода в день и 4 дней в неделю.

### `GET /api/growth/audit`

```json
{ "score": 56, "counts": { "block": 0, "warn": 3, "info": 2 },
  "issues": [ { "id": "tiktok-private", "severity": "warn",
                "title": "TikTok публикует SELF_ONLY",
                "impact": "Ролики в TikTok видны только вам — просмотров и подписчиков не будет",
                "fix": "Подать клиент TikTok Content Posting на аудит…",
                "action": { "label": "Открыть настройки", "to": "#/settings" } } ] }
```

`severity`: `block` — публикация или охват невозможны, `warn` — теряются охват/деньги, `info` — улучшение.

### `GET /api/growth/knowledge`

```json
{ "platforms": [ { "platform": "youtube", "label": "YouTube Shorts",
    "api": { "per24h": 100, "initPerMin": 6, "note": "…", "official": "https://…" },
    "fields": { "captionMax": 5000, "titleMax": 100, "tagRange": [3, 5], "hashtagsMax": 15, "videoMaxSec": 180 },
    "algorithm": { "hookWindowSec": 2.1, "idealSec": [22, 45], "completionTarget": 65 },
    "demotions": [ "…" ], "notes": [ "…" ] } ],
  "monetization": [ { "id": "tiktok-rewards", "region": "только US, UK, DE, FR, JP, KR, MX, BR — в РФ недоступна" } ],
  "general": { "quotas": [ "…" ], "marking": { "ru": "…", "ai": "…" }, "truth": [ "…" ] } }
```

Все числа берутся из `engine/limits.js` и `engine/compliance.js` — база знаний не может противоречить
проверкам публикации.

С v14 добавлены два блока, без которых база знаний отвечала «что можно», но не «когда и сколько это
даёт»:

- `platforms[].windows` — `{ best: ["19:00", "21:00", "12:00"], timezone, learned, basis }`.
  Часы считает модель `engine/schedule.js`: приор площадки плюс фактические публикации аккаунтов;
  когда наблюдений становится больше восьми, `learned = true` и окно смещается по своим данным.
- `general.economics` — `{ label, range, note }` на площадку и канал: сколько реально приносит тысяча
  просмотров (Shorts, длинный формат, TikTok Rewards, Reels, свой продукт по UTM). Диапазоны, а не
  обещания: в РФ выплаты TikTok/Reels недоступны, поэтому старт — продукт и CPA.
- `general.firstWeek` — чек-лист первого запуска (пароль и ИИ → аккаунты → продукт → уборка и
  уведомления → разбор хуков), который виден прямо на экране «База знаний».

## 14. Студия: креатив под ключ (v7)

### `GET /api/studio/options`

Что можно собрать: проекты, активные продукты, площадки с лимитами и текущая доля продающих
роликов (`promoShare`).

### `POST /api/studio`

Собирает пакет под площадку. Тело: `{ projectId, ideaId?, platform, durationSec, promo, productId?, count? }`,
где `promo` — `auto` (решает правило 80/20) | `direct` | `soft` | `none`.

Ответ: `{ project, platform, durationSec, promo, best, candidates, guidance }`.
Каждый кандидат содержит `scenes` (текст титра + роль + секунды), `captions` для всех трёх площадок,
`title`, `coverText`, `pinnedComment`, `hashtags`, `scores { total, hook, viral, retention, retentionTarget, compliance }`,
`warnings[]` и `alternativeHooks[]`.

### `POST /api/studio/queue`

Ставит готовый пакет в очередь. Тело: `{ projectId, platform, durationSec, promo, productId?, package? }`.
Если `package` не передан, пакет собирается заново. Возвращает созданный эпизод со статусом `queued`;
сцены, описание под площадку, `promo` и паспорт креатива уже записаны.

### `POST /api/episodes/{id}/package/regenerate`

Пересобирает креатив существующего ролика (`{ platform?, promo? }`) и возвращает
`{ episode, candidates, guidance }`. Старые сцены и описание заменяются, продукт и промо-режим
остаются, если не переданы явно.

### `POST /api/pipeline/drain`

Прогоняет очередь. По умолчанию отвечает сразу: `{ started: true, limit, queue }` — рендер
продолжается в фоне. Для сценариев и CI: `{ "wait": true }` → `{ processed, queue, waited: true }`.

## 15. Сериалы (v8): библия, сезон, серии, сборка и деньги

Все маршруты требуют токен (`Authorization: Bearer …`). Сериал — отдельная сущность,
не связанная с `episodes` короткого формата.

### `GET /api/series`

Сводка: `{ series[], genres[], render, totals, pipeline }`. `totals` содержит число серий,
опубликованных, суммарные минуты, просмотры, доход, часы просмотра и остаток до 4000 часов YPP.
`pipeline` — шесть шагов производства с пояснениями для интерфейса.

### `GET /api/series/genres`

Жанры с RPM-диапазонами (`₽/1000`): `zombie 120–260`, `mystery 140–300`, `noir 160–340`,
`scifi 150–320`, `folk 110–240`.

### `POST /api/series`

Тело: `{ title, genre?, premise?, tone?, projectId?, episodes_planned?, episode_sec? }`.
Создаёт сериал, сразу строит **библию** и **план сезона** (3–8 серий с аркой).
Возвращает сериал с `bible`, `season_plan` и счётчиками.

### `GET /api/series/{id}`

Сериал целиком: библия, план сезона, `episode_list` и `economics` (доход, расход,
окупаемость серии, часы до YPP, прогноз по охватам).

### `PATCH /api/series/{id}`

Правит `title, genre, premise, tone, status, playlist_id, show_id, project_id, notes,
episodes_planned, episode_sec, bible`.

### `POST /api/series/{id}/bible`

Тело: `{ variant? }`. Пересобирает библию (другой мир и герои при том же названии).

### `POST /api/series/{id}/plan`

Тело: `{ startAt?, perWeek? }`. Пересобирает арку сезона: названия, логлайны, крючки,
даты выхода. Возвращает `{ ok, plan, series }`.

### `GET /api/series/{id}/episodes`

Список серий: `scenes`, `chapters`, `scores`, `authenticity`, `forecast`, `frames`,
`cover_paths`, `cuts`, `video_path`, `stage`.

### `POST /api/series/{id}/episodes`

Тело: `{ episodeNo?, targetSec?, variant? }`. Генерирует сценарий серии и сохраняет его.
По умолчанию берёт следующий номер и длительность сериала.

Ответ серии: `durationSec`, `minutes`, `words`, `wpm`, `midRolls`, `rollsAt`, `scenes[]`
(`n, beat, beatLabel, at, text, seconds, visual, shot, frame{prompt}, sfx, roll`),
`chapters[]`, `description` (с таймкодами глав), `tags`, `thumbText`, `titleVariants[]`,
`scores{total,hook,retention,authenticity,monetization}`, `authenticity{score,checks,verdict,similarity}`,
`forecast`, `disclosure`, `frames[]`.

### `POST /api/series/{id}/preview`

То же, что генерация серии, но **без сохранения** — для «покажи, что получится».

### `GET /api/series/episodes/{id}` · `PATCH /api/series/episodes/{id}`

Чтение и правка серии (`title, description, thumb_text, publish_at, stage, tags,
title_variants, script, scenes`).

### `POST /api/series/episodes/{id}/recompose`

Тело: `{ variant? }`. Переписывает сценарий (по умолчанию следующая вариация) и заново
прогоняет аудит оригинальности с учётом соседних серий.

### `POST /api/series/episodes/{id}/voice`

Тело: `{ voiceId? }`. Режет серию на секции ≤3200 знаков, синтезирует каждую, пишет mp3
в `data/media`, считает себестоимость. В demo-режиме файлов нет, но тайминг и стоимость
считаются: `{ ok, sections, chars, audioSec, costCents, files, demo }`.

### `POST /api/series/episodes/{id}/render`

Собирает видео 16:9: фото-ряд (свой кадр на сцену), субтитры, озвучка. По умолчанию
запускает в фоне и отвечает `202 { accepted: true }`. С `?wait=1` ждёт результат:
`{ ok, videoPath, posterPath, coverPaths{A,B,C}, bytes, durationSec, width:1920, height:1080,
scenes, captions, audio, renderMs }`.

### `POST /api/series/episodes/{id}/cuts`

Тело: `{ count? }`. Планирует вертикальные нарезки 15–60 с из самых сильных сцен:
`{ ok, cuts[{ index, startAt, seconds, title, scenery, episodeNo }] }`.

### `POST /api/series/episodes/{id}/cuts/queue`

Тело: `{ platform?, count? }`. Отправляет нарезки в **общий конвейер коротких роликов**:
создаёт эпизоды в `episodes` со сценами (крючок → тело → «полная серия в профиле»),
описанием с CTA на сериал, `promo: 'soft'` и меткой источника. Дальше их публикует обычная
очередь: креатив, комплаенс и лимиты площадок берутся из существующего конвейера.
Возвращает `{ ok, queued, episodes[{ episodeId, title, scenes }] }`.

### `POST /api/series/episodes/{id}/cuts/render`

Собирает нарезки 1080×1920 с текстом-крючком. Возвращает `cuts` с `videoPath`.

### `POST /api/series/episodes/{id}/publish`

Тело: `{ privacy? }`. Загружает серию как **обычное видео** (не Shorts), создаёт плейлист
сезона при первой публикации, добавляет серию в него и подставляет ссылку на плейлист в
описание — так сессия продолжается следующей серией, а не заканчивается на одной. Возвращает
`{ ok, url, videoId, privacy, playlistId, inPlaylist, checklist[] }`.

### `POST /api/series/episodes/{id}/schedule`

Тело: `{ publishAt? }`. Переводит **собранную** серию в `stage = 'scheduled'` (без `video_path`
возвращает `schedule_failed`). Дальше `sweepDueSeriesEpisodes()` ставит задачу `series.publish`
в очередь, и серия выходит сама — если в настройках включено «Серии выходят по расписанию сами»
(`series_autopublish = 1`, по умолчанию включено). Ошибка публикации возвращает серию в
`review` с текстом причины, поэтому цикл не повторяется бесконечно.

### `POST /api/series/metrics/refresh`

Пересчитывает метрики опубликованных серий: в live — из YouTube Data API, в demo — по
модели роста. Обновляет `views`, `rpm`, `revenue_cents`. Вызывается и планировщиком
(раз в ~20 с вместе с остальной аналитикой).

### `GET /api/series/{id}/economics?targetRub=50000`

Экономика: `totalViews, totalRevenueRub, watchHours, ypp{hoursLeft}, target{viewsNeeded,
episodesNeeded}, costRub, profitRub, margin, perEpisodeCost, breakevenViews, rpm, forecast,
plan, advice[]`.

## 16. Студия, OAuth и нейро-кадры (v9)

### `GET /api/oauth/status`

Что настроено из OAuth и какой redirect URI вставлять в кабинет площадки:

```json
{ "configured": false, "publicUrl": "",
  "platforms": [{ "id": "youtube", "label": "YouTube", "configured": false,
    "redirectUri": "https://pulse.example.com/api/oauth/youtube/callback",
    "scopes": ["youtube.upload", "youtube.readonly"],
    "missing": ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
    "docs": "https://console.cloud.google.com/apis/credentials" }] }
```

Без `PULSE_PUBLIC_URL` в `redirectUri` подставляется origin запроса. `missing` — точные имена
переменных, которых не хватает (их видно в интерфейсе, не нужно гадать).

### `GET /api/oauth/{platform}/start[?accountId=…]`

`platform ∈ youtube | tiktok | reels`. Возвращает `{ url, state, platform, redirectUri }` —
фронтенд делает `location.href = url`. Без ключей приложения — `400 oauth_not_configured`
с текстом, какие переменные добавить. `accountId` — привязать вход к уже созданной карточке
аккаунта, иначе аккаунт заведётся сам по профилю канала.

### `GET /api/oauth/{platform}/callback?code=…&state=…`

Публичный (до auth-middleware). Обменивает код, тянет профиль канала, шифрует токены и
редиректит на `/#/accounts?connected=1` либо `/#/accounts?error=<причина>`.

### `GET /api/studio/overview`

Чек-лист запуска и состояние интеграций:

```json
{ "mode": "live", "progress": 64, "nextStep": { "id": "product", "title": "Добавить свой продукт" },
  "steps": [{ "id": "account", "done": true, "weight": 3, "title": "…", "text": "…",
              "action": { "label": "Аккаунты", "to": "#/accounts" } }],
  "stats": { "accounts": 3, "connected": 2, "withTopic": 2, "products": 1, "series": 1,
             "seriesEpisodes": 4, "shortsPublished": 37 },
  "integrations": { "frames": { "enabled": true, "active": "pollinations", "mode": "auto", "minGapSec": 15, "cached": 42 },
                    "oauth": { "platforms": ["…"] }, "providers": { "…": ["…"] },
                    "render": { "available": true }, "settings": { "series_frames": "auto" } },
  "secrets": { "passwordIsDefault": false, "publicUrl": "https://pulse.example.com" } }
```

### `GET /api/health`

Блоки `frames` (`enabled, active, mode, minGapSec, cached`) — пойдёт нейро-ряд или процедурные
плашки ещё до запуска серии — и `ai` (`enabled, active, configured`): видно, что модели реально
подключены, даже если панель не открыта (удобно для внешнего мониторинга).

С версии v14 есть `hosting` (`hosted, publicUrl, publicSource`): одним запросом видно, распознана ли
платформа (`railway` / `render` / `fly` / `koyeb` / `self`) и откуда взят публичный адрес —
`RAILWAY_PUBLIC_DOMAIN`, `RENDER_EXTERNAL_URL`, `FLY_APP_NAME`, `PULSE_PUBLIC_URL` или `null`.
`PULSE_PUBLIC_URL` больше не обязателен: на облаках адрес подставляется сам.

### `GET /api/deploy/ready` — готовность хостинга

Один запрос отвечает на вопрос «будет ли это работать на сервере», а не «запустилось ли»:

```json
{ "ok": false, "platform": "railway", "hosted": true,
  "counts": { "ok": 3, "warn": 6, "error": 1 },
  "blockers": [{ "id": "disk", "title": "Нет постоянного тома" }],
  "publicUrl": "https://pulse.up.railway.app", "publicSource": "RAILWAY_PUBLIC_DOMAIN",
  "dataDir": "/app/data", "storage": { "files": 42, "bytes": 812345678, "freeBytes": 3489 },
  "checks": [{ "id": "disk", "level": "error", "title": "…", "detail": "…", "fix": "…" }] }
```

Проверки: `disk` (постоянный том; на Railway без `RAILWAY_VOLUME_MOUNT_PATH` — блокер), `auth`
(дефолтный пароль), `public_url`, `mode` (demo/live), `render` (ffmpeg и пресет), `storage`
(свободно < 500 МБ — блокер, > 20 устаревших файлов — предупреждение), `ai`, `telegram`,
`autopilot`, `replicas` (SQLite не любит больше одной), `secret`. У каждой проблемы есть `fix` —
готовая команда или экран. Тот же отчёт печатается в лог при старте и показывается в
**Настройки → Хостинг**. 

### `GET /api/storage` и `POST /api/storage/prune` — диск под медиа

```json
GET  /api/storage
{ "dir": "/app/data/media", "files": 128, "bytes": 4021,
  "videos": 96, "videoBytes": 3120, "images": 24, "imageBytes": 640,
  "frames": 8, "frameBytes": 260, "tmpFiles": 0, "tmpBytes": 0,
  "cache": { "files": 12, "bytes": 40, "days": 7 },
  "backups": { "count": 7, "bytes": 180, "lastAt": "2026-01-01T04:00:00.000Z", "lastBytes": 25 },
  "staleFiles": 40, "staleBytes": 2100, "retentionDays": 14, "frameRetentionDays": 30,
  "freeBytes": 3489 }

POST /api/storage/prune   { "days": 14, "dryRun": true }
{ "ok": true, "dryRun": true, "keepDays": 14, "removed": 40, "freedBytes": 2100 }

POST /api/storage/backup
{ "ok": true, "file": "/app/data/backups/pulse-2026-01-01-04-00.db", "size": 26214400, "kept": 7, "keep": 7 }
```

Удаляются только файлы медиа старше `days` (по умолчанию `PULSE_MEDIA_RETENTION_DAYS`, 14 дней).
Строки `episodes` и статистика остаются, ставится отметка `media_pruned_at` — поэтому история
публикаций не ломается. Отдельные сроки у кадров нейро-ряда (`PULSE_FRAME_RETENTION_DAYS`, 30 дней)
и кэша ответов ИИ (`PULSE_CACHE_RETENTION_DAYS`, 7 дней); рабочие каталоги рендера (`media/tmp`)
живут 6 часов. Автоматически то же делает обслуживание — первый проход через полторы минуты
после старта, дальше раз в 6 часов, плюс ежедневная копия базы (7 последних) и недельный
`PRAGMA quick_check`). `includeAll` разрешает чистить и файлы, не привязанные к эпизоду.

### Аккаунты: тема и персона

`PATCH /api/accounts/{id}` принимает `topic, language, visual_style, persona` (объект: тон,
обращение, чего не говорить). `GET /api/accounts` отдаёт `auth_state` (`ok | expired | none`),
`refreshable`, `expires_at` и распарсенный `persona`.

### Продукты: где показывать

`POST /api/products` и `PATCH /api/products/{id}` принимают `placement` (`video | caption | both`,
по умолчанию `both`) и `always` (0/1). `placement = video` убирает ссылку из описания и
pin-комментария, `caption` — не пускает продукт в сцены, `always = 1` даёт прямой CTA в каждом
ролике (маркировка рекламы сохраняется).

### Сериалы: автопилот и фото-ряд

`PATCH /api/series/{id}` дополнительно принимает `auto_compose`, `auto_render`, `lookahead` (1–6)
и `frame_mode` (`auto | neural | procedural`). `GET /api/series` отдаёт `frames` и `autopilot`
(`enabled, render[], lookahead, due{composed, queued, planned}`) — `due` считается в режиме
`dryRun` и не меняет данные.

---

## 15. ИИ: статус, живой тест и пересборка текста

### `GET /api/ai/status`

Показывает реальную цепочку, а не «включено/выключено»:

```json
{ "enabled": true, "mode": "live", "active": "nvidia", "cached": 12,
  "providers": [
    { "id": "nvidia", "label": "NVIDIA NIM", "model": "meta/llama-3.3-70b-instruct",
      "keyEnv": "NVIDIA_API_KEY", "configured": true, "free": true,
      "rpm": 40, "rpd": null, "callsToday": 7, "active": true,
      "note": "100+ открытых моделей, 40 запросов/мин, карта не нужна",
      "docs": "build.nvidia.com → Get API Key (nvapi-…)" }
  ] }
```

### Паспорт в выдаче эпизодов

Каждый эпизод в `GET /api/episodes` и `GET /api/episodes/{id}` несёт два поля:

```json
{ "ai": { "steps": [ { "id": "voice", "label": "Озвучка", "provider": "edge",
                       "providerLabel": "Edge TTS", "model": "ru-RU-DmitryNeural",
                       "note": "31 с", "ms": null, "demo": false, "at": "…" } ],
          "aiSteps": 3, "models": ["ru-RU-DmitryNeural"], "summary": "Edge TTS · ffmpeg" },
  "author": { "label": "шаблон Content Brain", "short": "шаблон", "model": null, "ai": false } }
```

`author.ai: false` означает, что сценарий собран шаблонами, а не моделью — это видно и в списке
очереди (короткая метка), и в карточке ролика (вкладка «Как сделано»).

`configured` — есть ли ключ (для локальной Ollama — включена ли она), `free` — есть ли бесплатный
уровень, `callsToday` — расход суточной квоты из `data/ai-cache/usage.json`.

### `GET /api/ai/chain`

Вся цепочка «как это делается» одним ответом — для блока «Как это работает» и вкладки
«Как сделано» в карточке ролика. Восемь шагов, у каждого: `by` (кто делает), `tool` (чем
сейчас), `live` (подключено ли по-настоящему), `fallback` (что будет без ключа), `human`.

```json
{ "steps": [
    { "id": "script", "label": "Сценарий и описание", "by": "языковая модель",
      "tool": "Content Brain — детерминированные шаблоны", "live": false,
      "fallback": "без ключа текст шаблонный — проще и суше", "human": false }
  ], "automated": 7, "human": 1 }
```

### `POST /api/ai/test`

Живой запрос к первому доступному провайдеру. Успех — `200`:

```json
{ "ok": true, "provider": "nvidia", "model": "meta/llama-3.3-70b-instruct", "ms": 812, "text": "{\"ok\":true}" }
```

Ошибка — `400` с `{ "ok": false, "reason": "…" }`. Кнопка в UI — «Настройки → ИИ-движок».
Результат не кэшируется: проверяется именно канал связи и ключ.

### `POST /api/series/episodes/{id}/ai`

Пересобрать текст серии моделью: нарратив режется по уже существующим сценам (пропорционально
секундам), чистит остатки шаблона, пересчитывает WPM и заново прогоняет аудит оригинальности.
Сцены, тайминг фото-ряда и обложки не меняются — операция безопасная.

```json
{ "ok": true, "words": 1056, "wpm": 133, "audit": { "score": 88, "similarity": 12 },
  "episode": { "id": "se_…", "title": "Мёртвая станция · Серия 1" } }
```

`409 ai_unavailable` — нет ключа или `PULSE_AI=off`; `400 ai_compose_failed` — модель ответила,
но текста меньше 60 % от нужного объёма (серия не портится, остаётся прежняя версия).

### `POST /api/series/{id}/bible`

Пересобрать библию сериала (мир, герои, визуальный стиль). С `{ "ai": false }` — только шаблонный
движок, без запросов к модели. Ответ содержит `bible.ai` (`provider`, `model`), если сработал ИИ.

### `POST /api/ideas/generate`

Теперь отдаёт источник:

```json
{ "created": 4, "source": "ai",
  "ideas": [{ "title": "…", "hook": "…", "format": "talking_head", "tags": ["…"], "score": 82, "source": "ai" }] }
```

`source = "template"` — модель недоступна, сработал встроенный Content Brain. Оценка вирусности
считается в обоих случаях, поэтому сортировка в интерфейсе не ломается.

---

## 16. Запуск «на деньги» без вложений

Две операции, которые отделяют «панель показывает данные» от «контент выходит и приносит деньги».
Обе бесплатны: автопилот — это настройки, публичный адрес даёт бесплатный Cloudflare-туннель.

### `POST /api/launch/start`

Включает всё, что можно включить без денег и без ручной работы. Идемпотентно: повторный вызов
перечисляет только реально изменённое.

```json
{ "ok": true,
  "changes": ["Автопилот платформы: ролики выходят каждый день", "Публикация без ручного подтверждения"],
  "projects": 1, "series": 1,
  "blockers": [{ "id": "account", "text": "Ни один аккаунт не подключён — публиковать некуда", "action": "#/accounts" }] }
```

Тело: `{ "render": true }` — дополнительно включить сборку серий без человека (нагружает CPU),
`{ "review": true }` — оставить ручную проверку каждого ролика.

Что ставится: `autopilot_global=1`, `series_autopublish=1`, `ads_enabled=1`, `manual_review=0`,
`ai_label=1`, `ad_label=1`, `projects.autopilot=1` у активных проектов, `series.auto_compose=1`
и `lookahead ≥ 3`. Блокеры считаются по факту: подключённые аккаунты, активные продукты,
каналы без темы, отсутствие сериала.

### `POST /api/launch/stop`

Обратная операция без потери контента: `autopilot_global=0`, `series_autopublish=0`.
Уже поставленные в расписание ролики доходят по прежним правилам.

### `POST /api/launch/check-url`

Проверяет **сетевой ответ** по `PULSE_PUBLIC_URL` (или `{ "url": "…" }`), а не наличие переменной:

```json
{ "ok": true, "url": "https://pulse.example.com", "health": { "status": 200, "ok": true },
  "media": { "file": "ep_…-A.jpg", "status": 200, "ok": true, "type": "image/jpeg" },
  "ms": 412, "hint": "Адрес открывается снаружи — Reels и TikTok смогут забрать видео по ссылке." }
```

`400` — когда адрес не задан, не отвечает или медиа отдаётся с ошибкой; в ответе есть `reason` и
`hint`. Именно на этот адрес Instagram тянет видео, поэтому проверяются и панель, и `/media`.

---

## 17. Уведомления и честная себестоимость

### `GET /api/notify/status`

```json
{ "configured": true, "hasToken": true, "hasChat": true, "note": "Уведомления включены",
  "lastDigestAt": "2026-10-29T07:00:00.000Z" }
```

Без `PULSE_TELEGRAM_BOT_TOKEN` / `PULSE_TELEGRAM_CHAT_ID` возвращает `configured: false` и подсказку,
что именно добавить в `.env`. Токен и chat id наружу не отдаются никогда.

### `POST /api/notify/test`

Отправляет одно сообщение «проверка связи». `200 { ok: true }` либо `400` с `reason`
(неверный токен, бот не начал диалог, сеть).

### `POST /api/notify/digest`

Суточная сводка. `{ "force": true }` — отправить немедленно, иначе действует защита от дублей
(не чаще раза в 20 часов) и ответ будет `409` со `skipped: true`. В теле ответа — готовый `text`
сводки, так что её можно показать и в интерфейсе.

Что внутри сводки: ролики и серии за сутки, просмотры и клики, деньги (кампании + продажи),
сколько в расписании и на проверке, упавшие задачи с последней ошибкой, блокеры
(нет подключённого аккаунта, нет продукта, автопилот выключен).

### Себестоимость в деньгах

`GET /api/money` отдаёт два разных числа, и путать их нельзя:

- `assumptions.costPerVideo` — **плановая** себестоимость следующего ролика по текущему стеку
  (её и показывает интерфейс), рядом лежит `assumptions.costNote` — человеческое пояснение,
  что сейчас бесплатно;
- `totals.costPerVideo` — **фактически** списанная себестоимость на уже опубликованный ролик
  (`totals.cost / число публикаций`), рядом `totals.profitPerVideo`.

Ставки берутся из настроек (`cost_video`, `cost_tts`, `cost_llm`, `cost_render`), но **обнуляются
для бесплатных провайдеров**: Edge TTS (`TTS_PROVIDER=edge`), Flux через Pollinations, LLM по
бесплатному ключу (NVIDIA / GitHub Models / Gemini / Groq / …). Флаг `powered_by_me = 1`
(`PATCH /api/settings`) отключает это поведение — если вы платите за инфраструктуру,
считаем по прайсу.

---

## 18. Проверка ссылки продукта

### `POST /api/products/{id}/check`

Тело: `{ "url": "https://…", "timeoutMs": 8000 }` — оба поля необязательны, по умолчанию берётся
ссылка продукта и таймаут 8 секунд. Сервер делает обычный `GET` с редиректами, то есть повторяет
путь зрителя, и возвращает вердикт:

```json
{ "ok": false, "level": "error", "status": 404, "finalUrl": "https://shop.ru/p",
  "redirected": false, "hostChanged": false, "https": true, "ms": 412,
  "error": "not_found", "note": "Страница не найдена (404): трафик из роликов уходит в пустоту",
  "productId": "pd_x", "link": "https://shop.ru/p?utm_source=reels&utm_medium=short&utm_campaign=pro",
  "checkedAt": "2026-10-29T07:41:00.000Z" }
```

`level`: `ok` (открывается по https), `warn` (открывается, но есть замечание: http, редирект на
другой домен, 3xx без перехода, 401/403/429), `error` (404/410, 5xx, таймаут, мусор в адресе).
`error` уточняет причину: `invalid_url | bad_protocol | bad_host | not_found | forbidden |
rate_limited | server_error | client_error | timeout | unreachable`.

Смысл: битая ссылка — это ролики без денег, и увидеть её нужно до публикации, а не через месяц
по нулям в статистике. Все проблемные проверки пишутся в журнал (`product.link_checked`).

Вердикт сохраняется в самом продукте, поэтому `GET /api/products` отдаёт
`link_level`, `link_status`, `link_checked_at`, `link_note` — карточка показывает последнюю
проверку с датой («проверено 3 дня назад»), не дёргая сайт каждый раз. Свежая проверка
важнее сохранённой; чтобы перепроверить — снова `POST /api/products/{id}/check`.


---

## 19. Лёгкий опрос панели

### `GET /api/live?rev=…&ep=…&pl=…&lg=…&pj=…&st=…`

Один дешёвый запрос вместо пяти. Панель присылает отпечатки, которые уже показаны
на экране, и получает только то, что реально изменилось.

```bash
# первый (полный) ответ — когда отпечатков ещё нет
curl -s "http://localhost:8080/api/live" -H "Authorization: Bearer $TOKEN"
# → { "rev": "1f9c…", "revs": { "episodes": "…", "pipeline": "…", "logs": "…",
#       "projects": "…", "settings": "…", "money": "…" },
#     "pipeline": { … }, "logs": [ … ], "projects": [ … ], "settings": { … } }

# следующий тик: отпечатки у клиента есть
curl -s "http://localhost:8080/api/live?rev=1f9c…&ep=…&pl=…&lg=…&pj=…&st=…" \
  -H "Authorization: Bearer $TOKEN"
# → { "rev": "1f9c…", "revs": { … }, "unchanged": true }        ≈ 180 байт
```

| Параметр | Срез | Что означает |
|----------|------|--------------|
| `rev` | — | общий отпечаток; совпал → ответ `unchanged` и **ни одной перерисовки** в панели |
| `ep` | `episodes` | ролики: количество, `max(updated_at)`, сумма прогресса (ленты страниц) |
| `pl` | `pipeline` | счётчики статусов, очередь задач, активные ролики и расписание |
| `lg` | `logs` | журнал (появились новые записи) |
| `pj` | `projects` | проекты и их число |
| `st` | `settings` | настройки (в том числе флаг автопилота и режим) |
| — | `money` | только отпечаток: «Аналитика» и «Деньги» по нему решают, пора ли обновлять отчёты |

Правила ответа:

* `rev` совпал → `{ rev, revs, unchanged: true }` (≈180 байт), тела срезов нет;
* `rev` не совпал → приходят **только** срезы, чей отпечаток отличается от присланного;
* отпечаток не прислан → срез приходит всегда (первый запрос, curl, внешний клиент).

Лента эпизодов в `/live` намеренно не передаётся: страницы («Очередь», «Календарь»,
«Журнал») запрашивают свой лимит и фильтр сами — держать их в общем опросе значит
гонять десятки килобайт каждые несколько секунд.

### Экономия трафика (`light=1`)

| Запрос | Полный ответ | `light=1` |
|--------|--------------|-----------|
| `/episodes?limit=14` | ~93 КБ (сценарий, креатив, паспорт ИИ) | ~15 КБ (карточки) |
| `/analytics/publications?limit=80` | ~95 КБ | ~45 КБ |
| `/logs?limit=200` | ~80 КБ | ~55 КБ (без служебного `meta`) |

Полную запись ролика отдаёт `/episodes/{id}` — она нужна только в дровере.

Замер на демо-базе: опрос панели был 5 запросов × ~117 КБ каждые 6 секунд, стал
≈180 байт и ноль перерисовок, когда на сервере ничего не произошло.


---

## 20. Нарезка из фильма (v20)

Исходник лежит в `PULSE_DATA_DIR/sources` (в образе `/app/data/sources`) и **не**
раздаётся по `/media` — это гигабайты, которым нечего делать в кэше браузера.
Готовые клипы — обычные mp4 в `/media`, их сразу видят плеер, очередь и публикация.

### `GET /api/movies`

Список исходников, суммы и возможности сервера.

```json
{
  "sources": [{ "id": "src_…", "title": "Фильм", "duration": 7210.4, "width": 1920, "height": 1080,
                "subtitleKind": "embedded", "status": "analyzed", "counts": { "ready": 3 },
                "next": "Клипы готовы — поставьте в очередь" }],
  "totals": { "sources": 1, "bytes": 2147483648, "clips": 5, "ready": 3, "queued": 1, "rendering": 1, "candidates": 0 },
  "info": {
    "available": true, "ffmpeg": true, "ffprobe": true, "sharp": true,
    "uploadLimitMb": 4096, "sourceDir": "/app/data/sources",
    "asr": { "enabled": true, "providers": [{ "id": "groq", "configured": true, "model": "whisper-large-v3-turbo" }] },
    "defaults": { "count": 5, "minSec": 18, "maxSec": 45, "style": "blur", "hookSec": 4 }
  }
}
```

`GET /api/movies/info` — только блок `info` (без списка файлов).

### `POST /api/movies/upload?name=film.mp4`

Тело — сам файл (`Content-Type: application/octet-stream`), без multipart:
сервер пишет поток на диск и считает байты. Лимит — `PULSE_MAX_UPLOAD_MB`
(4096 по умолчанию), при превышении приём обрывается и файл удаляется.
Ответ `201` — карточка исходника (как элемент `sources`).

```bash
curl -s -X POST "http://localhost:8080/api/movies/upload?name=film.mkv" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/octet-stream' \
  --data-binary @film.mkv
```

### `POST /api/movies/scan`

Регистрирует файлы, скопированные в каталог исходников напрямую
(`scp`, `rsync`, `docker cp`). Возвращает `{ added, sources, …список }`.

### `POST /api/movies/{id}/analyze`

```json
{ "count": 5 }
```

Ставит задачу `movie.analyze`: ffprobe → текст (свои субтитры → встроенные →
распознавание речи) → сцены и паузы → выбор моментов. Ответ приходит сразу,
прогресс виден в `status`/`stage` исходника (`probe`, `text`, `scenes`, `asr`, `rank`).

### `POST /api/movies/{id}/subtitles?name=film.srt`

Тело — SRT или VTT как `text/plain` (до 8 МБ). Свои субтитры дают лучший
результат и не тратят квоту распознавания.

### `POST /api/movies/{id}/render`

Ставит в очередь сборку всех черновых клипов. `{ "clipId": "clip_…" }` —
только один клип. Каждый клип собирается отдельной задачей `movie.render`.

### `POST /api/movies/{id}/queue`

```json
{ "count": 3, "clipIds": null, "startAt": null, "platform": "reels" }
```

Готовые клипы становятся эпизодами конвейера: файл уже есть, поэтому сценарий
и рендер пропускаются. Возвращает созданные `episodes` и обновлённую карточку.
Клип без `clipIds` берётся по оценке; слоты считает обычный `nextSlot`, дальше
работает `sweepDueEpisodes` → `episode.publish` (аккаунты, лимиты, маркировка).

### `GET /api/movies/{id}`

Карточка исходника с клипами:

```json
{
  "id": "src_…", "status": "analyzed", "subtitleKind": "asr", "duration": 7210.4,
  "counts": { "ready": 2, "queued": 1 },
  "clips": [{
    "id": "clip_…", "idx": 1, "start": 312.5, "end": 341.2, "seconds": 28.7,
    "title": "Он понял, кто его предал", "hook": "Ты был рядом всё это время?",
    "transcript": "…", "reason": "5 реплик, 42 зн/с · есть вопрос",
    "score": 88, "status": "ready", "videoPath": "/media/clip-clip_….mp4",
    "width": 1080, "height": 1920, "coverPaths": { "A": "/media/…-A.jpg", "B": "/media/…-B.jpg" },
    "episodeId": null, "error": null
  }]
}
```

### `PATCH /api/movies/{id}` · `DELETE /api/movies/{id}` · `DELETE /api/clips/{id}`

`PATCH` меняет `title` и `projectId`. `DELETE` исходника удаляет файл и черновые
клипы; если из него уже есть клипы в очереди — отвечает `400` с объяснением.
Клип в очереди удалить нельзя: сначала ролик в «Очереди».


## 11. Пульт каналов, конкуренты и монетизация

Портфель каналов: цифры, голос, стиль и путь к деньгам. Полное описание модели —
[`docs/CHANNELS.md`](CHANNELS.md).

```bash
# все каналы одним экраном (sort: views | followers | growth | revenue | money | name)
curl -b cookies.txt 'localhost:8080/api/channels?sort=views&platform=youtube&q=habit'
# → { "accounts":[ { "handle":"…", "views30":…, "trend":12, "voice":{…}, "style":{…},
#        "monetization":{ "stage":"building", "etaDays":42, "etaDate":"…", "progress":[…] },
#        "health":{…}, "nextAction":{…} } ], "totals":{…}, "byPlatform":[…] }

# справочники для интерфейса: голоса Edge, палитры, пороги площадок
curl -b cookies.txt localhost:8080/api/channels/meta

# досье канала: профиль, лестница монетизации, история, публикации, идеи, конкуренты
curl -b cookies.txt 'localhost:8080/api/channels/ac_…?days=30'

# голос, темп и палитра канала
curl -b cookies.txt -X PATCH localhost:8080/api/channels/ac_… \
  -H 'content-type: application/json' \
  -d '{"voice":"ru-dariya","style":{"preset":"teal","pace":"brisk"},"goal_subscribers":5000}'
# → обновлённый профиль + применённые палитра и темп

# предпрослушивание голоса (mp3; браузер грузит это в <audio>)
curl -b cookies.txt 'localhost:8080/api/channels/voice-preview?voice=ru-dariya&rate=6' -o voice.mp3

# идеи под конкретный канал (дубли прошлых тем исключаются автоматически)
curl -b cookies.txt -X POST localhost:8080/api/channels/ac_…/ideas -d '{"count":6}'

# история подписчиков для графика
curl -b cookies.txt 'localhost:8080/api/channels/ac_…/history?days=30'

# монетизация: пороги 2026/2027 и прогресс каждого канала
curl -b cookies.txt localhost:8080/api/monetization

# ── Россия: площадки, условия программ, план и мультстили ──────────────────
# рынок целиком: VK Клипы/Видео, RUTUBE, Telegram, программы, дорожная карта
curl -b cookies.txt localhost:8080/api/ru/market
# тренды только российской ленты (без хуков под TikTok)
curl -b cookies.txt 'localhost:8080/api/growth/trends?market=ru'
# чек-лист готовности канала к выплатам на площадке
curl -b cookies.txt 'localhost:8080/api/ru/readiness?platform=vk_video&durationSec=240&orientation=horizontal'
# автор выложил ролик в студии VK/RUTUBE — подтверждаем выход
curl -b cookies.txt -X POST localhost:8080/api/publications/pb_…/uploaded \
  -H 'content-type: application/json' -d '{"url":"https://rutube.ru/video/…/"}'
# и переносим просмотры из студии площадки (API статистики у VK/RUTUBE нет)
curl -b cookies.txt -X POST localhost:8080/api/publications/pb_…/stats \
  -H 'content-type: application/json' -d '{"views":1250,"likes":40}'

# конкуренты
curl -b cookies.txt -X POST localhost:8080/api/competitors \
  -H 'content-type: application/json' \
  -d '{"url":"https://youtube.com/@habitlab","platform":"youtube","accountId":"ac_…"}'
curl -b cookies.txt -X POST localhost:8080/api/competitors/cmp_…/refresh
curl -b cookies.txt -X POST localhost:8080/api/competitors/cmp_…/analyze
curl -b cookies.txt -X POST localhost:8080/api/competitors/cmp_…/ideas -d '{"count":5}'
curl -b cookies.txt 'localhost:8080/api/competitors?digest=1'
curl -b cookies.txt -X PATCH localhost:8080/api/competitors/cmp_… \
  -H 'content-type: application/json' -d '{"followers":210000,"postsWeek":4.5}'
curl -b cookies.txt -X POST localhost:8080/api/competitors/settings -d '{"apiKey":"AIza…"}'
```

Ограничения и честность:

* без `YOUTUBE_API_KEY` (или ключа в настройках) цифры конкурентов не
  подтягиваются — сохраняются ручные, ответ содержит `warning`;
* Instagram и TikTok публичного API для этого не дают: цифры вводятся вручную;
* `analyze` без ключа языковой модели возвращает разбор по цифрам (`provider:"heuristic"`);
* квоты YouTube Data API: 10 000 единиц в сутки, один канал — примерно 3 единицы.

## 13. Россия (v31): площадки, деньги и мультфильмы

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/ru/market` | площадки РФ, программы, план на 90 дней, тренды, правила мультиков |
| GET | `/ru/readiness?platform=…` | чек-лист готовности канала к выплатам на площадке |
| GET | `/growth/trends?market=ru` | тренды только российской ленты |
| POST | `/publications/:id/uploaded` | подтвердить ручную выгрузку в VK/RUTUBE (`{ "url": "…" }`) |
| POST | `/publications/:id/stats` | вписать просмотры с площадки вручную (`{ "views": 1250, "likes": 40 }`) |

**Почему у VK и RUTUBE «пакет», а не автопубликация.** У обеих площадок нет
открытого API публикации для авторов. Pulse собирает файл, заголовок, описание,
хэштеги и ссылку на студию, ставит публикацию в статус `scheduled` с
`manual_status = 'awaiting_upload'` и ждёт подтверждения. Только после
`POST /publications/:id/uploaded` ролик считается вышедшим — иначе аналитика
считала бы охват у ролика, которого нет на площадке.

**Просмотры ручных площадок вводятся руками, и это осознанно.** В live-режиме
сборщик метрик обходит VK, RUTUBE и Telegram: их API не отдаёт статистику, а
дорисовывать «модель роста» нельзя — по этим цифрам считается доход и пороги
партнёрских программ. Поэтому `POST /publications/:id/stats` принимает числа из
студии площадки: только после подтверждения выгрузки, только неотрицательные и
только растущие (счётчики на площадке не убывают — меньшее значение почти всегда
опечатка). В `demo`-режиме модель остаётся: там синтетика у всех площадок.

**Что важно знать про деньги (проверено по справкам площадок, осень 2026).**

* **VK Видео:** от 1000 подписчиков, 30 000 минут просмотра за 90 дней, минимум
  3 горизонтальных ролика от 3 минут и один новый за 180 дней. Клипы, вертикаль
  и видео с личных страниц в программу не входят. VK вправе не засчитывать
  видео, созданное с помощью ИИ, — поэтому финальный монтаж должен быть авторским.
* **RUTUBE:** 2 видео с доступом «Для всех» и 20 000 просмотров (с 2021 года).
  Только самозанятый, ИП или юрлицо; видеоряд должен быть уникальным. Минимальная
  выплата 3000 ₽. Shorts пока не монетизируются — запуск анонсирован на H2 2026.
* **VK Клипы и Telegram:** прямых выплат за просмотры нет. Это воронка — доход
  приходит через продукт и горизонтальные ролики.
* **Дзен:** видео не монетизируется с 14.04.2025. Платят только за время чтения
  статей и постов.

**Мультстили.** `GET /series` отдаёт `styles` — фотореализм, мультфильм, аниме,
пластилин, пиксель-арт, книжная иллюстрация. Стиль жанра («Мультсериал» →
мультфильм, «Детская сказка» → книжная иллюстрация) применяется автоматически;
явный `style` в `POST /series` его переопределяет. Стиль входит в ключ кэша
кадров, поэтому смена стиля не отдаёт старые фотореалистичные картинки.

# Pulse — схема базы данных

Две версии одной схемы:

- **Демо/одна VPS** (реализовано): SQLite WAL, файл `data/pulse.db`, схема в `server/src/core/db.js`.
- **Production** (целевая): PostgreSQL 16, схема `pulse`, EF Core миграции. Ниже — DDL и маппинг.

Сущности одинаковые, отличаются типы: `TEXT` → `text/uuid`, `INTEGER 0/1` → `boolean`,
JSON-строки → `jsonb`.

---

## ER-обзор

```
projects 1─* ideas
projects 1─* scripts
projects 1─* episodes
ideas    1─1 scripts (idea_id)
episodes 1─* publications
publications 1─* metrics_daily
accounts 1─* publications
accounts 1─* accounts_daily
products 1─* episodes (product_id)
episodes 1─* jobs (через payload)     logs — независимый аудит
```

---

## Ключевые таблицы

### projects — проект/канал
| Поле | Тип | Смысл |
|------|-----|-------|
| id | uuid PK | |
| name, niche, description | text | что за канал и ниша |
| product_url | text | ссылка на продвигаемый продукт |
| language, tone | text | язык и тон коммуникации |
| format | text | базовый формат ролика |
| aspect, duration_sec | text/int | 9:16, длительность |
| autopilot | bool | публиковать без подтверждения |
| posts_per_day | int | ритм |
| ab_tests | bool | включить A/B |
| control_mode | text | режим контроля по умолчанию для проекта: `auto`/`review`/`steps`/`manual`, NULL — как в настройках |
| archived | bool | мягкое удаление |
| created_at / updated_at | timestamptz | |

### accounts — аккаунт площадки (главное для антиблока)
| Поле | Тип | Смысл |
|------|-----|-------|
| id | uuid PK | |
| platform | enum(`reels`,`tiktok`,`youtube`) | площадка |
| handle, display_name | text | @ник |
| status | enum(`healthy`,`warmup`,`cooldown`,`blocked`) | состояние |
| daily_limit | int | личная квота в день |
| min_gap_min | int | минимальный интервал между постами |
| window_start, window_end | time | разрешённое окно публикаций |
| timezone | text | IANA-зона |
| warmup_until, blocked_until | timestamptz | даты окончания режимов |
| quality | int 0–100 | влияет на приоритет выбора |
| secret_ref | text | **ссылка на секрет в Vault** (production-профиль) |
| access_token | text | в референс-сборке — шифротекст `enc:v1:iv:tag:data` (AES-256-GCM); в .NET — `secret_ref` |
| external_id | text | id бизнес-аккаунта на площадке (`ig_user_id`, TikTok `open_id`) — нужен для API-вызовов |
| token_expires_at | timestamptz | когда истекает токен; за 3 дня аккаунт помечается «обновить» |
| auth_note | text | что записал провайдер при подключении: scopes, кто выдал, почему отозван |
| followers | int | подписчики аккаунта — обновляются из API площадки (`providers.stats.audience`) |
| followers_source | text | откуда цифра: `api` / `seed` / `manual` — чтобы не путать факт с демо-данными |
| followers_at | timestamptz | когда подписчики обновлялись в последний раз |
| control_mode | text | режим ведения канала: `auto`/`review`/`steps`/`manual`, NULL — как в проекте/настройках |
| persona | jsonb (TEXT) | характер канала: `tone`, `address`, `avoid`, `signature` — уходит в каждый запрос к модели |

### accounts_daily — израсходованная квота
`(account_id, day)` PK, `used int`. Обновляется атомарно при публикации:
`INSERT … ON CONFLICT DO UPDATE SET used = used + 1`.

### ideas — библиотека тем
`id, project_id, title, hook, angle, format, tags jsonb, score int, source, status(new|used|rejected), created_at`

### scripts — версионируемые сценарии
`id, idea_id, project_id, hook, scenes jsonb, cta, caption, hashtags jsonb, duration_sec, tone, status, created_at`

`scenes` — массив:
```json
[
  { "n": 1, "text": "Ты теряешь на этом каждый день…", "visual": "скринкаст дашборда", "seconds": 6 },
  { "n": 2, "text": "Проблема не в дисциплине…", "visual": "разговор в кадре", "seconds": 8 }
]
```

### episodes — единица конвейера (ролик)
| Поле | Тип | Смысл |
|------|-----|-------|
| id | uuid PK | |
| project_id, idea_id, script_id, product_id, account_id | uuid FK | связи |
| title, description | text | заголовок и описание |
| hashtags, scenes | jsonb | контент-план |
| cover_seed | text | детерминированная обложка |
| topic, format | text | для аналитики по темам/форматам |
| status | enum | `queued/generating/review/scheduled/published/failed/paused` |
| stage | enum | `idea/script/voice/footage/edit/ready/published` |
| progress | int 0–100 | прогресс для UI |
| risk | int 0–100 | риск-скоринг текста |
| error | text | последняя ошибка |
| attempts | int | сколько раз запускали |
| autopilot, ab_test | bool | флаги |
| gate | text | на каком шаге ролик ждёт человека: `script`/`voice`/`ready`, NULL — не ждёт |
| control | text | режим контроля именно этого ролика (`auto`/`review`/`steps`/`manual`), NULL — наследовать канал |
| scheduled_at, published_at | timestamptz | |
| promo | text | решение о продаже на момент сценария: `direct` / `soft` / `none` |
| caption_platform | text | под какую площадку написан текст |
| creative | jsonb | паспорт креатива: хук, оценки, предупреждения, альтернативы, описания по площадкам, обложка, закреплённый комментарий |
| media_pruned_at | timestamptz | когда файл ролика удалён уборкой; запись и её статистика при этом остаются |
| ai_meta | jsonb (TEXT) | паспорт ролика: кто сделал каждый шаг — провайдер, модель, заметка, время (см. ниже) |

Индексы: `(status, scheduled_at)`, `(project_id, created_at desc)`.

Колонки `promo`, `caption_platform`, `creative`, `media_pruned_at`, `ai_meta` добавлены миграцией
(`ensureColumns`) — существующие базы обновляются на старте без потери данных.

> **Паспорт ролика (`ai_meta`).** `engine/aimeta.js` дописывает запись на каждом шаге:
> `idea`, `script`, `voice`, `footage`, `render`, `publish`. Формат одной записи —
> `{ provider, model, note, ms?, demo?, at }`. Наружу отдаётся как `ai` (шаги + `aiSteps` + `summary`)
> и `author` (кто написал сценарий: модель или шаблон). Если ключа модели нет, честно пишется
> `provider: "template"` — интерфейс не выдаёт шаблон за ИИ.

> **Уборка медиа.** `engine/housekeeping.js` раз в 6 часов удаляет файлы старше
> `PULSE_MEDIA_RETENTION_DAYS` (по умолчанию 14 дней) и ставит `media_pruned_at`. Удаляются только
> `.mp4/.webm/.mov/.m4a/.mp3/.wav`; публикации, метрики и тексты остаются, поэтому отчёты и деньги
> не ломаются. Ручной запуск: `POST /api/storage/prune` (с `dryRun` для проверки).

### publications — факт публикации (и A/B-вариант)
| Поле | Тип | Смысл |
|------|-----|-------|
| id | uuid PK | |
| episode_id, project_id, account_id | uuid FK | |
| platform | enum | reels / tiktok |
| variant | char(1) | `A` / `B` |
| description, hashtags, cover_seed | | вариант контента |
| url | text | ссылка на пост |
| status | enum(`scheduled`,`published`,`failed`) | |
| scheduled_at, published_at | timestamptz | |
| views, likes, comments, shares, saves, clicks, followers | bigint | накопленные значения |
| watch_avg | numeric | среднее удержание, % |
| target_views | bigint | прогноз (для демо/оценки) |

Уникальность для идемпотентности: `UNIQUE (episode_id, platform, variant)`.

### metrics_daily — **приросты** метрик по дням
| Поле | Тип | Смысл |
|------|-----|-------|
| id | text PK `publicationId:date` | идемпотентный upsert |
| publication_id | uuid FK | |
| day | date | |
| views, likes, comments, shares, clicks, followers | int | **дельты за день**, не накопленные |

Почему дельты: сборщик метрик вызывается много раз в сутки, а площадки отдают накопленные значения.
Пишем только прирост `current − stored`, поэтому агрегаты не двоятся, а «сегодня» — честный частичный день.

В Postgres: партиционирование `PARTITION BY RANGE (day)`, партиция на месяц, ретеншн 24 месяца.

### jobs — очередь (outbox + lease)
`id, type, payload jsonb, status(pending|running|done|failed|dead), priority, attempts, max_attempts, run_after, lease_until, last_error, created_at, updated_at`

Индекс `(status, run_after)` — воркер забирает пачку `FOR UPDATE SKIP LOCKED` (Postgres) без гонок.

### logs — аудит
`id, ts, level, actor, action, entity_type, entity_id, message, meta jsonb`
Ретеншн 2000 записей в демо; в production — 90 дней + выгрузка в Loki.

### products — продвигаемые продукты
`id, name, url, pitch, proof, template(review|before-after|problem-solution|case|meme), utm_source, utm_medium, utm_campaign, active`

### settings — key/value
`key text PK, value text` — `mode`, `timezone`, `autopilot_global`, `manual_review`, `control_mode`, `cross_channel_warn`,
`risk_threshold`, `max_daily_per_account`.

---

## Production DDL (PostgreSQL, фрагмент)

```sql
CREATE SCHEMA IF NOT EXISTS pulse;

CREATE TYPE pulse.episode_status AS ENUM
  ('queued','generating','review','scheduled','published','failed','paused');

CREATE TABLE pulse.projects (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  niche         text NOT NULL,
  description   text NOT NULL DEFAULT '',
  product_url   text NOT NULL DEFAULT '',
  language      text NOT NULL DEFAULT 'ru',
  tone          text NOT NULL DEFAULT 'friendly',
  format        text NOT NULL DEFAULT 'problem-solution',
  aspect        text NOT NULL DEFAULT '9:16',
  duration_sec  int  NOT NULL DEFAULT 32 CHECK (duration_sec BETWEEN 8 AND 90),
  autopilot     boolean NOT NULL DEFAULT true,
  posts_per_day int  NOT NULL DEFAULT 2 CHECK (posts_per_day BETWEEN 1 AND 12),
  ab_tests      boolean NOT NULL DEFAULT true,
  archived      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pulse.accounts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform     text NOT NULL CHECK (platform IN ('reels','tiktok','youtube')),
  handle       text NOT NULL,
  status       text NOT NULL DEFAULT 'warmup'
               CHECK (status IN ('healthy','warmup','cooldown','blocked')),
  daily_limit  int  NOT NULL DEFAULT 3,
  min_gap_min  int  NOT NULL DEFAULT 90,
  window_start time NOT NULL DEFAULT '09:00',
  window_end   time NOT NULL DEFAULT '23:00',
  timezone     text NOT NULL DEFAULT 'Europe/Moscow',
  quality      int  NOT NULL DEFAULT 70,
  followers    int  NOT NULL DEFAULT 0,
  followers_source text NOT NULL DEFAULT 'manual',
  followers_at timestamptz,
  secret_ref   text,
  warmup_until timestamptz,
  blocked_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, handle)
);

CREATE TABLE pulse.episodes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES pulse.projects(id) ON DELETE CASCADE,
  idea_id      uuid,
  script_id    uuid,
  product_id   uuid,
  account_id   uuid REFERENCES pulse.accounts(id),
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  hashtags     jsonb NOT NULL DEFAULT '[]'::jsonb,
  scenes       jsonb NOT NULL DEFAULT '[]'::jsonb,
  cover_seed   text NOT NULL DEFAULT '',
  topic        text NOT NULL DEFAULT '',
  format       text NOT NULL DEFAULT '',
  status       pulse.episode_status NOT NULL DEFAULT 'queued',
  stage        text NOT NULL DEFAULT 'idea',
  progress     int  NOT NULL DEFAULT 0,
  risk         int  NOT NULL DEFAULT 0,
  error        text,
  attempts     int  NOT NULL DEFAULT 0,
  autopilot    boolean NOT NULL DEFAULT true,
  ab_test      boolean NOT NULL DEFAULT false,
  scheduled_at timestamptz,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_episodes_due ON pulse.episodes (status, scheduled_at);
CREATE INDEX ix_episodes_project ON pulse.episodes (project_id, created_at DESC);

CREATE TABLE pulse.publications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id   uuid NOT NULL REFERENCES pulse.episodes(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  account_id   uuid REFERENCES pulse.accounts(id),
  platform     text NOT NULL,
  variant      char(1) NOT NULL DEFAULT 'A',
  description  text NOT NULL DEFAULT '',
  hashtags     jsonb NOT NULL DEFAULT '[]'::jsonb,
  cover_seed   text NOT NULL DEFAULT '',
  url          text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'scheduled',
  scheduled_at timestamptz,
  published_at timestamptz,
  views        bigint NOT NULL DEFAULT 0,
  likes        bigint NOT NULL DEFAULT 0,
  comments     bigint NOT NULL DEFAULT 0,
  shares       bigint NOT NULL DEFAULT 0,
  clicks       bigint NOT NULL DEFAULT 0,
  followers    bigint NOT NULL DEFAULT 0,
  watch_avg    numeric(5,2) NOT NULL DEFAULT 0,
  target_views bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (episode_id, platform, variant)
);

CREATE TABLE pulse.metrics_daily (
  publication_id uuid NOT NULL REFERENCES pulse.publications(id) ON DELETE CASCADE,
  day            date NOT NULL,
  views          bigint NOT NULL DEFAULT 0,
  likes          bigint NOT NULL DEFAULT 0,
  comments       bigint NOT NULL DEFAULT 0,
  shares         bigint NOT NULL DEFAULT 0,
  clicks         bigint NOT NULL DEFAULT 0,
  followers      bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (publication_id, day)
) PARTITION BY RANGE (day);

CREATE TABLE pulse.jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type         text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'pending',
  priority     int  NOT NULL DEFAULT 5,
  attempts     int  NOT NULL DEFAULT 0,
  max_attempts int  NOT NULL DEFAULT 4,
  run_after    timestamptz NOT NULL DEFAULT now(),
  lease_until  timestamptz,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_jobs_due ON pulse.jobs (status, run_after) WHERE status IN ('pending','running');
```

---

## EF Core: как это описать

```csharp
public sealed class Episode
{
    public Guid Id { get; set; }
    public Guid ProjectId { get; set; }
    public string Title { get; set; } = "";
    public string Description { get; set; } = "";
    public List<EpisodeScene> Scenes { get; set; } = new();   // jsonb
    public List<string> Hashtags { get; set; } = new();       // jsonb
    public EpisodeStatus Status { get; set; } = EpisodeStatus.Queued;
    public string Stage { get; set; } = "idea";
    public int Progress { get; set; }
    public int Risk { get; set; }
    public string? Error { get; set; }
    public bool Autopilot { get; set; } = true;
    public DateTimeOffset? ScheduledAt { get; set; }
    public DateTimeOffset? PublishedAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }

    public Project Project { get; set; } = null!;
    public ICollection<Publication> Publications { get; set; } = new List<Publication>();
}

public sealed class PulseDbContext(DbContextOptions<PulseDbContext> options) : DbContext(options)
{
    public DbSet<Project> Projects => Set<Project>();
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<Episode> Episodes => Set<Episode>();
    public DbSet<Publication> Publications => Set<Publication>();
    public DbSet<MetricDaily> MetricsDaily => Set<MetricDaily>();
    public DbSet<Job> Jobs => Set<Job>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.HasDefaultSchema("pulse");

        b.Entity<Episode>(e =>
        {
            e.ToTable("episodes");
            e.Property(x => x.Status).HasConversion<string>().HasMaxLength(16);
            e.Property(x => x.Scenes).HasColumnType("jsonb");
            e.Property(x => x.Hashtags).HasColumnType("jsonb");
            e.HasIndex(x => new { x.Status, x.ScheduledAt });
            e.HasMany(x => x.Publications).WithOne(p => p.Episode!)
                .HasForeignKey(p => p.EpisodeId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<MetricDaily>(m =>
        {
            m.ToTable("metrics_daily");
            m.HasKey(x => new { x.PublicationId, x.Day });
        });

        b.Entity<Job>(j =>
        {
            j.ToTable("jobs");
            j.Property(x => x.Payload).HasColumnType("jsonb");
            j.HasIndex(x => new { x.Status, x.RunAfter })
                .HasFilter("status IN ('pending','running')");
        });
    }
}
```

Выбор задач воркером в Postgres (без дублей):

```sql
WITH next AS (
  SELECT id FROM pulse.jobs
  WHERE status = 'pending' AND run_after <= now()
  ORDER BY priority, run_after
  FOR UPDATE SKIP LOCKED
  LIMIT 10
)
UPDATE pulse.jobs j SET status = 'running',
       attempts = attempts + 1, lease_until = now() + interval '5 minutes'
FROM next WHERE j.id = next.id
RETURNING j.*;
```

---

## Миграция демо → production

1. Развернуть Postgres 16, создать схему `pulse`.
2. `dotnet ef migrations add Initial` в `Pulse.Api` → `dotnet ef database update`.
3. Перенести данные: экспорт из панели (`/api/backup`) → импорт-скрипт (маппинг 1:1, JSON-поля как есть).
4. Заменить репозиторий в `providers`/`core` на EF Core; обработчики конвейера не меняются —
   они работают через интерфейсы `IJobQueue`, `IEpisodeRepository`, `IProviderRegistry`.
5. Включить партиционирование `metrics_daily` и ретеншн-политику.

## v2: медиа, комплаенс, деньги

### Новые поля `episodes`

| Поле | Тип | Зачем |
|------|-----|-------|
| `video_path` | TEXT | путь к готовому mp4 (`/media/ep_….mp4`) |
| `video_bytes` | INTEGER | размер файла — виден в очереди и «Прозрачности» |
| `render_ms` | INTEGER | сколько длился рендер, для контроля нагрузки |
| `cover_paths` | TEXT (JSON) | `{"A": "...","B": "..."}` — обложки A/B |
| `compliance` | TEXT (JSON) | отчёт проверки правил: блокировки, предупреждения, лимиты |
| `viral` | INTEGER | вирусный скор 0–100 |
| `viral_meta` | TEXT (JSON) | разбор по факторам и рекомендации |
| `cost_cents` | INTEGER | себестоимость ролика в копейках |
| `ab_winner` | TEXT | `A` / `B` / `tie` — решение закрытого A/B-теста |
| `ab_meta` | TEXT (JSON) | охват и CTR вариантов, разрыв, z-оценка, уверенность |
| `forecast` | TEXT (JSON) | прогноз, с которым ролик ушёл в публикацию (охват, доход, ROI, множители) |

### Новые поля `publications`

| Поле | Тип | Зачем |
|------|-----|-------|
| `cover_path` | TEXT | какая обложка ушла в публикацию |
| `click_token` | TEXT | токен короткой ссылки `/t/<token>` |
| `privacy` | TEXT | `public` или `SELF_ONLY` (неаудированный TikTok) |
| `cost_cents` | INTEGER | доля себестоимости эпизода |
| `revenue_cents` | INTEGER | накопленный доход, если нужно фиксировать факт |
| `external_id` | TEXT | id публикации на площадке |
| `publish_id` | TEXT | id процесса публикации у провайдера (TikTok `publish_id`, IG container id) — по нему опрашивается статус |

### `clicks`

| Поле | Тип | Зачем |
|------|-----|-------|
| `id` | TEXT PK | идентификатор клика |
| `publication_id` | TEXT FK | из какого ролика пришли |
| `project_id` | TEXT | быстрый разрез без JOIN |
| `ts` | TEXT | время клика |
| `ua`, `ref`, `ip_hash` | TEXT | источник и антифрод (IP хранится только хешем) |

Индекс: `ix_clicks_pub(publication_id)`.

### `conversions`

| Поле | Тип | Зачем |
|------|-----|-------|
| `id` | TEXT PK | идентификатор конверсии |
| `click_id` | TEXT | клик, который привёл к покупке |
| `publication_id` | TEXT FK | ролик |
| `value_cents` | INTEGER | сумма маржи в копейках |
| `status` | TEXT | `paid` / `pending` / `refunded` |
| `external_id` | TEXT | id заказа, уникальный индекс для идемпотентности postback |
| `ts` | TEXT | время |

Индексы: `ix_conv_pub(publication_id)`, `ix_conv_ext(external_id) WHERE external_id IS NOT NULL`.

### `settings.viral_weights`

JSON вида `{ "weights": { "hook": 0.31, … }, "lift": { "hook": 1.4, … }, "samples": 104, "at": "…" }`.
Веса вирусного скора, пересчитанные на своих публикациях; при отсутствии ключа используются приоры.

### Миграции

`migrate()` выполняет `CREATE TABLE IF NOT EXISTS`, затем `ensureColumns()` (безопасные `ALTER TABLE`
для новых полей) и разовую миграцию значений настроек v1 → v2 (`schema_v2`), чтобы ставки RPM и
себестоимость из прошлой версии не остались в долларах.

---

## v5: рекламный контур

Реклама — такая же предметная область, как ролики: бренд, договор, выходы и деньги живут в таблицах,
поэтому их видно в аналитике, бэкапе и экспорте, а не в чужом чате.

### `brands`

| Поле | Тип | Зачем |
|------|-----|-------|
| `id` | TEXT PK | `br_…` |
| `name` | TEXT | короткое имя для интерфейса (`Nordwind`) |
| `legal_name` | TEXT | юрлицо для маркировки (`ООО «Нордвинд»`) |
| `inn` | TEXT | ИНН в строке «Реклама. …» |
| `contact` | TEXT | почта/телефон менеджера |
| `notes` | TEXT | заметки |
| `created_at` | TEXT | ISO |

### `campaigns`

| Поле | Тип | Зачем |
|------|-----|-------|
| `id` | TEXT PK | `cm_…` |
| `brand_id` | TEXT FK → `brands` | рекламодатель |
| `project_id` | TEXT FK NULL | ограничение кампании одним проектом |
| `name` | TEXT | название кампании |
| `model` | TEXT | `fixed` / `cpm` / `cpa` / `barter` |
| `budget_cents` | INTEGER | бюджет договора; начисления не превышают его |
| `rate_cents` | INTEGER | ставка: за выход (fixed), за 1000 показов (cpm), за конверсию (cpa) |
| `posts_target` | INTEGER | сколько выходов по договору |
| `starts_at`, `ends_at` | TEXT | окно кампании; после `ends_at` новые выходы не привязываются |
| `status` | TEXT | `draft` / `active` / `paused` / `done` |
| `brief` | TEXT | что показать и чего избегать — уходит в сценарий |
| `mention` | TEXT | `@бренд`, который обязан быть в описании |
| `hashtags` | TEXT (JSON) | обязательные хештеги кампании |
| `erid` | TEXT | токен ОРД для маркировки |
| `marking` | TEXT | `erid` / `brand` / `none` — сколько данных требовать в пометке |
| `paid_cents` | INTEGER | сколько бренд уже заплатил (дебиторка = начислено − оплачено) |
| `daily_cap` | INTEGER | максимум выходов кампании в сутки |
| `created_at`, `updated_at` | TEXT | ISO |

Статус `done` выставляется автоматически, когда число выходов достигло `posts_target`.

### `campaign_posts` — фактический выход рекламы

| Поле | Тип | Зачем |
|------|-----|-------|
| `id` | TEXT PK | `cp_…` |
| `campaign_id` | TEXT FK | кампания |
| `episode_id` | TEXT FK | ролик |
| `publication_id` | TEXT FK NULL | конкретная публикация (площадка + аккаунт + вариант A/B) |
| `revenue_cents` | INTEGER | начисление за этот выход по модели оплаты |
| `views`, `clicks` | INTEGER | снимок метрик на момент синхронизации |
| `created_at` | TEXT | дата выхода (по ней считается дневной кэп и период в «Деньгах») |

Индексы: `ix_cp_campaign(campaign_id)`, `ix_cp_pub(publication_id)`.

### Новые поля `episodes`

| Поле | Тип | Зачем |
|------|-----|-------|
| `campaign_id` | TEXT NULL | спонсор ролика; `NULL` — обычный ролик |
| `ad_disclosure` | TEXT | готовая строка маркировки на момент привязки (аудит: что именно было в описании) |

### Как считаются деньги

- `campaign_posts` — единственный источник спонсорского дохода: `engine/money.js` подмешивает его
  третьим каналом (`revenueSponsor`) к рекламе площадок и продажам по ссылкам;
- `engine/ads.js → syncCampaignMetrics()` пересчитывает начисления из фактических просмотров и конверсий
  после каждого сбора аналитики; бюджет кампании — жёсткий потолок (перебор невозможен);
- оплаты (`paid_cents`) не влияют на доход — только на дебиторку: это важно для кэша, но не для P&L.

### Миграции

Таблицы создаются в `migrate()` через `CREATE TABLE IF NOT EXISTS`, поля `episodes.campaign_id` и
`episodes.ad_disclosure` добавляет `ensureColumns()` — обновление существующей базы не требует ручных шагов.

## v6: рост, Shorts и монетизация

Изменения минимальны: рост считается из уже существующих таблиц, поэтому схема почти не менялась.

### Новые поля `accounts`

| Поле | Тип | Зачем |
|------|-----|-------|
| `followers` | INTEGER DEFAULT 0 | подписчики аккаунта: без них прогресс к YPP и Creator Rewards не посчитать |
| `followers_source` | TEXT DEFAULT 'manual' | `api` — из площадки, `seed` — демо, `manual` — вписано руками; UI не выдаёт демо за факт |
| `followers_at` | TEXT NULL | время последнего обновления; `collectAnalytics()` пишет его вместе с цифрой |
| `project_id` | TEXT NULL FK → `projects.id` | бренд, который ведёт аккаунт. `NULL` — универсальный аккаунт. `pickAccount()` не отдаёт ролик проекта чужому бренду |

Правило: `providers.stats.audience()` возвращает `null`, если токена нет или API не ответил, —
`collectAnalytics()` в этом случае **оставляет прежнее значение** и не выдумывает подписчиков.

### Новые ключи `settings`

| Ключ | Значение | Смысл |
|------|----------|-------|
| `youtube_audited` | `0` / `1` | проект Google прошёл аудит. Пока `0`, `privacyFor('youtube')` = `private`: это правило площадки, а не настройка осторожности |
| `rpm_youtube` | число | доход на 1000 просмотров Shorts; по умолчанию 30, дальше подставляется факт |

`knowledge`-таблиц под тренды и хуки нет: тренды считаются из `publications` (формат, охват, свежесть),
хуки — из шаблонов в коде. Это осознанно: справочник шаблонов живёт в репозитории и версионируется
вместе с правилами площадок, а не расходится с ними в базе.

### Миграции

`youtube` в `CHECK (platform IN …)` и колонки `accounts.followers*` добавляет `migrate()` /
`ensureColumns()` — существующая база обновляется без ручных шагов и без потери публикаций.

## Сериалы (v8)

Две таблицы. Сериал отделён от `episodes` намеренно: у короткого ролика нет ни библии,
ни сезона, ни сквозных персонажей, а у серии нет формата 9:16 и лимита 42 секунды.

### `series`

| Поле | Тип | Смысл |
|------|-----|-------|
| `id` | TEXT PK | `sr_…` |
| `title`, `genre`, `premise`, `tone` | TEXT | жанр — из `SERIES_GENRES` (zombie/mystery/noir/scifi/folk): задаёт лексику и RPM |
| `bible` | TEXT (JSON) | мир (место, правило, цена, секрет сезона), три персонажа (роль, пол, профессия, желание, рана, тайна), визуальный стиль, дисклеймер ИИ, возрастное ограничение |
| `season_plan` | TEXT (JSON) | арка сезона: 3–8 серий с `title`, `logline`, `cliffhanger`, `newElement`, `publishAt`, `arc` |
| `episodes_planned`, `episode_sec` | INTEGER | 3–8 серий; 480–1800 секунд на серию |
| `season`, `status` | INTEGER/TEXT | `draft` → `active` → `archived` |
| `playlist_id`, `show_id` | TEXT | плейлист сезона на YouTube и (для YPP) Shows |
| `cadence` | TEXT | ритм выпуска, подставляется из плана |
| `project_id` | TEXT | бренд-привязка, необязательна |

### `series_episodes`

| Поле | Смысл |
|------|-------|
| `series_id`, `episode_no` | уникальная пара — серия не может дублироваться |
| `stage` | `planned → script → voice → render → review → scheduled → published` (или `failed`) |
| `script` | TEXT (JSON) — полный сценарий: сцены, главы, оценки, секции озвучки, вариант |
| `scenes`, `chapters`, `frames` | сцены с таймингом и брифом кадра, главы с таймкодами, кадры фото-ряда |
| `duration_sec`, `words`, `wpm`, `mid_rolls`, `rolls_at` | метрики хронометража и мид-роллов |
| `description`, `tags`, `thumb_text`, `title_variants` | публикация: описание с главами, теги, текст обложки, варианты заголовка |
| `scores`, `authenticity`, `forecast` | JSON: оценки, 7 проверок аудита с вердиктом, прогноз денег |
| `video_path`, `video_bytes`, `render_ms`, `cover_paths`, `audio_path`, `audio_sec` | артефакты 16:9 |
| `cuts` | TEXT (JSON) — вертикальные нарезки: план и собранные файлы |
| `publish_at`, `published_at`, `external_id` | график и факт публикации |
| `views`, `rpm`, `revenue_cents`, `cost_cents` | деньги: просмотры, ставка, доход, себестоимость (озвучка по знакам + рендер по минутам) |
| `error` | причина падения сборки |

Настройки сериала — в общем `settings`: `series_episode_sec` (900), `series_episodes` (6),
`series_max_sec` (1200 — потолок рендера), `series_quality` (high/balanced/fast),
`series_autopublish` (1 — серии из `scheduled` публикуются задачей `series.publish` сами;
0 — каждый выпуск подтверждается вручную), `rpm_youtube_long` (190 ₽), `cost_tts_1000` (20 ₽),
`cost_render_min` (6 ₽).

Публикация по расписанию идёт через общую очередь (`jobs.type = 'series.publish'`), поэтому
переживает перезапуск: `sweepDueSeriesEpisodes()` видит `stage = 'scheduled'`,
`publish_at <= now`, непустой `video_path` и пустой `external_id`. Ошибка загрузки возвращает
серию в `review` и пишет причину в `error` — планировщик не зацикливается.

## v20: нарезка из фильма

Две таблицы. Файл исходника лежит в `PULSE_DATA_DIR/sources` и в базе только путём:
гигабайты видео не должны попадать ни в копию базы, ни в `/media`.

### `movie_sources` — исходник

| Поле | Смысл |
|------|-------|
| `file_path`, `file_name`, `bytes` | где лежит файл и сколько занимает |
| `duration_sec`, `width`, `height`, `fps`, `has_audio` | параметры из ffprobe; без ffprobe — из вывода ffmpeg (`probeFallback`) |
| `lang`, `subtitle_path`, `subtitle_kind` | язык дорожки и откуда взялся текст: `srt` / `uploaded` / `embedded` / `asr` / `none` |
| `subtitle_streams` | сколько субтитровых дорожек внутри файла (нужно, чтобы не запускать распознавание зря) |
| `status`, `stage`, `error` | `new → analyzing → analyzed` (или `failed`); `stage` — шаг разбора (`probe`, `text`, `scenes`, `asr`, `rank`) |
| `project_id` | бренд, к которому привязан исходник (аккаунты, описание, ссылки) |
| `rights` | подтверждение прав на материал — ставится при загрузке |
| `analysis` | TEXT (JSON): реплики (до 6000), число сцен и пауз, время разбора |
| `candidates`, `created_at`, `updated_at` | счётчик разобранных фрагментов и время |

Индексы: `(status, updated_at)` и `(created_at DESC)` — оба под фактические запросы списка.

### `movie_clips` — клип

| Поле | Смысл |
|------|-------|
| `source_id`, `idx` | уникальная пара: номер клипа внутри исходника |
| `start_sec`, `end_sec`, `seconds` | точные границы фрагмента (используются как `-ss`/`-t` в ffmpeg) |
| `title`, `hook`, `caption`, `hashtags`, `transcript`, `reason`, `score` | тексты от ИИ или эвристики; `reason` — почему момент выбран, `score` 0–100 |
| `status` | `candidate → rendering → ready → queued` (или `failed`) |
| `video_path`, `video_bytes`, `width`, `height`, `render_ms`, `cover_paths` | артефакты вертикали 1080×1920 и обложки A/B |
| `episode_id` | эпизод конвейера после `queueClips` — дальше клип живёт обычной жизнью ролика |
| `error` | причина падения сборки |

Индексы: `(source_id, idx)` (уникальный), `(status, updated_at)`, `(source_id, idx)` для ленты.
`ON DELETE CASCADE` от `movie_sources`: удаление исходника убирает его клипы (файлы при этом
удаляет `deleteSource`, а не SQL).

**Связь с конвейером.** Клип **не** проходит `episode.prepare`/`episode.render`:
`createEpisode({ prepared: true })` не ставит задачу сценария, а поля `video_path`,
`cover_paths`, `description`, `hashtags`, `creative = {"source":"movie",…}` пишутся сразу.
Поэтому `episode.publish` берёт готовый файл, а `sweepDueEpisodes()` отправляет его
в публикацию по расписанию — как любой другой ролик.

**Кто не даёт уборке съесть файл.** `pruneMedia()` пропускает basename'ы всех роликов
в статусах `queued/generating/review/scheduled`, готовых клипов и серий — иначе ролик,
поставленный на три недели вперёд, терял файл по 14-дневному сроку.

## v9: OAuth, тема канала, свои продукты и автопилот (миграция без ручных шагов)

### Новые поля `accounts`

| Поле | Тип | Зачем |
|------|-----|-------|
| `refresh_token` | TEXT (зашифрован) | продление доступа без человека: `ensureFreshToken()` обновляет токен за 3 минуты до истечения |
| `token_scope` | TEXT | какие права выданы на самом деле — UI не обещает то, чего площадка не разрешила |
| `topic` | TEXT | тема канала («зомби-истории»): подменяет нишу проекта при генерации идей |
| `language` | TEXT DEFAULT 'ru' | язык сценария и озвучки канала |
| `visual_style` | TEXT | стиль кадров и обложек: попадает в промпт нейро-кадра |
| `persona` | TEXT (JSON) | тон, обращение, чего не говорить — «лицо» канала |

Токены лежат только в зашифрованном виде (AES-256-GCM, ключ из `PULSE_SECRET`); в API
отдаётся лишь `auth_state` (`ok | expired | none`) и `refreshable`.

### Новые поля `products`

| Поле | Тип | Смысл |
|------|-----|-------|
| `placement` | TEXT DEFAULT `'both'` | `video` — продукт в сценах, описание чистое; `caption` — только упоминание и ссылка; `both` — везде |
| `always` | INTEGER DEFAULT 0 | `1` — прямой CTA в каждом ролике (дозирование 80/20 отключается владельцем). Маркировка рекламы обязательна всегда |

### Новые поля `series`

| Поле | Тип | Смысл |
|------|-----|-------|
| `auto_compose` | INTEGER DEFAULT 1 | сочинять серии заранее под арку сезона |
| `auto_render` | INTEGER DEFAULT 0 | ставить `series.render` в очередь без человека |
| `lookahead` | INTEGER DEFAULT 3 | сколько серий держать готовыми впереди (1–6) |
| `frame_mode` | TEXT DEFAULT `'auto'` | `auto` (нейро, если провайдер доступен) / `neural` / `procedural` |

### Кэш нейро-кадров

Кадры — не таблица, а файлы: `data/media/frames/<sha1(provider|prompt|WxH|seed)>.jpg`.
Ключ считается от всех входов, поэтому одинаковый промпт не запрашивается второй раз.
Каталог попадает в бэкап медиа, но легко восстанавливается — его можно удалить без потери данных.

### Новые ключи `settings`

| Ключ | По умолчанию | Смысл |
|------|--------------|-------|
| `series_frames` | `auto` | глобальный источник фото-ряда (перекрывается `series.frame_mode`) |
| `series_image_max` | `60` | потолок уникальных кадров на серию: защита от тысяч запросов |
| `series_auto_compose` | `1` | автопилот сериалов включён |
| `series_auto_render` | `0` | глобальный «собирать видео без человека» |
| `series_lookahead` | `3` | ряд вперёд по умолчанию |

Миграция идемпотентна: `ensureColumns()` добавляет поля к существующей базе, значения
по умолчанию не перезаписывают уже настроенные. В `ensureColumns()` на таблицу приходится
ровно один ключ — дубль молча затирал бы остальные поля, поэтому это проверяет smoke-тест.


## Каналы, оригинальность и конкуренты (v25)

```sql
-- профиль канала: голос и стиль — часть канала, а не глобальная настройка
ALTER TABLE accounts ADD COLUMN voice TEXT;                    -- ru-dariya | ru-RU-DmitryNeural | NULL
ALTER TABLE accounts ADD COLUMN style TEXT DEFAULT '{}';       -- {preset, palette, pace, rate, pitch, caption}
ALTER TABLE accounts ADD COLUMN goal_subscribers INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN goal_views_month INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN ypp_tier TEXT DEFAULT '';      -- '' | fan | ads (факт, отмеченный владельцем)
ALTER TABLE accounts ADD COLUMN ypp_since TEXT;
ALTER TABLE accounts ADD COLUMN strikes INTEGER DEFAULT 0;

-- оригинальность сценария относительно прошлых роликов канала
ALTER TABLE episodes ADD COLUMN originality REAL DEFAULT 0;    -- 0..100, меньше — оригинальнее
ALTER TABLE episodes ADD COLUMN originality_meta TEXT DEFAULT '{}';

-- пошаговый режим: где ролик остановился и чем он управляется
ALTER TABLE episodes ADD COLUMN gate TEXT;      -- script | voice | ready
ALTER TABLE episodes ADD COLUMN control TEXT;   -- auto | review | steps | manual (NULL — наследовать)

-- режим контроля на канале и проекте (NULL — наследовать выше)
ALTER TABLE accounts ADD COLUMN control_mode TEXT;
ALTER TABLE projects ADD COLUMN control_mode TEXT;

-- длинные видео: часы просмотра нужно относить к конкретному каналу
ALTER TABLE series ADD COLUMN account_id TEXT;

-- идея принадлежит каналу: у 50 каналов одной ниши не должно быть общей темы
ALTER TABLE ideas ADD COLUMN account_id TEXT;

-- дневная история канала: рост, «когда до порога», сравнение месяца к месяцу
CREATE TABLE channel_daily (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  followers INTEGER DEFAULT 0,
  views INTEGER DEFAULT 0,
  posts INTEGER DEFAULT 0,
  revenue_cents INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, day)
);

-- конкуренты и их снимки (рост за 7/30 дней считается по разнице снимков)
CREATE TABLE competitors (
  id TEXT PRIMARY KEY, platform TEXT DEFAULT 'youtube', handle TEXT DEFAULT '',
  name TEXT DEFAULT '', niche TEXT DEFAULT '', external_id TEXT,
  followers INTEGER DEFAULT 0, avg_views INTEGER DEFAULT 0, posts_week REAL DEFAULT 0,
  last_video_at TEXT, top_videos TEXT DEFAULT '[]', notes TEXT DEFAULT '',
  analysis TEXT DEFAULT '{}', project_id TEXT, account_id TEXT,
  last_checked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ix_competitors_handle ON competitors(platform, handle);

CREATE TABLE competitor_snapshots (
  id TEXT PRIMARY KEY, competitor_id TEXT NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  day TEXT NOT NULL, followers INTEGER DEFAULT 0, views INTEGER DEFAULT 0,
  posts INTEGER DEFAULT 0, avg_views INTEGER DEFAULT 0, meta TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ix_competitor_snapshot_day ON competitor_snapshots(competitor_id, day);
```

`channel_daily` пишется идемпотентно (одна строка на канал в день) из
планировщика (`snapshotChannels()` в тике) и по запросу `POST /api/channels/snapshot`.
Миграции аддитивные: существующая база обновляется при старте (`ensureColumns`),
старые ролики сохраняют прежний вид (палитра по id эпизода, если стиль канала не задан).

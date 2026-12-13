import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import Icon, { PlatformIcon } from '../components/Icons.jsx';
import { Badge, Empty, Kpi, Progress, Segmented, useToast } from '../components/ui.jsx';
import { fmt } from '../lib/format.js';

// ─────────────────────────────────────────────────────────────────────────────
// «Россия»: где в РФ реально платят, что смотреть в трендах и как делать
// нейромультики так, чтобы площадка их засчитала.
//
// Экран намеренно не обещает ставок: VK и RUTUBE их не публикуют. Здесь только
// проверяемые условия, план от самого достижимого порога и честные
// предупреждения — «клипы не платят», «ИИ-видео могут не засчитать», «видео в
// Дзене не монетизируется».
// ─────────────────────────────────────────────────────────────────────────────

const REACH = {
  real: { label: 'ближайший порог', tone: 'success' },
  hard: { label: 'долгий путь', tone: 'warn' },
  funnel: { label: 'воронка, не доход', tone: 'muted' },
  text: { label: 'только текст', tone: 'accent' },
};

const STATUS = {
  hot: { label: 'снимай сейчас', tone: 'success' },
  rising: { label: 'тестируй', tone: 'accent' },
  steady: { label: 'в ротации', tone: 'muted' },
  cooling: { label: 'остывает', tone: 'danger' },
};

export default function Russia() {
  const toast = useToast();
  const [market, setMarket] = useState(null);
  const [ready, setReady] = useState(null);
  const [loading, setLoading] = useState(true);
  const [platform, setPlatform] = useState('rutube');

  const load = async () => {
    try {
      setMarket(await api.ruMarket());
    } catch (err) {
      toast.push({ tone: 'error', title: 'Рынок РФ не загрузился', text: err.message });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  // готовность считает сервер: у него реальные подписчики и просмотры, а не
  // то, что успела получить панель
  useEffect(() => {
    let alive = true;
    setReady(null);
    api.ruReadiness({ platform })
      .then((r) => { if (alive) setReady(r); })
      .catch(() => { if (alive) setReady(null); });
    return () => { alive = false; };
  }, [platform]);

  const steps = market?.roadmap?.steps || [];
  const trends = market?.trends || [];
  const craft = market?.craft || [];
  const programs = market?.programs || {};
  const board = market?.monetization || {};

  const vkNeed = useMemo(() => programs.vk?.followers || 1000, [programs]);
  const rutubeNeed = useMemo(() => programs.rutube?.views || 20000, [programs]);

  if (loading) return <div className="page"><div className="skeleton" style={{ height: 320 }} /></div>;

  return (
    <div className="page">
      <div className="row-between" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
        <div>
          <div className="eyebrow">Российский рынок</div>
          <h1 className="page-h1">Заработок в России</h1>
          <p className="page-sub">
            Где в РФ платят за просмотры, что сейчас работает в лентах и как делать нейромультики,
            которые не отклонит площадка.
          </p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={load}><Icon name="refresh" size={14} /> Обновить</button>
      </div>

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <Kpi label="Ближайший порог" value={fmt(rutubeNeed)} sub="просмотров — RUTUBE" icon="target" />
        <Kpi label="VK Видео" value={fmt(vkNeed)} sub="подписчиков + 30 000 минут" icon="growth" />
        <Kpi label="Трендов в радаре" value={trends.length} sub="российская лента" icon="wand" />
        <Kpi label="Шагов в плане" value={steps.length} sub="на 90 дней" icon="calendar" />
      </div>

      {/* ── Где платят ─────────────────────────────────────────────────────── */}
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div>
            <h2>Где в России реально платят</h2>
            <p>Ставки за 1000 просмотров площадки не публикуют — здесь условия, а не обещания.</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Площадка</th><th>Порог</th><th>Что платит</th><th>Главное ограничение</th></tr>
            </thead>
            <tbody>
              {(board.platforms || []).map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <PlatformIcon platform={p.id} size={16} />
                      <b>{p.label}</b>
                      <Badge tone={REACH[p.reachability]?.tone || 'muted'}>{REACH[p.reachability]?.label || p.reachability}</Badge>
                    </div>
                  </td>
                  <td className="mono">{p.threshold}</td>
                  <td>{p.pays}</td>
                  <td className="muted">{p.caveat}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="notice accent" style={{ marginTop: 12 }}>
          <Icon name="info" size={14} />
          <span>{(board.summary || [])[0]}</span>
        </div>
      </section>

      {/* ── Дорожная карта ─────────────────────────────────────────────────── */}
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div>
            <h2>План на 90 дней</h2>
            <p>От самого достижимого порога к самому дорогому. Каждый шаг привязан к условию площадки.</p>
          </div>
        </div>
        {steps.length ? (
          <div className="grid grid-2">
            {steps.map((s, i) => (
              <div className="rule-card" key={`${s.platform}-${i}`}>
                <div className="row-between">
                  <div className="row" style={{ gap: 8 }}>
                    <PlatformIcon platform={s.platform} size={16} />
                    <b>{s.title}</b>
                  </div>
                  <Badge tone="accent">неделя {s.week}</Badge>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>{s.why}</div>
                <div className="row" style={{ gap: 12, marginTop: 8 }}>
                  <span className="mono">нужно: {s.need}</span>
                  {s.have > 0 && <span className="mono">есть: {fmt(s.have)}</span>}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty icon="calendar" title="Добавьте аккаунт" text="План строится под ваши площадки — начните с RUTUBE или VK." />}
      </section>

      {/* ── Тренды ─────────────────────────────────────────────────────────── */}
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div>
            <h2>Тренды российской ленты</h2>
            <p>Не «мировые хуки», а форматы, которые работают в VK, RUTUBE и Telegram.</p>
          </div>
        </div>
        <div className="grid grid-2">
          {trends.map((t) => (
            <div className="rule-card" key={t.id}>
              <div className="row-between">
                <div className="row" style={{ gap: 8 }}>
                  <b>{t.label}</b>
                  <Badge tone={STATUS[t.status]?.tone || 'muted'}>{STATUS[t.status]?.label || t.status}</Badge>
                </div>
                <div className="row" style={{ gap: 4 }}>
                  {(t.platforms || []).slice(0, 4).map((p) => <PlatformIcon key={p} platform={p} size={14} />)}
                </div>
              </div>
              <div className="muted" style={{ marginTop: 6 }}>{t.why}</div>
              <div className="mono" style={{ marginTop: 8 }}>«{t.hook}»</div>
              {t.note && <div className="card-sub" style={{ marginTop: 6 }}>{t.note}</div>}
            </div>
          ))}
        </div>
      </section>

      {/* ── Мультики ───────────────────────────────────────────────────────── */}
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div>
            <h2>Нейромультики: что делает мультик мультиком</h2>
            <p>Шесть правил, без которых серия превращается в слайдшоу из картинок.</p>
          </div>
          <a className="btn btn-sm btn-ghost" href="#/create/series"><Icon name="film" size={14} /> К сериалам</a>
        </div>
        <div className="grid grid-2">
          {craft.map((c) => (
            <div className="rule-card" key={c.key}>
              <b>{c.title}</b>
              <div className="muted" style={{ marginTop: 6 }}>{c.why}</div>
            </div>
          ))}
        </div>
        <div className="notice warn" style={{ marginTop: 12 }}>
          <Icon name="shield" size={14} />
          <span>
            VK вправе не засчитывать видео, созданное целиком с помощью ИИ. Поэтому финальный монтаж,
            голос и правки должны быть авторскими — Pulse помечает кадры и напоминает об этом на каждом шаге.
          </span>
        </div>
      </section>

      {/* ── Готовность канала ──────────────────────────────────────────────── */}
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Готов ли мой канал к деньгам</h2>
            <p>Чек-лист по условиям площадки: что уже выполнено, а что закрывать первым.</p>
          </div>
          <Segmented
            value={platform}
            onChange={setPlatform}
            options={[
              { value: 'rutube', label: 'RUTUBE' },
              { value: 'vk_video', label: 'VK Видео' },
              { value: 'vk_clips', label: 'Клипы' },
            ]}
          />
        </div>
        {ready ? (
          <>
            <div className="row" style={{ gap: 10, marginBottom: 12 }}>
              <Progress value={Math.round((ready.passed / Math.max(1, ready.total)) * 100)} />
              <span className="mono">{ready.passed}/{ready.total}</span>
            </div>
            <div className="grid grid-2">
              {ready.items.map((it) => (
                <div className="rule-card" key={it.key}>
                  <div className="row-between">
                    <div className="row" style={{ gap: 8 }}>
                      <Icon name={it.ok ? 'check' : 'info'} size={14} />
                      <b>{it.label}</b>
                    </div>
                    <Badge tone={it.ok ? 'success' : 'warn'}>{it.ok ? 'выполнено' : 'нужно'}</Badge>
                  </div>
                  <div className="muted" style={{ marginTop: 6 }}>{it.hint}</div>
                </div>
              ))}
            </div>
            <div className="notice" style={{ marginTop: 12 }}>
              <Icon name="info" size={14} />
              <span>{ready.verdict}</span>
            </div>
          </>
        ) : <div className="empty-inline">Нет данных по площадке — проверьте, что аккаунт добавлен.</div>}
      </section>
    </div>
  );
}

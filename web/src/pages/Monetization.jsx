import React, { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useApp } from '../App.jsx';
import Icon, { PlatformIcon } from '../components/Icons.jsx';
import { Badge, Empty, Kpi, Progress, useToast } from '../components/ui.jsx';
import { dateShort, fmt } from '../lib/format.js';

// Монетизация: прогресс каждого канала к порогам площадок.
//
// Цифры порогов — из правил 2026 года. Главное, что здесь видно и чего нет
// ни в одной «мотивационной» таблице: с 1 февраля 2027 требования для новых
// заявок в YouTube удваиваются (8 000 часов или 20 млн просмотров Shorts),
// поэтому дедлайн — это не абстракция, а расчёт.

const STAGE = {
  ads: { label: 'YPP включён', tone: 'success' },
  ready_ads: { label: 'готов к заявке', tone: 'success' },
  fan: { label: 'нижний уровень', tone: 'accent' },
  ready_fan: { label: 'готов к нижнему', tone: 'accent' },
  subscriptions: { label: 'подписки доступны', tone: 'success' },
  gifts: { label: 'подарки доступны', tone: 'accent' },
  building: { label: 'строим', tone: 'muted' },
};

export default function Monetization() {
  const { data } = useApp();
  const toast = useToast();
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = async () => {
    try {
      setRes(await api.monetization());
    } catch (err) {
      toast.push({ tone: 'error', title: 'Монетизация не загрузилась', text: err.message });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const setTier = async (accountId, tier) => {
    setBusy(accountId);
    try {
      await api.updateChannel(accountId, { ypp_tier: tier });
      toast.push({ tone: 'success', title: 'Статус сохранён', text: tier === 'ads' ? 'Канал считается монетизированным' : tier === 'fan' ? 'Открыт нижний уровень' : 'Снова в статусе «до монетизации»' });
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не сохранилось', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const rules = res?.rules || {};
  const summary = res?.summary || {};
  const accounts = res?.accounts?.length ? res.accounts : (data.accounts || []).map((a) => ({ account: a, ladder: null }));
  const yt = rules.adsBefore || rules.ads || {};

  return (
    <div className="page">
      <div className="grid grid-4" style={{ marginBottom: 14 }}>
        <Kpi label="Каналов" value={fmt(summary.total ?? accounts.length)} sub={`${summary.youtube || 0} YouTube · ${summary.instagram || 0} Instagram`} icon="at" />
        <Kpi label="Монетизация открыта" value={fmt(summary.monetized || 0)} sub="каналов с доступом к деньгам" icon="target" />
        <Kpi label="Ближайший порог" value={summary.nearest ? `~${summary.nearest.etaDays} дн.` : '—'} sub={summary.nearest ? `@${summary.nearest.handle} к ${dateShort(summary.nearest.etaDate)}` : 'нет данных о темпе'} icon="zap" />
        <Kpi label="Порог YPP" value={`${fmt(yt.watchHours || 4000)} ч`} sub={`или ${fmt(yt.shortsViews || 10000000)} Shorts · ₽0 вложений`} icon="shield" />
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <div>
            <h2>Правила, по которым считаем</h2>
            <p>{rules.note}</p>
          </div>
          <Badge tone={rules.pastDeadline ? 'warn' : 'accent'}>дедлайн {dateShort(rules.deadline)}</Badge>
        </div>
        <div className="grid grid-2" style={{ gap: 14 }}>
          <div className="rule-card">
            <div className="row" style={{ gap: 8 }}><PlatformIcon platform="youtube" size={15} /><strong>YouTube Partner Program</strong></div>
            <ul className="clean-list">
              <li>1 000 подписчиков и 4 000 часов просмотра за 365 дней;</li>
              <li>или 1 000 подписчиков и 10 млн просмотров Shorts за 90 дней;</li>
              <li>нижний уровень: 500 подписчиков и (3 000 часов или 3 млн Shorts) + 3 публичных загрузки;</li>
              <li>с 01.02.2027 для новых заявок: 8 000 часов или 20 млн Shorts. Кто успел подать раньше — по старым порогам;</li>
              <li>выплаты за Shorts — при ≥10 млн просмотров Shorts за 90 дней; деление пула 55 / 45 в пользу длинных видео;</li>
              <li>активность: 1 000 часов, или 1 млн Shorts за 90 дней, или 2 длинных / 5 Shorts за 90 дней.</li>
            </ul>
          </div>
          <div className="rule-card">
            <div className="row" style={{ gap: 8 }}><PlatformIcon platform="reels" size={15} /><strong>Instagram</strong></div>
            <ul className="clean-list">
              <li>подарки на Reels: 500 подписчиков, 18+, профессиональный аккаунт, $0.01 за Star, выплата ~21-го;</li>
              <li>Creator Marketplace: 1 000 подписчиков — бренды и коллаборации;</li>
              <li>подписки: 10 000 подписчиков;</li>
              <li>бонусы за Reels — только по приглашению (США, Корея), ≥5 млн просмотров за 3 месяца;</li>
              <li>платы за просмотры Reels нет — доход идёт подарками, подписками и брендами.</li>
            </ul>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="card"><div className="muted">Считаем пороги…</div></div>
      ) : !accounts.length ? (
        <Empty icon="target" title="Нет каналов" text="Добавьте каналы — и здесь появится путь каждого из них к первым деньгам." action={<a className="btn btn-primary" href="#/channels/accounts">Добавить канал</a>} />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          {accounts.map(({ account, ladder }) => {
            const stage = STAGE[ladder?.stage] || STAGE.building;
            const row = ladder?.progress || [];
            return (
              <div key={account.id} className="card">
                <div className="comp-head">
                  <div className="channel-avatar" style={{ background: `linear-gradient(135deg, hsl(${account.avatar_hue || 270} 70% 58%), hsl(${(account.avatar_hue || 270) + 40} 68% 38%))` }}>
                    <PlatformIcon platform={account.platform} size={14} />
                  </div>
                  <div className="channel-id">
                    <div className="channel-name">@{account.handle}</div>
                    <div className="channel-topic">
                      {fmt(account.followers || ladder?.followerCount || 0)} подписчиков
                      {ladder?.views90 ? ` · ${fmt(ladder.views90)} просмотров за 90 дней` : ''}
                      {ladder?.etaDate ? ` · порог ~${dateShort(ladder.etaDate)}` : ''}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                    <Badge tone={stage.tone}>{stage.label}</Badge>
                    <select
                      className="select"
                      style={{ maxWidth: 210 }}
                      value={account.ypp_tier || ''}
                      disabled={busy === account.id}
                      onChange={(e) => setTier(account.id, e.target.value)}
                    >
                      <option value="">не подключено</option>
                      <option value="fan">нижний уровень</option>
                      <option value="ads">реклама (YPP)</option>
                    </select>
                    <a className="btn btn-sm btn-ghost" href="#/channels/desk">Профиль</a>
                  </div>
                </div>

                {row.length ? (
                  <div className="ladder-grid">
                    {row.map((p) => (
                      <div key={p.key} className="ladder-row">
                        <div className="row-between">
                          <span>{p.label} {p.done ? <Badge tone="success">есть</Badge> : null}</span>
                          <span className="muted">{fmt(p.have)} / {fmt(p.need)} {p.unit}</span>
                        </div>
                        <Progress value={p.pct} />
                        {p.etaDays != null && !p.done ? <span className="field-hint">при текущем темпе ~{p.etaDays} дн.</span> : null}
                      </div>
                    ))}
                  </div>
                ) : <p className="muted small-text">Нет подключённого канала: подключите аккаунт, чтобы считались просмотры и часы.</p>}

                {(ladder?.notes || []).map((n) => <p key={n} className="muted small-text" style={{ marginTop: 6 }}>· {n}</p>)}
                {ladder?.revenueNote ? <p className="muted small-text">· {ladder.revenueNote}</p> : null}
              </div>
            );
          })}
        </div>
      )}

      <div className="notice" style={{ marginTop: 14 }}>
        <Icon name="info" size={14} />
        <span>
          Цифры считаются по собственным данным: просмотры Shorts — из публикаций канала за 90 дней, часы — из длинных видео сериалов.
          Сторонние сервиcы аналитики не нужны и не платятся. Статус в программе вы отмечаете сами — это факт, который знает только владелец.
        </span>
      </div>
    </div>
  );
}

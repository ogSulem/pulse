import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import Icon, { PlatformIcon } from '../components/Icons.jsx';
import { Badge, Drawer, Empty, Field, Kpi, Progress, Segmented, Sparkline, useToast } from '../components/ui.jsx';
import { dateShort, fmt, money, relative } from '../lib/format.js';

// Пульт каналов: то, ради чего открывают YouTube Studio каждый день.
//
// Один экран отвечает на четыре вопроса владельца портфеля из 50 каналов:
//   1) где я сейчас — просмотры, подписчики, тренд к прошлому месяцу;
//   2) какой канал требует внимания — здоровье, темп, «сколько дней тишины»;
//   3) сколько осталось до денег — прогресс к порогам монетизации;
//   4) что делать сейчас — конкретное действие, а не «всё в порядке».

const STAGES = {
  ads: { label: 'YPP включён', tone: 'success' },
  ready_ads: { label: 'готов к YPP', tone: 'success' },
  fan: { label: 'нижний уровень', tone: 'accent' },
  ready_fan: { label: 'готов к нижнему', tone: 'accent' },
  subscriptions: { label: 'подписки доступны', tone: 'success' },
  rewards: { label: 'Creator Rewards', tone: 'success' },
  building: { label: 'до монетизации', tone: 'muted' },
};

const HEALTH = {
  healthy: { label: 'в норме', tone: 'success' },
  attention: { label: 'внимание', tone: 'warn' },
  risk: { label: 'риск', tone: 'danger' },
  blocked: { label: 'блокировка', tone: 'danger' },
};

const SORTS = [
  { value: 'views', label: 'Просмотры' },
  { value: 'followers', label: 'Подписчики' },
  { value: 'growth', label: 'Рост' },
  { value: 'money', label: 'Ближе к деньгам' },
  { value: 'revenue', label: 'Деньги' },
  { value: 'name', label: 'Имя' },
];

const avatarStyle = (hue) => ({
  background: `linear-gradient(135deg, hsl(${hue || 270} 70% 58%), hsl(${(hue || 270) + 40} 68% 38%))`,
});

function ChannelCard({ item, onOpen }) {
  const stage = STAGES[item.monetization?.stage] || STAGES.building;
  const health = HEALTH[item.health?.status] || HEALTH.healthy;
  const gap = (item.monetization?.progress || []).filter((p) => !p.done).sort((a, b) => b.pct - a.pct)[0];
  const palette = item.style?.preset && item.style.preset.startsWith('palette') ? '' : item.style?.preset;
  return (
    <button type="button" className="channel-card" onClick={() => onOpen(item.id)}>
      <div className="channel-card-top">
        <div className="channel-avatar" style={avatarStyle(item.avatarHue)}>
          <PlatformIcon platform={item.platform} size={14} />
        </div>
        <div className="channel-id">
          <div className="channel-name">@{item.handle}</div>
          <div className="channel-topic">{item.topic || item.displayName || 'тема не задана'}</div>
        </div>
        <Badge tone={health.tone} dot>{health.label}</Badge>
      </div>

      <div className="channel-metrics">
        <div>
          <span className="metric-label">Просмотры 30 дн</span>
          <span className="metric-value">{fmt(item.views30)}</span>
        </div>
        <div>
          <span className="metric-label">Подписчики</span>
          <span className="metric-value">
            {fmt(item.followers)}
            {item.followers30 ? <small className={item.followers30 > 0 ? 'up' : 'down'}> {item.followers30 > 0 ? '+' : ''}{fmt(item.followers30)}</small> : null}
          </span>
        </div>
        <div>
          <span className="metric-label">Роликов</span>
          <span className="metric-value">{fmt(item.posts30)}<small> / {item.planPosts30}</small></span>
        </div>
      </div>

      <div className="channel-money">
        <div className="row-between">
          <span className="metric-label">{gap ? gap.label : (item.monetization?.next ? 'следующий порог' : 'монетизация')}</span>
          <Badge tone={stage.tone}>{stage.label}</Badge>
        </div>
        <Progress value={gap?.pct || (item.monetization?.stage === 'ads' ? 100 : 0)} />
        <div className="row-between channel-money-foot">
          <span className="muted">{gap ? `${fmt(gap.have)} из ${fmt(gap.need)} · ${Math.round(gap.pct)}%` : (item.monetization?.etaDate ? `к ${dateShort(item.monetization.etaDate)}` : 'пороги пройдены')}</span>
          {item.monetization?.etaDays != null && <span className="muted">~{item.monetization.etaDays} дн.</span>}
        </div>
      </div>

      <div className="channel-foot">
        <span className="channel-action">
          <Icon name="zap" size={11} /> {item.nextAction?.label || '—'}
        </span>
        <span className="channel-chips">
          {item.voice?.id && <span className="mini-chip" title={item.voice.label}>{item.voice.gender === 'f' ? '♀' : '♂'} {item.voice.id.replace(/^ru-|^en-/, '')}</span>}
          {palette && <span className="mini-chip style" title={`палитра ${item.style.palette}`}>{palette}</span>}
          {item.inWork > 0 && <span className="mini-chip">{item.inWork} в работе</span>}
          {/* режим ведения: у 50 каналов он разный, и это видно без открытия досье */}
          {item.control && item.control !== 'auto' && (
            <span className="mini-chip" title={`контроль: ${item.controlLabel}`}>
              <Icon name="shield" size={9} /> {item.control === 'steps' ? 'пошагово' : item.control === 'manual' ? 'вручную' : 'проверка'}
            </span>
          )}
        </span>
      </div>
    </button>
  );
}

export default function Desk() {
  const toast = useToast();
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState('');
  const [sort, setSort] = useState('views');
  const [openId, setOpenId] = useState(null);
  const [dossier, setDossier] = useState(null);
  const [dossierBusy, setDossierBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(null);
  const [ideasBusy, setIdeasBusy] = useState(false);
  const audioRef = useRef(null);

  const load = async () => {
    try {
      const out = await api.channels({ q, platform, sort });
      setRes(out);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Пульт не загрузился', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [q, platform, sort]);

  const openChannel = async (id) => {
    setOpenId(id);
    setDossierBusy(true);
    setDossier(null);
    setForm(null);
    try {
      const out = await api.channel(id, { days: 30 });
      setDossier(out);
      setForm({
        voice: out.profile.voice?.id || '',
        style: out.profile.style,
        goal_subscribers: out.profile.goals?.subscribers || 0,
        goal_views_month: out.profile.goals?.viewsMonth || 0,
        ypp_tier: out.profile.ypp?.tier || '',
        strikes: out.profile.ypp?.strikes || 0,
        topic: out.profile.topic || '',
        control_mode: out.profile.control || '',
        persona: out.profile.persona || {},
      });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Досье не открылось', text: err.message });
    } finally {
      setDossierBusy(false);
    }
  };

  const close = () => {
    setOpenId(null);
    setDossier(null);
    setForm(null);
    if (audioRef.current) { try { audioRef.current.revoke(); } catch { /* уже */ } audioRef.current = null; }
  };

  const save = async () => {
    if (!openId || !form) return;
    setSaving(true);
    try {
      await api.updateChannel(openId, form);
      toast.push({ tone: 'success', title: 'Канал настроен', text: 'Голос и стиль применятся к следующим роликам' });
      await Promise.all([load(), openChannel(openId)]);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не сохранилось', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const preview = async () => {
    if (!form?.voice) return;
    try {
      if (audioRef.current) { try { audioRef.current.revoke(); } catch { /* уже */ } }
      const out = await api.voicePreview(form.voice, form.style?.rate || 0);
      audioRef.current = out;
      const audio = new Audio(out.url);
      audio.play().catch(() => toast.push({ tone: 'warn', title: 'Браузер заблокировал звук', text: 'Нажмите ещё раз — теперь по клику' }));
    } catch (err) {
      toast.push({ tone: 'warn', title: 'Предпрослушивание недоступно', text: err.message });
    }
  };

  const generateIdeas = async () => {
    if (!openId) return;
    setIdeasBusy(true);
    try {
      const out = await api.channelIdeas(openId, 6);
      toast.push({ tone: 'success', title: 'Идеи добавлены', text: `Для канала: ${out.created.length}` });
      await openChannel(openId);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Идеи не создались', text: err.message });
    } finally {
      setIdeasBusy(false);
    }
  };

  const totals = res?.totals;
  const platforms = useMemo(() => ([
    { value: '', label: 'Все' },
    ...((res?.byPlatform || []).map((p) => ({ value: p.platform, label: `${p.platform} · ${p.accounts}` }))),
  ]), [res]);

  return (
    <div className="page">
      <div className="grid grid-4" style={{ marginBottom: 14 }}>
        <Kpi label="Каналов" value={fmt(totals?.accounts || 0)} sub={`${res?.byPlatform?.length || 0} площадок`} icon="at" />
        <Kpi label="Просмотры 30 дн" value={fmt(totals?.views30 || 0)} trend={totals?.trend ?? null} icon="chart" />
        <Kpi label="В конвейере" value={fmt(totals?.inWork || 0)} sub="роликов в работе" icon="film" />
        <Kpi label="Монетизация открыта" value={`${totals?.monetized || 0} / ${totals?.accounts || 0}`} sub={totals?.ready ? `${totals.ready} готовы к заявке` : 'каналов с деньгами'} icon="target" />
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="desk-toolbar">
          <div className="input-group" style={{ flex: 1, minWidth: 200 }}>
            <input className="input" placeholder="Поиск: @handle, имя или тема" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="select" value={sort} onChange={(e) => setSort(e.target.value)} style={{ maxWidth: 190 }}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <Segmented options={platforms} value={platform} onChange={setPlatform} size="sm" />
        </div>
        {res && (
          <div className="desk-summary">
            <span>{res.shown} из {res.total} каналов</span>
            <span>·</span>
            <span>{fmt(totals?.followers || 0)} подписчиков</span>
            <span>·</span>
            <span>{fmt(totals?.posts30 || 0)} публикаций за 30 дней</span>
            <span>·</span>
            <span>{money(totals?.revenue30 || 0)} за 30 дней <em className="muted">(оценка)</em></span>
            {totals?.attention ? <><span>·</span><span className="warn-text">{totals.attention} требуют внимания</span></> : null}
          </div>
        )}
      </div>

      {loading ? (
        <div className="card"><div className="muted">Считаем каналы…</div></div>
      ) : !res?.accounts?.length ? (
        <Empty
          icon="at"
          title="Каналов пока нет"
          text="Добавьте первый канал в разделе «Аккаунты» — после этого здесь появятся цифры, голос и путь к монетизации."
          action={<a className="btn btn-primary" href="#/channels/accounts">Перейти к аккаунтам</a>}
        />
      ) : (
        <div className="desk-grid">
          {res.accounts.map((item) => <ChannelCard key={item.id} item={item} onOpen={openChannel} />)}
        </div>
      )}

      <Drawer
        open={Boolean(openId)}
        onClose={close}
        title={dossier ? `@${dossier.profile.handle}` : 'Канал'}
        subtitle={dossier ? `${dossier.profile.displayName} · ${dossier.profile.platform}` : 'Загружаем досье…'}
        actions={dossier ? <button className="btn btn-sm" onClick={() => openChannel(openId)}>Обновить</button> : null}
      >
        {dossierBusy || !dossier || !form ? (
          <div className="muted">Считаем…</div>
        ) : (
          <div className="col" style={{ gap: 16 }}>
            <div className="dossier-kpis">
              <div><span className="metric-label">Просмотры 30 дн</span><strong>{fmt(dossier.monetization?.views30 || 0)}</strong></div>
              <div><span className="metric-label">Подписчики</span><strong>{fmt(dossier.profile.followers)}</strong></div>
              <div><span className="metric-label">Деньги 30 дн</span><strong>{money(dossier.revenue.rub)}</strong><small className="muted"> {dossier.revenue.note}</small></div>
            </div>

            {dossier.history?.length > 1 && (
              <div className="card flat pad-lg">
                <div className="card-title"><h3>История подписчиков</h3><span className="sub">{dossier.history.length} дн.</span></div>
                <Sparkline values={dossier.history.map((h) => h.followers)} />
              </div>
            )}

            <section>
              <div className="section-title"><h3>Контроль генерации</h3></div>
              <p className="muted small-text">
                Сколько решений канала вы берёте на себя. Режим действует на все новые ролики канала;
                отдельный ролик можно перевести в другой режим в его карточке.
              </p>
              <Segmented
                size="sm"
                value={form.control_mode || ''}
                onChange={(control_mode) => setForm({ ...form, control_mode })}
                options={[
                  { value: '', label: 'как в настройках' },
                  { value: 'auto', label: 'без контроля' },
                  { value: 'review', label: 'проверка' },
                  { value: 'steps', label: 'пошагово' },
                  { value: 'manual', label: 'вручную' },
                ]}
              />
              <p className="field-hint">
                {form.control_mode === 'auto' && 'Идея → сценарий → озвучка → монтаж → публикация идут сами. Останавливают только страховки: правила площадки, риск, вирусный скор.'}
                {form.control_mode === 'review' && 'Ролик собирается сам и ждёт вашего «опубликовать». Это разумный режим для нового канала и спорных тем.'}
                {form.control_mode === 'steps' && 'Остановка после сценария и после озвучки: можно переписать текст или сменить голос до того, как потрачено время на монтаж.'}
                {form.control_mode === 'manual' && 'Ни один шаг не начинается без команды. Для ручной работы и обучения собственного стиля.'}
                {!form.control_mode && 'Наследует режим проекта, затем глобальную настройку в разделе «Настройки».'}
              </p>
            </section>

            <section>
              <div className="section-title"><h3>Характер канала</h3></div>
              <p className="muted small-text">
                Персона уходит в каждый запрос к модели: тон, обращение, фирменная фраза и запреты.
                Два канала одного бренда с разными персонами не выдают одинаковые тексты.
              </p>
              <div className="row" style={{ marginTop: 4, gap: 10, flexWrap: 'wrap' }}>
                <Field label="Тон" hint="например: ироничный эксперт, спокойный документалист">
                  <input className="input" value={form.persona?.tone || ''} placeholder="спокойный, по делу"
                    onChange={(e) => setForm({ ...form, persona: { ...(form.persona || {}), tone: e.target.value } })} />
                </Field>
                <Field label="Обращение">
                  <select className="select" value={form.persona?.address || ''}
                    onChange={(e) => setForm({ ...form, persona: { ...(form.persona || {}), address: e.target.value } })}>
                    <option value="">как получится</option>
                    <option value="ты">на «ты»</option>
                    <option value="вы">на «вы»</option>
                    <option value="без обращения">без обращения</option>
                  </select>
                </Field>
              </div>
              <div className="row" style={{ marginTop: 10, gap: 10, flexWrap: 'wrap' }}>
                <Field label="Фирменная фраза" hint="подпись канала в концовке ролика">
                  <input className="input" value={form.persona?.signature || ''} placeholder="«Проверяем на себе»"
                    onChange={(e) => setForm({ ...form, persona: { ...(form.persona || {}), signature: e.target.value } })} />
                </Field>
                <Field label="Чего избегать" hint="темы, слова, приёмы">
                  <input className="input" value={form.persona?.avoid || ''} placeholder="политика, чернуха, кликбейт"
                    onChange={(e) => setForm({ ...form, persona: { ...(form.persona || {}), avoid: e.target.value } })} />
                </Field>
              </div>
            </section>

            <section>
              <div className="section-title"><h3>Голос канала</h3></div>
              <p className="muted small-text">Свой нейроголос на каждый канал — бесплатно, без ключей. Зритель узнаёт канал по звуку.</p>
              <Field label="Голос" hint="Прослушайте и сохраните: применятся и озвучка, и темп речи">
                <div className="input-group">
                  <select className="select" value={form.voice || ''} onChange={(e) => setForm({ ...form, voice: e.target.value })}>
                    <option value="">голос по умолчанию</option>
                    {dossier.voices.map((v) => (
                      <option key={v.id} value={v.id}>{v.label} · {v.mood}</option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-sm" onClick={preview}><Icon name="play" size={12} /> Послушать</button>
                </div>
              </Field>
              <Field label="Темп речи">
                <Segmented
                  size="sm"
                  value={form.style?.pace || 'normal'}
                  onChange={(pace) => setForm({ ...form, style: { ...(form.style || {}), pace } })}
                  options={[{ value: 'slow', label: 'медленно' }, { value: 'calm', label: 'спокойно' }, { value: 'normal', label: 'обычно' }, { value: 'brisk', label: 'бодро' }, { value: 'fast', label: 'быстро' }]}
                />
              </Field>
            </section>

            <section>
              <div className="section-title"><h3>Стиль канала</h3></div>
              <p className="muted small-text">Палитра рендера закрепляется за каналом: лента из 50 каналов должна различаться с первого кадра.</p>
              <div className="palette-row">
                {dossier.styles.presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`palette-dot ${form.style?.preset === p.id ? 'active' : ''}`}
                    title={p.label}
                    style={{ background: p.colors.length > 1 ? `linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]})` : undefined }}
                    onClick={() => setForm({ ...form, style: { ...(form.style || {}), preset: p.id, palette: p.palette } })}
                  />
                ))}
              </div>
              <div className="row" style={{ marginTop: 10, gap: 10, flexWrap: 'wrap' }}>
                <Field label="Тема канала"><input className="input" value={form.topic || ''} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="о чём канал" /></Field>
                <Field label="Цель: подписчики"><input className="input" type="number" min="0" value={form.goal_subscribers} onChange={(e) => setForm({ ...form, goal_subscribers: Number(e.target.value) })} /></Field>
                <Field label="Цель: просмотры/мес"><input className="input" type="number" min="0" value={form.goal_views_month} onChange={(e) => setForm({ ...form, goal_views_month: Number(e.target.value) })} /></Field>
              </div>
              <div className="row" style={{ marginTop: 10, gap: 10, flexWrap: 'wrap' }}>
                <Field label="Статус в программе" hint="Факт, который знает только владелец">
                  <select className="select" value={form.ypp_tier} onChange={(e) => setForm({ ...form, ypp_tier: e.target.value })}>
                    <option value="">не подключено</option>
                    <option value="fan">нижний уровень (членства, Super Chat)</option>
                    <option value="ads">YPP: реклама включена</option>
                  </select>
                </Field>
                <Field label="Страйки"><input className="input" type="number" min="0" max="3" value={form.strikes} onChange={(e) => setForm({ ...form, strikes: Number(e.target.value) })} /></Field>
              </div>
              <button className="btn btn-primary" style={{ marginTop: 12 }} disabled={saving} onClick={save}>
                {saving ? 'Сохраняем…' : 'Сохранить профиль канала'}
              </button>
            </section>

            <section>
              <div className="section-title"><h3>Путь к деньгам</h3><Badge tone={STAGES[dossier.monetization?.stage]?.tone || 'muted'}>{STAGES[dossier.monetization?.stage]?.label || '—'}</Badge></div>
              <div className="col" style={{ gap: 10 }}>
                {(dossier.monetization?.progress || []).map((p) => (
                  <div key={p.key} className="ladder-row">
                    <div className="row-between">
                      <span>{p.label} {p.done ? <Badge tone="success">пройдено</Badge> : null}</span>
                      <span className="muted">{fmt(p.have)} / {fmt(p.need)} {p.unit}</span>
                    </div>
                    <Progress value={p.pct} />
                    {p.hint && <span className="field-hint">{p.hint}</span>}
                  </div>
                ))}
              </div>
              {dossier.monetization?.etaDate && (
                <p className="muted small-text" style={{ marginTop: 8 }}>
                  При текущем темпе порог будет пройден примерно {dateShort(dossier.monetization.etaDate)} (~{dossier.monetization.etaDays} дн.).
                </p>
              )}
              {(dossier.monetization?.notes || []).map((n) => <p key={n} className="muted small-text">· {n}</p>)}
            </section>

            <section>
              <div className="section-title"><h3>Что сделать</h3></div>
              <ul className="clean-list">
                {dossier.actions.map((a) => <li key={a.key}>{a.label}</li>)}
              </ul>
            </section>

            <section>
              <div className="section-title"><h3>Оригинальность</h3><Badge tone={dossier.originality.avg == null ? 'muted' : dossier.originality.avg < 25 ? 'success' : dossier.originality.avg < 50 ? 'warn' : 'danger'}>
                {dossier.originality.avg == null ? 'нет данных' : `${dossier.originality.avg}% сходства`}
              </Badge></div>
              <p className="muted small-text">{dossier.originality.verdict}</p>
              {dossier.originality.worst?.filter((w) => w.score >= 50).map((w) => (
                <p key={w.id} className="muted small-text">· «{w.title}» — {w.score}% · {w.advice}</p>
              ))}
            </section>

            <section>
              <div className="section-title"><h3>Идеи канала</h3><button className="btn btn-sm" disabled={ideasBusy} onClick={generateIdeas}>{ideasBusy ? 'Генерируем…' : 'Добавить 6 идей'}</button></div>
              {dossier.ideas.length ? (
                <ul className="clean-list">{dossier.ideas.map((i) => <li key={i.id}><strong>{i.title}</strong> <span className="muted">· {i.format}</span></li>)}</ul>
              ) : <p className="muted small-text">Пусто: у канала нет неиспользованных идей.</p>}
            </section>

            <section>
              <div className="section-title"><h3>Последние публикации</h3></div>
              {dossier.posts.length ? (
                <div className="col" style={{ gap: 6 }}>
                  {dossier.posts.slice(0, 8).map((p) => (
                    <div key={p.id} className="row-between pub-row">
                      <span className="pub-title">{p.title || p.episode_title || 'без названия'}</span>
                      <span className="muted">{fmt(p.views)} · {p.status === 'published' ? relative(p.published_at) : 'запланирован'}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="muted small-text">Публикаций ещё не было.</p>}
            </section>

            <section>
              <div className="section-title"><h3>Конкуренты</h3><a className="btn btn-sm" href="#/channels/competitors">Все конкуренты</a></div>
              {dossier.competitors.length ? (
                <div className="col" style={{ gap: 6 }}>
                  {dossier.competitors.map((c) => (
                    <div key={c.id} className="row-between pub-row">
                      <span className="pub-title">{c.name || c.handle}</span>
                      <span className="muted">{fmt(c.followers)} подписчиков · {fmt(c.avg_views)} в среднем</span>
                    </div>
                  ))}
                </div>
              ) : <p className="muted small-text">Добавьте 3–5 конкурентов — появится разбор ниши и идеи с другим углом.</p>}
            </section>

            <p className="muted small-text">
              Голос, стиль и цели хранятся в профиле канала и применяются автоматически: озвучка берёт голос канала, рендер — его палитру.
            </p>
          </div>
        )}
      </Drawer>
    </div>
  );
}

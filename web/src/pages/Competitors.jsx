import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { useApp } from '../App.jsx';
import Icon, { PlatformIcon } from '../components/Icons.jsx';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../components/ui.jsx';
import { dateShort, fmt, relative } from '../lib/format.js';

// Конкуренты и «лучшие решения» ниши.
//
// Правило, встроенное в экран: разбор нужен не для копирования, а чтобы найти
// свободный угол. Копия чужого ролика — reused content, канал за это теряет
// монетизацию целиком. Поэтому из разбора берутся форматы и пробелы, а идеи
// предлагаются с другим углом и сразу проверяются на дубли.

const blank = { url: '', platform: 'youtube', niche: '', account_id: '', followers: '', avgViews: '', notes: '' };

export default function Competitors() {
  const { data } = useApp();
  const toast = useToast();
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState('');
  const [openId, setOpenId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [editing, setEditing] = useState(null);
  const [keyForm, setKeyForm] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);

  const load = async () => {
    try {
      setRes(await api.competitorsDigest());
    } catch (err) {
      toast.push({ tone: 'error', title: 'Конкуренты не загрузились', text: err.message });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const accounts = data.accounts || [];
  const accountName = (id) => accounts.find((a) => a.id === id)?.handle || null;

  const add = async () => {
    if (!form.url.trim()) return toast.push({ tone: 'warn', title: 'Нужна ссылка или @handle' });
    setBusy('add');
    try {
      const out = await api.addCompetitor({
        url: form.url.trim(),
        platform: form.platform,
        niche: form.niche,
        accountId: form.account_id || null,
        followers: form.followers ? Number(form.followers) : undefined,
        avgViews: form.avgViews ? Number(form.avgViews) : undefined,
        notes: form.notes,
      });
      toast.push({
        tone: out.warning ? 'warn' : 'success',
        title: out.exists ? 'Этот канал уже добавлен' : 'Конкурент добавлен',
        text: out.warning || undefined,
      });
      setAdding(false);
      setForm(blank);
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не добавился', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const act = async (id, action) => {
    setBusy(`${action}:${id}`);
    try {
      if (action === 'refresh') {
        const out = await api.refreshCompetitor(id);
        toast.push({ tone: out.ok ? 'success' : 'warn', title: out.ok ? 'Цифры обновлены' : 'Обновить не вышло', text: out.message || undefined });
      }
      if (action === 'analyze') {
        const out = await api.analyzeCompetitor(id, true);
        toast.push({ tone: 'success', title: out.ai ? 'Разбор от ИИ готов' : 'Разбор по цифрам готов', text: out.ai ? undefined : 'Подключите бесплатный ключ ИИ — добавится разбор форматов и идеи.' });
        setOpenId(id);
      }
      if (action === 'ideas') {
        const out = await api.competitorIdeas(id, 5);
        toast.push({
          tone: out.created?.length ? 'success' : 'warn',
          title: out.created?.length ? `В библиотеку добавлено идей: ${out.created.length}` : 'Новых идей нет',
          text: out.skipped ? `Похожих пропущено: ${out.skipped}` : (out.message || undefined),
        });
      }
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не получилось', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    try {
      await api.deleteCompetitor(confirmDelete.id);
      toast.push({ tone: 'success', title: 'Удалён' });
      setConfirmDelete(null);
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не удалился', text: err.message });
    }
  };

  const saveManual = async () => {
    try {
      await api.updateCompetitor(editing.id, {
        followers: Number(editing.followers) || 0,
        avgViews: Number(editing.avg_views) || 0,
        postsWeek: Number(editing.posts_week) || 0,
        notes: editing.notes,
        niche: editing.niche,
        name: editing.name,
      });
      toast.push({ tone: 'success', title: 'Цифры сохранены' });
      setEditing(null);
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Не сохранилось', text: err.message });
    }
  };

  const saveKey = async () => {
    try {
      await api.saveYoutubeKey(keyForm.trim());
      toast.push({ tone: 'success', title: keyForm.trim() ? 'Ключ сохранён' : 'Ключ удалён', text: 'Цифры конкурентов теперь обновляются сами' });
      setKeyOpen(false);
      setKeyForm('');
      await load();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Ключ не сохранился', text: err.message });
    }
  };

  const items = res?.items || [];
  const apiState = res?.api || { configured: false };
  const topFormats = useMemo(() => (res?.formats || []).slice(0, 6), [res]);

  return (
    <div className="page">
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <div>
            <h2>Конкуренты и лучшие решения</h2>
            <p>Разбор чужого канала — чтобы найти свободный угол, а не повторить ролик. Копия = reused content и потеря монетизации.</p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-sm" onClick={() => setKeyOpen(true)}><Icon name="key" size={12} /> {apiState.configured ? 'Ключ API' : 'Подключить API'}</button>
            <button className="btn btn-primary btn-sm" onClick={() => { setForm(blank); setAdding(true); }}><Icon name="plus" size={12} /> Добавить</button>
          </div>
        </div>
        {!apiState.configured && (
          <div className="notice">
            <Icon name="info" size={14} />
            <span>{apiState.hint}</span>
          </div>
        )}
        <div className="desk-summary">
          <span>{items.length} каналов</span><span>·</span>
          <span>{res?.analyzed || 0} с ИИ-разбором</span><span>·</span>
          <span>{res?.growing || 0} растут за неделю</span>
        </div>
      </div>

      {loading ? (
        <div className="card"><div className="muted">Загружаем…</div></div>
      ) : !items.length ? (
        <Empty
          icon="search"
          title="Список пуст"
          text="Добавьте 3–5 каналов в своей нише. С ключом YouTube API цифры подтянутся сами; без ключа — введите вручную и обновляйте раз в неделю."
          action={<button className="btn btn-primary" onClick={() => setAdding(true)}>Добавить первого</button>}
        />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          {items.map((c) => {
            const open = openId === c.id;
            const delta = c.delta7?.followers || 0;
            const a = c.analysis || {};
            return (
              <div key={c.id} className="card">
                <div className="comp-head">
                  <div className="channel-avatar" style={{ background: 'linear-gradient(135deg,#6d28d9,#2b1055)' }}>
                    <PlatformIcon platform={c.platform} size={14} />
                  </div>
                  <div className="channel-id">
                    <div className="channel-name">{c.name || c.handle}</div>
                    <div className="channel-topic">
                      {c.niche || 'ниша не указана'}
                      {accountName(c.accountId) ? ` · для @${accountName(c.accountId)}` : ''}
                      {' · '}
                      <a className="link-btn" href={c.url} target="_blank" rel="noreferrer">открыть <Icon name="arrowUpRight" size={10} /></a>
                    </div>
                  </div>
                  <div className="comp-metrics">
                    <div><span className="metric-label">Подписчики</span><strong>{fmt(c.followers)}</strong>{delta ? <small className={delta > 0 ? 'up' : 'down'}> {delta > 0 ? '+' : ''}{fmt(delta)} / 7 дн</small> : null}</div>
                    <div><span className="metric-label">Средние просмотры</span><strong>{fmt(c.avgViews)}</strong></div>
                    <div><span className="metric-label">В неделю</span><strong>{c.postsWeek || 0}</strong></div>
                  </div>
                </div>

                <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                  <button className="btn btn-sm" disabled={busy === `refresh:${c.id}`} onClick={() => act(c.id, 'refresh')}>{busy === `refresh:${c.id}` ? 'Обновляем…' : 'Обновить цифры'}</button>
                  <button className="btn btn-sm btn-soft" disabled={busy === `analyze:${c.id}`} onClick={() => act(c.id, 'analyze')}>{busy === `analyze:${c.id}` ? 'Анализируем…' : (a.at ? 'Разобрать заново' : 'Разобрать ИИ')}</button>
                  <button className="btn btn-sm" disabled={busy === `ideas:${c.id}` || !a.ideas?.length} onClick={() => act(c.id, 'ideas')}>Идеи в библиотеку</button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setEditing({ ...c, followers: c.followers, avg_views: c.avgViews, posts_week: c.postsWeek, notes: c.notes })}>Цифры вручную</button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setOpenId(open ? null : c.id)}>{open ? 'Свернуть' : 'Разбор'}</button>
                  <button className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(c)}>Удалить</button>
                  {c.lastCheckedAt ? <span className="muted small-text">проверен {relative(c.lastCheckedAt)}</span> : null}
                </div>

                {open && (
                  <div className="comp-analysis">
                    {a.summary ? <p className="comp-summary">{a.summary}</p> : <p className="muted">Разбора ещё нет: нажмите «Разобрать ИИ».</p>}
                    {a.formats?.length ? (
                      <div>
                        <h4>Что заходит</h4>
                        <ul className="clean-list">{a.formats.map((f, i) => <li key={i}><strong>{f.name}</strong>{f.why ? <span className="muted"> — {f.why}</span> : null}</li>)}</ul>
                      </div>
                    ) : null}
                    {a.hooks?.length ? (
                      <div>
                        <h4>Приёмы в заголовках</h4>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{a.hooks.map((h, i) => <span key={i} className="mini-chip">{h}</span>)}</div>
                      </div>
                    ) : null}
                    {a.gaps?.length ? (
                      <div>
                        <h4>Свободные места в нише</h4>
                        <ul className="clean-list">{a.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
                      </div>
                    ) : null}
                    {a.ideas?.length ? (
                      <div>
                        <h4>Идеи под наши каналы</h4>
                        <ul className="clean-list">{a.ideas.map((i, idx) => <li key={idx}><strong>{i.title}</strong>{i.angle ? <span className="muted"> — {i.angle}</span> : null}</li>)}</ul>
                      </div>
                    ) : null}
                    {a.avoid?.length ? (
                      <div>
                        <h4>Чего не делать</h4>
                        <ul className="clean-list">{a.avoid.map((x, i) => <li key={i}>{x}</li>)}</ul>
                      </div>
                    ) : null}
                    {c.videos?.length ? (
                      <div>
                        <h4>Последние ролики</h4>
                        <div className="col" style={{ gap: 4 }}>
                          {c.videos.slice(0, 6).map((v) => (
                            <div key={v.id} className="row-between pub-row">
                              <span className="pub-title">{v.title}</span>
                              <span className="muted">{fmt(v.views)} · {v.publishedAt ? dateShort(v.publishedAt) : ''}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {a.provider ? <span className="muted small-text">Разбор: {a.provider}{a.model ? ` · ${a.model}` : ''}{a.at ? ` · ${relative(a.at)}` : ''}</span> : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {topFormats.length || res?.hooks?.length || res?.gaps?.length ? (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="card-head"><div><h2>Дайджест по нише</h2><p>{res.note}</p></div></div>
          <div className="grid grid-3" style={{ gap: 12 }}>
            <div>
              <h4>Форматы</h4>
              {topFormats.length ? <ul className="clean-list">{topFormats.map((f, i) => <li key={i}>{f.name} {f.count > 1 ? <Badge tone="accent">×{f.count}</Badge> : null}</li>)}</ul> : <p className="muted small-text">—</p>}
            </div>
            <div>
              <h4>Приёмы</h4>
              {res.hooks?.length ? <ul className="clean-list">{res.hooks.map((h, i) => <li key={i}>{h.name} {h.count > 1 ? <Badge tone="accent">×{h.count}</Badge> : null}</li>)}</ul> : <p className="muted small-text">—</p>}
            </div>
            <div>
              <h4>Пробелы</h4>
              {res.gaps?.length ? <ul className="clean-list">{res.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul> : <p className="muted small-text">—</p>}
            </div>
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 14 }}>
        <div className="card-head"><div><h2>Лучшие практики</h2><p>Правила площадок и приёмы, которые работают в 2026 году</p></div></div>
        <div className="grid grid-2" style={{ gap: 12 }}>
          {(res?.bestPractices || []).map((b) => (
            <div key={b.key} className="practice">
              <h4>{b.title}</h4>
              <p>{b.text}</p>
            </div>
          ))}
        </div>
      </div>

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Добавить конкурента"
        subtitle="Ссылка на канал или @handle. Instagram и TikTok — вручную: публичного API для этого у них нет."
        footer={<><button className="btn" onClick={() => setAdding(false)}>Отмена</button><button className="btn btn-primary" disabled={busy === 'add'} onClick={add}>{busy === 'add' ? 'Добавляем…' : 'Добавить'}</button></>}
      >
        <div className="grid grid-2" style={{ gap: 10 }}>
          <Field label="Канал или ссылка" span><input className="input" value={form.url} placeholder="https://youtube.com/@channel или @channel" onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
          <Field label="Площадка">
            <select className="select" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
              <option value="youtube">YouTube</option>
              <option value="instagram">Instagram</option>
              <option value="tiktok">TikTok</option>
            </select>
          </Field>
          <Field label="Ниша"><input className="input" value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })} placeholder="например: истории, мистика" /></Field>
          <Field label="К нашему каналу">
            <select className="select" value={form.account_id} onChange={(e) => setForm({ ...form, account_id: e.target.value })}>
              <option value="">без привязки</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>@{a.handle}</option>)}
            </select>
          </Field>
          <Field label="Подписчики (если нет ключа API)"><input className="input" type="number" min="0" value={form.followers} onChange={(e) => setForm({ ...form, followers: e.target.value })} /></Field>
          <Field label="Средние просмотры"><input className="input" type="number" min="0" value={form.avgViews} onChange={(e) => setForm({ ...form, avgViews: e.target.value })} /></Field>
          <Field label="Заметки" span><input className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="что нравится, что заходит" /></Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="Цифры вручную"
        subtitle="Посмотрели профиль конкурента — вписали цифры. Раз в неделю достаточно: динамика всё равно считается по снимкам."
        footer={<><button className="btn" onClick={() => setEditing(null)}>Отмена</button><button className="btn btn-primary" onClick={saveManual}>Сохранить</button></>}
      >
        {editing && (
          <div className="grid grid-2" style={{ gap: 10 }}>
            <Field label="Имя"><input className="input" value={editing.name || ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label="Ниша"><input className="input" value={editing.niche || ''} onChange={(e) => setEditing({ ...editing, niche: e.target.value })} /></Field>
            <Field label="Подписчики"><input className="input" type="number" min="0" value={editing.followers} onChange={(e) => setEditing({ ...editing, followers: e.target.value })} /></Field>
            <Field label="Средние просмотры"><input className="input" type="number" min="0" value={editing.avg_views} onChange={(e) => setEditing({ ...editing, avg_views: e.target.value })} /></Field>
            <Field label="Публикаций в неделю"><input className="input" type="number" min="0" step="0.1" value={editing.posts_week} onChange={(e) => setEditing({ ...editing, posts_week: e.target.value })} /></Field>
            <Field label="Заметки" span><input className="input" value={editing.notes || ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} /></Field>
          </div>
        )}
      </Modal>

      <Modal
        open={keyOpen}
        onClose={() => setKeyOpen(false)}
        title="Ключ YouTube Data API"
        subtitle="Бесплатная квота 10 000 единиц в сутки: один канал стоит ~3 единицы, то есть сотни проверок в день."
        footer={<><button className="btn" onClick={() => setKeyOpen(false)}>Отмена</button><button className="btn btn-primary" onClick={saveKey}>Сохранить</button></>}
      >
        <Field label="Ключ" hint="Google Cloud → APIs & Services → включите YouTube Data API v3 → Credentials → API key. Лучше хранить в переменной YOUTUBE_API_KEY.">
          <input className="input" value={keyForm} onChange={(e) => setKeyForm(e.target.value)} placeholder="AIza…" />
        </Field>
      </Modal>

      <Confirm
        open={Boolean(confirmDelete)}
        title="Удалить конкурента?"
        text={confirmDelete ? `${confirmDelete.name || confirmDelete.handle}: история снимков тоже удалится.` : ''}
        onConfirm={remove}
        onClose={() => setConfirmDelete(null)}
      />
    </div>
  );
}

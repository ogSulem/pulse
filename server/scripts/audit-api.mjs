#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Аудит API на живом сервере: обходит все GET-маршруты, подставляя реальные id
// из демо/рабочей базы, и падает, если хоть один ответил 5xx.
//
//   PULSE_URL=https://pulse.example.com PULSE_PASSWORD=… node server/scripts/audit-api.mjs
//
// Зачем: smoke проверяет движки без сети, а этот скрипт ловит то, что ломается
// только на живом процессе — битый SQL в редком фильтре, отсутствующий столбец
// после миграции, падение после рестарта. 401/404 — ожидаемые ответы для
// несуществующих id, 503 — внешний провайдер (Edge TTS, площадки).
// ─────────────────────────────────────────────────────────────────────────────
const BASE = (process.env.PULSE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const PASSWORD = process.env.PULSE_PASSWORD || 'pulse';

const jar = [];
const cookie = () => jar.join('; ');

async function call(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'content-type': 'application/json', cookie: cookie(), ...(opts.headers || {}) },
  });
  for (const c of res.headers.getSetCookie?.() || []) jar.push(c.split(';')[0]);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON — тоже ответ */ }
  return { status: res.status, json, text };
}

async function firstId(path) {
  const r = await call(path);
  const j = r.json;
  const arr = Array.isArray(j) ? j
    : (j && (j.items || j.episodes || j.projects || j.accounts || j.series || j.movies || j.campaigns || j.competitors)) || [];
  return arr[0]?.id || null;
}

const login = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: PASSWORD }) });
if (login.status !== 200) {
  console.error(`Не удалось войти в ${BASE}: ${login.status} ${login.text.slice(0, 120)}`);
  process.exit(2);
}

const ids = {
  project: await firstId('/api/projects'),
  account: await firstId('/api/accounts'),
  episode: await firstId('/api/episodes?limit=1'),
  series: await firstId('/api/series'),
  campaign: await firstId('/api/campaigns'),
};

const routes = [
  '/api/health', '/api/meta', '/api/auth/me', '/api/bootstrap', '/api/live', '/api/projects',
  '/api/ideas', '/api/scripts', '/api/episodes', '/api/episodes?status=review&light=1',
  '/api/pipeline/status', '/api/oauth/status', '/api/accounts', '/api/channels', '/api/channels/meta',
  '/api/monetization', '/api/competitors', '/api/competitors/digest', '/api/products',
  '/api/growth/overview', '/api/growth/plan', '/api/growth/knowledge', '/api/growth/audit',
  '/api/growth/trends', '/api/growth/hooks', '/api/growth/monetization', '/api/studio/options',
  '/api/ads/overview', '/api/brands', '/api/campaigns', '/api/insights/schedule',
  '/api/insights/growth', '/api/abtest/summary', '/api/analytics/overview?days=30',
  '/api/analytics/publications', '/api/logs', '/api/money', '/api/storage', '/api/deploy/ready',
  '/api/ai/status', '/api/ai/chain', '/api/notify/status', '/api/studio/overview', 
  '/api/transparency', '/api/settings', '/api/backup', '/api/series', '/api/series/genres',
  '/api/movies', '/api/movies/info',
];
if (ids.project) routes.push(`/api/projects/${ids.project}`);
if (ids.account) routes.push(`/api/accounts/${ids.account}/limit`, `/api/growth/playbook/${ids.account}`, `/api/channels/${ids.account}`, `/api/channels/${ids.account}/history`);
if (ids.episode) routes.push(`/api/episodes/${ids.episode}`, `/api/episodes/${ids.episode}/gate`, `/api/episodes/${ids.episode}/campaign`);
if (ids.series) routes.push(`/api/series/${ids.series}`, `/api/series/${ids.series}/episodes`, `/api/series/${ids.series}/economics`);
if (ids.campaign) routes.push(`/api/campaigns/${ids.campaign}`);

let failed = 0;
const rows = [];
for (const path of routes) {
  const started = Date.now();
  let r;
  try {
    r = await call(path);
  } catch (err) {
    r = { status: 0, text: String(err?.message || err) };
  }
  const ms = Date.now() - started;
  const bad = r.status === 0 || r.status >= 500;
  if (bad) failed += 1;
  rows.push({ path, status: r.status, ms, bad, note: bad ? r.text.slice(0, 140) : '' });
}

const width = Math.max(...rows.map((r) => r.path.length));
for (const r of rows) {
  console.log(`${String(r.status).padEnd(4)} ${String(r.ms).padStart(5)} ms  ${r.path.padEnd(width)}${r.bad ? `  ← ${r.note}` : ''}`);
}
const slow = rows.filter((r) => r.ms > 500);
console.log(`\nПроверено маршрутов: ${rows.length}, 5xx: ${failed}, медленных (>500 мс): ${slow.length}`);
if (slow.length) console.log('Медленные: ' + slow.map((r) => `${r.path} ${r.ms} ms`).join(', '));
process.exit(failed ? 1 : 0);

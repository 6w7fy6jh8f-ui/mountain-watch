// Mountain Watch - phone web app. Fetches Open-Meteo directly, so it needs no server of its own.
// Same rules as mountain_watch.py: snow, cloud inversions, bluebird days, and a 0-100 condition score.
{
const CFG = {
  days: 7,
  snow: 2.0,          // inches in a day at summit elevation
  bigSnow: 6.0,
  cloud: 25,          // bluebird: mean cloud 9am-4pm, %
  wind: 20,           // bluebird: max summit-level wind 9am-4pm, mph
  precip: 20,         // bluebird: max precipitation chance, %
  invHours: [5, 6, 7, 8, 9, 10],
};
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700];
const KINDS = { snow: 'Snow', inversion: 'Cloud inversion', bluebird: 'Bluebird day' };

// valley: pressure level just above the valley floors. First peak = headline peak on the overview.
const REGIONS = [
  { id: 'catskills', name: 'Catskills', valley: 975, peaks: [
    ['Slide Mountain', 41.9987, -74.3860, 1274], ['Hunter Mountain', 42.1776, -74.2304, 1231],
    ['Blackhead', 42.2682, -74.1147, 1215], ['Wittenberg', 41.9645, -74.3307, 1180],
    ['Overlook Mountain', 42.0710, -74.1236, 960]] },
  { id: 'gunks', name: 'Shawangunks', valley: 1000, peaks: [
    ["Sam's Point", 41.6698, -74.3610, 694], ['Castle Point (Minnewaska)', 41.7176, -74.2305, 670],
    ['Skytop (Mohonk)', 41.7720, -74.1563, 466], ['The Trapps', 41.7353, -74.1853, 400]] },
  { id: 'adk', name: 'Adirondacks', valley: 950, peaks: [
    ['Mount Marcy', 44.1128, -73.9237, 1629], ['Algonquin Peak', 44.1436, -73.9867, 1559],
    ['Whiteface Mountain', 44.3659, -73.9026, 1483], ['Giant Mountain', 44.1612, -73.7203, 1410],
    ['Cascade Mountain', 44.2186, -73.8604, 1251]] },
  { id: 'whites', name: 'White Mountains', valley: 975, peaks: [
    ['Mount Washington', 44.2706, -71.3033, 1917], ['Mount Adams', 44.3206, -71.2912, 1760],
    ['Mount Lafayette', 44.1608, -71.6444, 1600], ['Mount Moosilauke', 44.0245, -71.8312, 1464],
    ['Mount Chocorua', 43.9542, -71.2733, 1066]] },
  { id: 'greens', name: 'Green Mountains', valley: 975, peaks: [
    ['Mount Mansfield', 44.5437, -72.8143, 1339], ['Killington Peak', 43.6045, -72.8201, 1293],
    ["Camel's Hump", 44.3195, -72.8862, 1244], ['Mount Abraham', 44.1203, -72.9362, 1235],
    ['Jay Peak', 44.9240, -72.5254, 1177]] },
];
const levelFor = m => { const p = 1013.25 * Math.exp(-m / 8400); return LEVELS.reduce((a, b) => Math.abs(b - p) < Math.abs(a - p) ? b : a); };
for (const r of REGIONS) r.peaks = r.peaks.map(([name, lat, lon, m]) => ({ name, lat, lon, m, ft: Math.round(m * 3.281), hpa: levelFor(m) }));
const PEAKS = REGIONS.flatMap(r => r.peaks);

// ---------------------------------------------------------------- helpers
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const fmt = (x, u = '') => x == null ? '-' : Math.round(x) + u;
const sgn = x => (x >= 0 ? '+' : '') + Math.round(x);
const pad = n => String(n).padStart(2, '0');
const localISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dlabel = s => toDate(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const wk = s => toDate(s).toLocaleDateString('en-US', { weekday: 'short' });
const hr12 = h => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
const grade = s => s == null ? '-' : s >= 80 ? 'Excellent' : s >= 60 ? 'Good' : s >= 40 ? 'Fair' : 'Poor';
const scoreTag = s => s == null ? '' : `<span class="sc g${grade(s)[0]}">${grade(s)} ${s}</span>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------- fetch
async function fetchForecast() {
  const levels = [...new Set([...REGIONS.map(r => r.valley), ...PEAKS.map(p => p.hpa)])];
  const hourly = ['temperature_2m', 'apparent_temperature', 'cloud_cover', 'precipitation_probability'];
  for (const lv of levels) hourly.push(`temperature_${lv}hPa`, `relative_humidity_${lv}hPa`, `cloud_cover_${lv}hPa`, `wind_speed_${lv}hPa`);
  const q = new URLSearchParams({
    latitude: PEAKS.map(p => p.lat).join(','), longitude: PEAKS.map(p => p.lon).join(','),
    elevation: PEAKS.map(p => p.m).join(','), hourly: hourly.join(','),
    daily: 'snowfall_sum,temperature_2m_max,temperature_2m_min', timezone: 'America/New_York',
    forecast_days: CFG.days, temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch',
  });
  const res = await fetch('https://api.open-meteo.com/v1/forecast?' + q);
  if (!res.ok) throw new Error('Forecast service answered ' + res.status);
  const data = await res.json();
  return Array.isArray(data) ? data : [data];
}

// ---------------------------------------------------------------- analysis
function score(d) {
  if (d.cloud == null || d.wind == null || d.precip == null) return null;
  let s = 100 - 0.45 * d.cloud - 2 * Math.max(0, d.wind - 12) - 0.4 * d.precip;
  if (d.feels != null) s -= 0.6 * Math.max(0, 5 - d.feels);
  for (const e of d.events) if (e.kind === 'inversion') s += 6 * e.level;
  return Math.max(0, Math.min(100, Math.round(s)));
}

function analyze(region, peak, data) {
  const h = data.hourly, dd = data.daily, v = region.valley, s = peak.hpa;
  const times = h.time.map(t => ({ day: t.slice(0, 10), hour: +t.slice(11, 13) }));
  return dd.time.map((day, i) => {
    const idx = times.map((t, k) => t.day === day ? k : -1).filter(k => k >= 0);
    const vals = (name, from = 0, to = 23) => idx.filter(k => times[k].hour >= from && times[k].hour <= to)
      .map(k => h[name]?.[k]).filter(x => x != null);
    const snow = dd.snowfall_sum[i] || 0;
    const winds = vals(`wind_speed_${s}hPa`, 9, 16), precs = vals('precipitation_probability', 9, 16), feels = vals('apparent_temperature', 9, 16);
    const d = {
      date: day, snow, hi: dd.temperature_2m_max[i], lo: dd.temperature_2m_min[i],
      snowPrev2: [i - 2, i - 1].filter(j => j >= 0).reduce((a, j) => a + (dd.snowfall_sum[j] || 0), 0),
      cloud: mean(vals('cloud_cover', 9, 16)), wind: winds.length ? Math.max(...winds) : null,
      precip: precs.length ? Math.max(...precs) : null, feels: feels.length ? Math.min(...feels) : null, events: [],
    };
    if (snow >= CFG.snow) d.events.push({ kind: 'snow', level: snow >= CFG.bigSnow ? 2 : 1, value: snow,
      text: `${snow.toFixed(1)}" of snow at summit elevation` });

    let best = null;
    if (s < v) for (const k of idx) {
      if (!CFG.invHours.includes(times[k].hour)) continue;
      const row = [`temperature_${v}hPa`, `temperature_${s}hPa`, `relative_humidity_${v}hPa`, `cloud_cover_${v}hPa`,
        `relative_humidity_${s}hPa`, `cloud_cover_${s}hPa`].map(n => h[n]?.[k]);
      if (row.some(x => x == null)) continue;
      const [tv, ts, rhv, ccv, rhs, ccs] = row;
      const dT = ts - tv;   // normally ~10-18F colder up top; >= 0 means inversion
      const ok = (rhv >= 90 || ccv >= 60) && ccs <= 30 && rhs <= 75;
      const level = ok ? (dT >= 0 ? 2 : dT >= -3 ? 1 : 0) : 0;
      if (level && (!best || level > best.level || (level === best.level && dT > best.dT))) best = { level, dT, hour: times[k].hour, rhv, rhs };
    }
    if (best) d.events.push({ kind: 'inversion', level: best.level, value: best.dT,
      text: `Undercast ${best.level === 2 ? 'likely' : 'possible'} around ${hr12(best.hour)}: summit air ${sgn(best.dT)}°F vs valley, valley RH ${Math.round(best.rhv)}%, summit RH ${Math.round(best.rhs)}%` });

    if (d.cloud != null && d.wind != null && d.precip != null && d.cloud <= CFG.cloud && d.wind <= CFG.wind && d.precip <= CFG.precip)
      d.events.push({ kind: 'bluebird', level: d.wind <= CFG.wind * 0.6 && d.cloud <= 10 ? 2 : 1, value: -d.wind,
        text: `${Math.round(d.cloud)}% cloud, summit wind to ${Math.round(d.wind)} mph, ${Math.round(d.hi)}°F high` });
    d.score = score(d);
    return d;
  });
}

function summary(region) {
  return region.peaks[0].days.map((day, i) => {
    const events = [];
    for (const kind of Object.keys(KINDS)) {
      const c = region.peaks.flatMap(p => p.days[i].events.filter(e => e.kind === kind).map(e => ({ e, p })));
      if (!c.length) continue;
      c.sort((a, b) => b.e.level - a.e.level || b.e.value - a.e.value);
      events.push({ ...c[0].e, text: `${c[0].p.name}: ${c[0].e.text}` });
    }
    return { ...day, events };
  });
}

function picks(entries) {
  const cards = [], max = (xs, f) => xs.reduce((a, b) => f(b) > f(a) ? b : a);
  const scored = entries.filter(e => e.d.score != null);
  if (scored.length) {
    const { r, p, d } = max(scored, e => e.d.score);
    cards.push({ kind: 'bluebird', title: 'Best overall outing', r, p, d,
      text: `${grade(d.score)} (${d.score}/100): ${fmt(d.cloud, '%')} cloud, wind to ${fmt(d.wind, ' mph')}, feels like ${fmt(d.feels, '°F')} midday` });
  }
  const inv = entries.flatMap(e => e.d.events.filter(x => x.kind === 'inversion').map(ev => ({ ...e, ev })));
  if (inv.length) {
    const b = max(inv, x => x.ev.level * 1000 + x.ev.value);
    cards.push({ kind: 'inversion', title: 'Best shot at an undercast', r: b.r, p: b.p, d: b.d, text: b.ev.text });
  } else cards.push({ kind: 'inversion', title: 'Best shot at an undercast', text: 'No inversions in the forecast.' });
  const powder = entries.filter(e => e.d.snowPrev2 >= CFG.snow && (e.d.score || 0) >= 50);
  if (powder.length) {
    const { r, p, d } = max(powder, e => e.d.snowPrev2 * 1000 + e.d.score);
    cards.push({ kind: 'snow', title: 'Fresh snow, then clearing', r, p, d,
      text: `${d.snowPrev2.toFixed(1)}" in the two days before, then ${grade(d.score).toLowerCase()} conditions (${d.score}/100)` });
  }
  const snowy = entries.filter(e => e.d.snow >= 0.5);
  if (snowy.length) {
    const { r, p, d } = max(snowy, e => e.d.snow);
    cards.push({ kind: 'snow', title: 'Most snow in one day', r, p, d, text: `${d.snow.toFixed(1)}" at summit elevation` });
  } else if (!powder.length) cards.push({ kind: 'snow', title: 'Most snow in one day', text: 'No meaningful snow in the forecast.' });
  return cards;
}

function topDays(entries, n = 5) {
  const best = new Map();
  for (const e of entries) if (e.d.score != null && (!best.has(e.p.name) || e.d.score > best.get(e.p.name).d.score)) best.set(e.p.name, e);
  return [...best.values()].sort((a, b) => b.d.score - a.d.score).slice(0, n);
}

// ---------------------------------------------------------------- render
const RIDGE = `<svg viewBox="0 0 1200 150" preserveAspectRatio="none" aria-hidden="true">
<path d="M0 110 C80 90 140 50 210 60 S330 20 400 45 S520 10 600 38 S760 0 850 42 S1000 30 1080 56 S1160 60 1200 54 V150 H0Z" fill="#9db3c2" opacity=".55"/>
<path d="M0 88 L60 94 C110 98 130 86 160 90 S240 100 300 108 S400 116 480 112 S620 102 700 108 S860 118 960 110 S1120 100 1200 106 V150 H0Z" fill="#e8eef2" opacity=".85"/>
<path d="M0 130 C60 110 120 74 190 86 S280 62 340 82 S430 118 520 106 S640 60 720 76 S840 122 930 108 S1060 70 1130 86 S1180 110 1200 108 V150 H0Z" fill="#2c3d4b"/>
<path d="M0 150 V138 C120 132 240 122 360 130 S620 142 760 132 S1040 126 1200 134 V150Z" fill="var(--bg)"/></svg>`;

const tally = evs => Object.entries(KINDS).map(([k, n]) => {
  const c = evs.filter(e => e.kind === k).length;
  return `<div class="n ${k}"><strong>${c}</strong>${esc(n)}${c === 1 ? '' : 's'}</div>`;
}).join('');

const badges = d => d.events.map(e => `<b class="ev ${e.kind} l${e.level}">${esc(KINDS[e.kind])}${e.level === 2 ? ' !' : ''}</b>`).join('');

function dayTile(d, withScore = true) {
  const snow = d.snow >= 0.1 ? `<div>${d.snow.toFixed(1)}" snow</div>` : '';
  const ex = d.events.length ? `<details class="ex"><summary>Details</summary>${d.events.map(e => `<div>${esc(e.text)}</div>`).join('')}</details>` : '';
  return `<div class="day"><div class="d">${esc(dlabel(d.date))}</div>${badges(d)}
    <div class="t">${fmt(d.hi, '°')}<i>/ ${fmt(d.lo, '°')}</i></div>
    <div>Wind ${fmt(d.wind, ' mph')}</div><div>Cloud ${fmt(d.cloud, '%')}</div>${snow}${withScore ? scoreTag(d.score) : ''}${ex}</div>`;
}

function pickCards(cards, link) {
  return `<ul class="cards picks">${cards.map(c => {
    let where = '';
    if (c.p) {
      const name = link ? `<a href="#${c.r.id}">${esc(c.p.name)}</a>` : esc(c.p.name);
      where = `<strong>${name}</strong><time>${esc(dlabel(c.d.date))} · ${esc(c.r.name)}, ${c.p.ft.toLocaleString()} ft</time>`;
    }
    return `<li class="${c.kind}"><span class="k">${esc(c.title)}</span>${where}<span>${esc(c.text)}</span></li>`;
  }).join('')}</ul>`;
}

const RULES = `<section class="band"><div class="wrap"><h2>How it decides</h2><div class="rules">
<div><strong>Snow</strong>${CFG.snow}" or more forecast at summit elevation in a day. ${CFG.bigSnow}"+ is flagged strong.</div>
<div><strong>Cloud inversion</strong>Between 5 and 10am: valley-level air saturated or cloudy, summit-level air dry and clear, and summit air as warm as the valley (likely) or within 3°F (possible).</div>
<div><strong>Bluebird day</strong>9am to 4pm: cloud at or under ${CFG.cloud}%, summit wind at or under ${CFG.wind} mph, rain/snow chance at or under ${CFG.precip}%.</div>
<div><strong>Condition score</strong>0 to 100 for 9am to 4pm: loses points for cloud, summit wind over 12 mph, precipitation chance and wind chill below 5°F; gains points for a forecast undercast. 80+ excellent, 60+ good, 40+ fair.</div>
</div><p class="sub">Temps are at summit elevation. Wind is free-air wind at summit height. A "!" tag is a strong signal.</p></div></section>`;

function header(title, lead, evs) {
  return `<header><div class="wrap"><div><h1>${esc(title)}</h1><p>${lead}</p></div>
    <div class="status"><div class="tally">${tally(evs)}</div></div></div>${RIDGE}</header>`;
}

function renderAll(fetchedAt, stale) {
  const now = new Date(), start = localISO(now.getHours() >= 14 ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) : now);
  const today = localISO(now);
  for (const r of REGIONS) r.summary = summary(r);
  const entries = REGIONS.flatMap(r => r.peaks.flatMap(p => p.days.filter(d => d.date >= start).map(d => ({ r, p, d }))));
  const upcoming = REGIONS.flatMap(r => r.summary.filter(d => d.date >= today).flatMap(d => d.events.map(e => ({ r, d, e }))))
    .sort((a, b) => a.d.date.localeCompare(b.d.date) || b.e.level - a.e.level);
  const when = new Date(fetchedAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const upd = `${stale ? 'Offline, showing forecast from' : 'Updated'} ${esc(when)} · <a href="#" class="refresh" style="color:#fff">Refresh</a>`;

  const alerts = upcoming.length ? upcoming.map(({ r, d, e }) => `<li class="${e.kind}"><time>${esc(dlabel(d.date))}</time>
      <strong>${esc(KINDS[e.kind])}${e.level === 2 ? ' (strong)' : ''} · <a href="#${r.id}">${esc(r.name)}</a></strong><span>${esc(e.text)}</span></li>`).join('')
    : '<li><strong>Nothing notable</strong><span>No snow, inversions or bluebird days in the forecast.</span></li>';
  const top = topDays(entries).map(({ r, p, d }) => `<li><div class="bar"><i style="width:${d.score}%"></i></div>
      <strong><a href="#${r.id}">${esc(p.name)}</a></strong><span>${esc(dlabel(d.date))} · ${esc(r.name)} · ${grade(d.score)} ${d.score}</span></li>`).join('');
  const ranges = REGIONS.map(r => `<div class="row"><h3><a href="#${r.id}">${esc(r.name)}</a></h3>
      <div class="sub">${r.peaks.length} peaks · showing ${esc(r.peaks[0].name)}, ${r.peaks[0].ft.toLocaleString()} ft · tags from any peak</div>
      <div class="strip">${r.summary.map(d => dayTile(d, false)).join('')}</div></div>`).join('');

  const panels = [`<div class="panel" data-tab="all">${header('Mountain watch', upd, upcoming.map(u => u.e))}
    <section class="band"><div class="wrap"><h2>Best options this week</h2>${pickCards(picks(entries), true)}
      <h3>Top peaks by best day</h3><ol class="top">${top}</ol></div></section>
    <section class="band"><div class="wrap"><h2>Coming up</h2><ul class="cards">${alerts}</ul></div></section>
    <section class="band"><div class="wrap"><h2>Seven-day outlook</h2>${ranges}</div></section>${RULES}</div>`];

  for (const r of REGIONS) {
    const rEntries = entries.filter(e => e.r === r);
    const evs = r.peaks.flatMap(p => p.days.flatMap(d => d.events));
    const bestRow = r.peaks[0].days.map((_, i) => {
      const c = r.peaks.filter(p => p.days[i].score != null);
      if (!c.length) return '';
      const p = c.reduce((a, b) => b.days[i].score > a.days[i].score ? b : a), d = p.days[i];
      return `<div class="day best"><div class="d">${esc(dlabel(d.date))}</div><div class="who">${esc(p.name)}</div>${scoreTag(d.score)}</div>`;
    }).join('');
    const peaks = r.peaks.map(p => {
      const b = p.days.reduce((a, d) => (d.score ?? -1) > (a.score ?? -1) ? d : a);
      return `<div class="row"><h3>${esc(p.name)}</h3><div class="sub">${p.ft.toLocaleString()} ft · best day ${esc(wk(b.date))} (${grade(b.score)} ${b.score ?? '-'})</div>
        <div class="strip">${p.days.map(d => dayTile(d)).join('')}</div></div>`;
    }).join('');
    panels.push(`<div class="panel" data-tab="${r.id}">${header(r.name, `${r.peaks.length} peaks · ${plural(evs.length, 'peak alert')} this week · ${upd}`, evs)}
      <section class="band"><div class="wrap"><h2>Best options</h2>${pickCards(picks(rEntries), false)}</div></section>
      <section class="band"><div class="wrap"><h2>Best pick each day</h2><div class="strip">${bestRow}</div></div></section>
      <section class="band"><div class="wrap"><h2>Peak by peak</h2>${peaks}</div></section>${RULES}</div>`);
  }
  document.getElementById('panels').innerHTML = panels.join('');
  document.getElementById('tabs').innerHTML = [['all', 'All ranges'], ...REGIONS.map(r => [r.id, r.name])]
    .map(([t, n]) => `<a href="#${t}" data-tab="${t}">${esc(n)}</a>`).join('');
  show(false);
}

function show(scroll = true) {
  const want = location.hash.slice(1), panels = [...document.querySelectorAll('.panel')];
  const tab = panels.some(p => p.dataset.tab === want) ? want : 'all';
  panels.forEach(p => p.classList.toggle('on', p.dataset.tab === tab));
  for (const a of document.querySelectorAll('#tabs a')) {
    if (a.dataset.tab === tab) { a.setAttribute('aria-current', 'page'); a.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    else a.removeAttribute('aria-current');
  }
  if (scroll) scrollTo(0, 0);
}

// ---------------------------------------------------------------- load
const KEY = 'mountain-watch-forecast-v1';
function apply(raw, fetchedAt, stale) {
  PEAKS.forEach((p, i) => p.raw = raw[i]);
  for (const r of REGIONS) for (const p of r.peaks) p.days = analyze(r, p, p.raw);
  renderAll(fetchedAt, stale);
}
function showError(msg) {
  document.getElementById('panels').innerHTML = `<div class="panel on" data-tab="all">${header('Mountain watch', 'No forecast yet', [])}
    <section class="band"><div class="wrap"><div class="msg">${esc(msg)} <a href="#" class="refresh">Try again</a></div></div></section></div>`;
}

let loading = false;
async function load() {
  if (loading) return;
  loading = true;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(KEY)); } catch {}
  if (cached && !document.querySelector('.panel[data-tab="adk"]')) apply(cached.raw, cached.at, true);
  try {
    const raw = await fetchForecast(), at = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify({ raw, at })); } catch {}
    apply(raw, at, false);
  } catch (err) {
    if (cached) apply(cached.raw, cached.at, true);
    else showError(`Couldn't load the forecast (${err.message}). Check your connection.`);
  } finally { loading = false; }
}

addEventListener('hashchange', () => show());
addEventListener('click', e => { if (e.target.closest('.refresh')) { e.preventDefault(); load(); } });
// refresh when the app comes back to the foreground after 30+ minutes
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  try { const c = JSON.parse(localStorage.getItem(KEY)); if (!c || Date.now() - c.at > 30 * 60e3) load(); } catch { load(); }
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
load();
}

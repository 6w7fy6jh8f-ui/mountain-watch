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
// Independent weather models. The first supplies temperatures (it beat the blend against
// Mount Washington observations); snow, cloud and wind use the median of all of them.
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless'];
const WIND_LEVELS = [1000, 925, 850, 700];   // the levels ECMWF offers; others are interpolated
const KINDS = { snow: 'Snow', inversion: 'Cloud inversion', bluebird: 'Bluebird day' };

// valley: pressure level just above the valley floors. First peak = headline peak on the overview.
const REGIONS = [
  { id: 'catskills', name: 'Catskills', valley: 975, peaks: [
    ['Slide Mountain', 41.9987, -74.3860, 1274], ['Hunter Mountain', 42.1776, -74.2304, 1231],
    ['Blackhead', 42.2677, -74.1046, 1201], ['Wittenberg', 42.0082, -74.3474, 1153],
    ['Overlook Mountain', 42.0851, -74.0932, 956]] },
  { id: 'gunks', name: 'Shawangunks', valley: 1000, peaks: [
    ["Sam's Point", 41.6699, -74.3576, 682], ['Castle Point (Minnewaska)', 41.7027, -74.2736, 664],
    ['Skytop (Mohonk)', 41.7628, -74.1558, 466], ['The Trapps', 41.7447, -74.1791, 400]] },
  { id: 'adk', name: 'Adirondacks', valley: 950, peaks: [
    ['Mount Marcy', 44.1128, -73.9237, 1629], ['Algonquin Peak', 44.1436, -73.9867, 1559],
    ['Whiteface Mountain', 44.3659, -73.9026, 1483], ['Giant Mountain', 44.1612, -73.7203, 1410],
    ['Cascade Mountain', 44.2186, -73.8604, 1251]] },
  { id: 'whites', name: 'White Mountains', valley: 975, peaks: [
    ['Mount Washington', 44.2706, -71.3033, 1917, 1.36] /* wind factor fitted to 330 days of summit observations */, ['Mount Adams', 44.3206, -71.2912, 1760],
    ['Mount Lafayette', 44.1608, -71.6444, 1600], ['Mount Moosilauke', 44.0245, -71.8312, 1464],
    ['Mount Chocorua', 43.9542, -71.2733, 1066]] },
  { id: 'greens', name: 'Green Mountains', valley: 975, peaks: [
    ['Mount Mansfield', 44.5437, -72.8143, 1339], ['Killington Peak', 43.6045, -72.8201, 1293],
    ["Camel's Hump", 44.3195, -72.8862, 1244], ['Mount Abraham', 44.1204, -72.9362, 1223],
    ['Jay Peak', 44.9240, -72.5254, 1177]] },
];
const levelFor = m => { const p = 1013.25 * Math.exp(-m / 8400); return LEVELS.reduce((a, b) => Math.abs(b - p) < Math.abs(a - p) ? b : a); };
for (const r of REGIONS) r.peaks = r.peaks.map(([name, lat, lon, m, factor = 1]) => ({ name, lat, lon, m, factor, ft: Math.round(m * 3.281), hpa: levelFor(m) }));
const PEAKS = REGIONS.flatMap(r => r.peaks);

// ---------------------------------------------------------------- helpers
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const fmt = (x, u = '') => x == null ? '-' : Math.round(x) + u;
const sgn = x => { const n = Math.round(x) || 0; return (n >= 0 ? '+' : '') + n; };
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
async function fetchRegion(r) {
  const uniq = xs => [...new Set(xs)], summits = r.peaks.map(p => p.hpa);
  const hourly = ['apparent_temperature', 'cloud_cover', 'precipitation_probability'];
  for (const lv of uniq([...summits, r.valley, ...(r.valley === 975 ? [950] : [])]))
    hourly.push(`temperature_${lv}hPa`, `relative_humidity_${lv}hPa`, `cloud_cover_${lv}hPa`);
  // ECMWF skips some levels: also ask for the two it has on either side
  const around = l => WIND_LEVELS.includes(l) ? [] : [Math.min(...WIND_LEVELS.filter(x => x > l)), Math.max(...WIND_LEVELS.filter(x => x < l))];
  for (const lv of uniq([...summits, ...summits.flatMap(around)])) hourly.push(`wind_speed_${lv}hPa`);
  const q = new URLSearchParams({
    latitude: r.peaks.map(p => p.lat).join(','), longitude: r.peaks.map(p => p.lon).join(','),
    elevation: r.peaks.map(p => p.m).join(','), hourly: hourly.join(','),
    daily: 'snowfall_sum,temperature_2m_max,temperature_2m_min', models: MODELS.join(','), timezone: 'America/New_York',
    forecast_days: CFG.days, temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch',
  });
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 25e3);   // never hang on a dead connection
  let res, data;
  try {
    res = await fetch('https://api.open-meteo.com/v1/forecast?' + q, { signal: stop.signal });
    if (res.ok) data = await res.json();
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw Object.assign(new Error('busy'), { busy: true });
  if (!res.ok) throw new Error('Forecast service answered ' + res.status);
  return Array.isArray(data) ? data : [data];
}
// Returns finished day summaries per peak: far smaller to keep offline than the raw hourly data.
async function fetchForecast() {
  const raw = await Promise.all(REGIONS.map(fetchRegion));
  return REGIONS.map((r, i) => r.peaks.map((p, j) => analyze(r, p, raw[i][j])));
}

// ---------------------------------------------------------------- analysis
function score(d) {
  if (d.cloud == null || d.wind == null || d.precip == null) return null;
  let s = 100 - 0.45 * d.cloud - 2 * Math.max(0, d.wind - 12) - 0.4 * d.precip;
  if (d.feels != null) s -= 0.6 * Math.max(0, 5 - d.feels);
  for (const e of d.events) if (e.kind === 'inversion') s += 6 * e.level;
  return Math.max(0, Math.min(100, Math.round(s)));
}

const median = xs => {
  const a = xs.filter(x => x != null).sort((x, y) => x - y), n = a.length;
  return !n ? null : n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
};

// Wind at a pressure level, interpolated when the model does not publish that level.
function windAt(h, model, level, k) {
  const at = lv => h[`wind_speed_${lv}hPa_${model}`]?.[k];
  if (at(level) != null) return at(level);
  const below = Math.min(...WIND_LEVELS.filter(l => l > level)), above = Math.max(...WIND_LEVELS.filter(l => l < level));
  if (at(below) == null || at(above) == null) return null;
  return at(below) + (at(above) - at(below)) * (below - level) / (below - above);
}

// null = model lacks the data; level 0 = no undercast.
function modelInversion(h, model, valley, s, hours) {
  let best = { level: 0, dT: 0, hour: null }, seen = false;
  for (const { k, hour } of hours) for (const v of valley === 975 ? [975, 950] : [valley]) {
    if (s >= v) continue;
    const row = [['temperature', v], ['temperature', s], ['relative_humidity', v], ['cloud_cover', v], ['relative_humidity', s], ['cloud_cover', s]]
      .map(([n, lv]) => h[`${n}_${lv}hPa_${model}`]?.[k]);
    if (row.some(x => x == null)) continue;
    seen = true;
    const [tv, ts, rhv, ccv, rhs, ccs] = row;
    const dT = ts - tv;   // normally ~10-18F colder up top; >= 0 means inversion
    const ok = (rhv >= 90 || ccv >= 60) && ccs <= 30 && rhs <= 75;
    const level = ok ? (dT >= 0 ? 2 : dT >= -3 ? 1 : 0) : 0;
    if (level && (level > best.level || (level === best.level && dT > best.dT))) best = { level, dT, hour };
    break;   // use the lowest valley level this model has
  }
  return seen ? best : null;
}

function analyze(region, peak, data) {
  const h = data.hourly, dd = data.daily, s = peak.hpa, days = [];
  const times = h.time.map(t => ({ day: t.slice(0, 10), hour: +t.slice(11, 13) }));
  dd.time.forEach((date, i) => {
    const idx = times.map((t, k) => ({ k, hour: t.hour, day: t.day })).filter(t => t.day === date);
    const noon = idx.filter(t => t.hour >= 9 && t.hour <= 16).map(t => t.k), early = idx.filter(t => CFG.invHours.includes(t.hour));
    const runs = MODELS.map(m => {
      const vals = v => noon.map(k => h[`${v}_${m}`]?.[k]).filter(x => x != null);
      const daily = v => dd[`${v}_${m}`]?.[i] ?? null;
      const winds = noon.map(k => windAt(h, m, s, k)).filter(x => x != null).map(x => x * peak.factor);
      const feels = vals('apparent_temperature'), prec = vals('precipitation_probability'), inv = modelInversion(h, m, region.valley, s, early);
      const run = {
        snow: daily('snowfall_sum'), hi: daily('temperature_2m_max'), lo: daily('temperature_2m_min'),
        feels: feels.length ? Math.min(...feels) : null, cloud: mean(vals('cloud_cover')),
        wind: winds.length ? Math.max(...winds) : null, precip: prec.length ? Math.max(...prec) : null,
        inv, events: inv?.level ? [{ kind: 'inversion', level: inv.level }] : [],
      };
      run.score = score(run);
      return run;
    });
    const first = key => runs.map(r => r[key]).find(x => x != null) ?? null, med = key => median(runs.map(r => r[key]));
    const d = { date, events: [], hi: first('hi'), lo: first('lo'), feels: first('feels'), cloud: med('cloud'), wind: med('wind'),
      precip: med('precip'), snow: med('snow') || 0, snowPrev2: days.slice(-2).reduce((a, x) => a + x.snow, 0) };

    // snow: at least half the models reach the threshold
    const sn = runs.map(r => r.snow).filter(x => x != null), yes = sn.filter(x => x >= CFG.snow).length;
    if (yes && yes * 2 >= sn.length) d.events.push({ kind: 'snow', level: d.snow >= CFG.bigSnow ? 2 : 1, value: d.snow,
      text: `About ${d.snow.toFixed(1)}" of snow at summit elevation (models range ${Math.min(...sn).toFixed(1)} to ${Math.max(...sn).toFixed(1)}"; ${yes} of ${sn.length} agree)` });

    // cloud inversion: likely needs two thirds of two or more models
    const inv = runs.map(r => r.inv).filter(Boolean), hits = inv.filter(x => x.level);
    if (hits.length && hits.length * 2 >= inv.length) {
      const b = hits.reduce((a, x) => x.level > a.level || (x.level === a.level && x.dT > a.dT) ? x : a);
      const level = inv.length >= 2 && hits.length * 3 >= inv.length * 2 && b.level === 2 ? 2 : 1;
      d.events.push({ kind: 'inversion', level, value: b.dT,
        text: `Undercast ${level === 2 ? 'likely' : 'possible'} around ${hr12(b.hour)}: ${hits.length} of ${inv.length} models agree, summit air up to ${sgn(b.dT)}°F vs valley` });
    }

    // bluebird: at least half the models clear, calm and dry
    const full = runs.filter(r => r.cloud != null && r.wind != null && r.precip != null);
    const good = full.filter(r => r.cloud <= CFG.cloud && r.wind <= CFG.wind && r.precip <= CFG.precip);
    if (good.length && good.length * 2 >= full.length) d.events.push({ kind: 'bluebird', value: -d.wind,
      level: good.length * 4 >= full.length * 3 && d.wind <= CFG.wind * 0.6 && d.cloud <= 10 ? 2 : 1,
      text: `${Math.round(d.cloud)}% cloud, summit wind to ${Math.round(d.wind)} mph, ${fmt(d.hi, '°F')} high (${good.length} of ${full.length} models agree)` });

    d.score = score(d);
    const sc = runs.map(r => r.score).filter(x => x != null), spread = sc.length > 1 ? Math.max(...sc) - Math.min(...sc) : null;
    d.agree = spread == null ? '' : spread <= 20 ? 'agree' : spread <= 40 ? 'differ some' : 'disagree';
    days.push(d);
  });
  return days;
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
      text: `${grade(d.score)} (${d.score}/100): ${fmt(d.cloud, '%')} cloud, wind to ${fmt(d.wind, ' mph')}, feels like ${fmt(d.feels, '°F')} midday${d.agree ? `. Models ${d.agree}` : ''}` });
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
    <div>Wind ${fmt(d.wind, ' mph')}</div><div>Cloud ${fmt(d.cloud, '%')}</div>${snow}${withScore ? scoreTag(d.score) + (d.agree ? `<div>Models ${d.agree}</div>` : '') : ''}${ex}</div>`;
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
<div><strong>Model agreement</strong>Compares GFS, ECMWF, ICON and GEM. Snow and bluebird tags need at least half of them; an undercast is only likely when two thirds agree. Two or three models have the data for most inversions.</div>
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
  const upd = `${stale ? esc(stale) + ', showing forecast from' : 'Updated'} ${esc(when)} · <a href="#" class="refresh" style="color:#fff">Refresh</a>`;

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
const KEY = 'mountain-watch-forecast-v2';
try { localStorage.removeItem('mountain-watch-forecast-v1'); } catch {}
function apply(raw, fetchedAt, stale) {
  REGIONS.forEach((r, i) => r.peaks.forEach((p, j) => { p.days = raw[i][j]; }));
  renderAll(fetchedAt, stale);
}
function showError(msg) {
  document.getElementById('panels').innerHTML = `<div class="panel on" data-tab="all">${header('Mountain watch', 'No forecast yet', [])}
    <section class="band"><div class="wrap"><div class="msg">${esc(msg)} <a href="#" class="refresh">Try again</a></div></div></section></div>`;
}

// The free forecast service limits requests per minute, so recent forecasts are reused.
const FRESH = 20 * 60e3, MIN_GAP = 3 * 60e3;
let loading = false, retry = null;
async function load(manual = false) {
  if (loading) return;
  loading = true;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(KEY)); } catch {}
  const age = cached ? Date.now() - cached.at : Infinity;
  try {
    if (age < (manual ? MIN_GAP : FRESH)) { apply(cached.raw, cached.at, ''); return; }
    if (cached) apply(cached.raw, cached.at, 'Updating');
    const raw = await fetchForecast(), at = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify({ raw, at })); } catch {}
    apply(raw, at, '');
  } catch (err) {
    if (err.busy) { clearTimeout(retry); retry = setTimeout(() => load(), 65e3); }
    if (cached) apply(cached.raw, cached.at, err.busy ? 'Forecast service busy' : 'Offline');
    else showError(err.busy ? 'The forecast service is busy. Trying again in about a minute.'
      : `Couldn't load the forecast (${err.message}). Check your connection.`);
  } finally { loading = false; }
}

addEventListener('hashchange', () => show());
addEventListener('click', e => { if (e.target.closest('.refresh')) { e.preventDefault(); load(true); } });
// refresh when the app comes back to the foreground after 30+ minutes
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  try { const c = JSON.parse(localStorage.getItem(KEY)); if (!c || Date.now() - c.at > 30 * 60e3) load(); } catch { load(); }
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
load();
}

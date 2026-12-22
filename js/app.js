(() => {
'use strict';
const C = window.InkCore, $ = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const css = `
:root{color-scheme:dark;--bg:#14120f;--panel:#1d1a16;--line:#37312a;--fg:#ece5da;--dim:#a89d8d;--hot:#e2a04a;--bad:#e07a5f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
header{padding:28px 24px 8px;max-width:1100px}h1{margin:0;font:600 26px/1.2 Georgia,serif}header p{margin:8px 0 0;color:var(--dim);max-width:70ch}
#bar{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 24px;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:end}
label{display:grid;gap:3px;font-size:13px;color:var(--dim)}select,input,button{font:inherit;color:var(--fg);background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:7px 10px;min-height:36px}
input[type=number]{width:90px}input[type=url]{width:min(420px,70vw)}button{cursor:pointer}button.go{background:var(--hot);color:#1b1206;border-color:var(--hot);font-weight:600}button:disabled{opacity:.45;cursor:default}
:focus-visible{outline:2px solid var(--hot);outline-offset:2px}
#status{padding:10px 24px;color:var(--dim);min-height:44px}#status.err{color:var(--bad)}
#verdict{margin:0 24px 14px;padding:14px 16px;background:var(--panel);border-radius:8px;max-width:1000px}#verdict:empty{display:none}#verdict b{font-size:17px}#verdict p{margin:4px 0 0;color:var(--dim)}
#grid{padding:0 24px 60px;display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(min(100%,440px),1fr))}
.card{margin:0}.card.big{grid-column:1/-1}.trio{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}.big .trio{grid-template-columns:1fr}.big .trio canvas{max-height:none}
canvas{width:100%;height:auto;display:block;background:#2a2620}figcaption{font-size:13px;color:var(--dim);display:flex;justify-content:space-between;gap:10px;padding:5px 0}
.tag{font-size:12px;color:var(--dim)}.hit{color:var(--hot)}
`;
document.head.append($('style', { textContent: css }));
const ui = {};
const field = (name, node, text) => { ui[name] = node; return $('label', {}, text, node); };
const opt = (v, t) => $('option', { value: v, textContent: t });
document.body.replaceChildren(
  $('header', {}, $('h1', { textContent: 'InkTab: read a Herculaneum scroll in a browser tab' }),
    $('p', { textContent: 'CT streams from the Vesuvius Challenge open data, ink models run on your own GPU. Nothing to install and nothing is uploaded. Every sheet is read twice, once with its layers reversed, because real ink should not survive that. Shapes that look equally convincing in both are the model guessing.' })),
  $('div', { id: 'bar' },
    field('src', $('select', {}, opt('atlas', 'ATLAS-15k patches'), opt('url', 'tifxyz from a URL'), opt('file', 'tifxyz from my computer')), 'Sheets from'),
    ui.lScroll = field('scroll', $('select', { disabled: true }, opt('', 'Loading…')), 'Scroll'),
    ui.lCount = field('count', $('input', { type: 'number', min: 1, max: 2000, value: 24 }), 'Patches'),
    ui.lUrl = field('url', $('input', { type: 'url', placeholder: 'https://…/segment.tifxyz' }), 'Folder with x.tif, y.tif, z.tif, meta.json'),
    ui.lFile = field('file', $('input', { type: 'file', multiple: true, accept: '.tif,.json' }), 'x.tif, y.tif, z.tif, meta.json'),
    ui.lVol = field('vol', $('input', { type: 'text', placeholder: 'from meta.json', size: 16 }), 'Scroll, if not in meta.json'),
    field('model', $('select', {}, ...Object.entries(C.MODELS).map(([k, m]) => opt(k, m.label))), 'Ink model'),
    field('depth', $('select', {}, opt('0', 'One depth window'), opt('-2,0,2', 'Average three (3× slower)')), 'Depth'),
    ui.go = $('button', { className: 'go', textContent: 'Find ink', disabled: true }), ui.stop = $('button', { textContent: 'Stop', disabled: true }), ui.csv = $('button', { textContent: 'Save scores (CSV)', disabled: true })),
  ui.status = $('div', { id: 'status', role: 'status' }), ui.verdict = $('section', { id: 'verdict' }), ui.grid = $('main', { id: 'grid' }));
const say = (t, err) => { ui.status.textContent = t; ui.status.className = err ? 'err' : ''; };

const atlas = new C.Atlas(); let results = [], ctl, volume, axis;
const volCache = {}; const openVolume = (s, id) => volCache[s + id] ??= C.Volume.open(s, id);
const mode = () => { const m = ui.src.value; ui.lScroll.hidden = ui.lCount.hidden = m !== 'atlas'; ui.lUrl.hidden = m !== 'url'; ui.lFile.hidden = m !== 'file'; ui.lVol.hidden = m === 'atlas'; ui.lScroll.style.display = ui.lCount.style.display = m === 'atlas' ? '' : 'none'; ui.lUrl.style.display = m === 'url' ? '' : 'none'; ui.lFile.style.display = m === 'file' ? '' : 'none'; ui.lVol.style.display = m === 'atlas' ? 'none' : ''; ui.go.disabled = !!ctl || (m === 'atlas' && !atlas.rows.length); };
ui.src.onchange = mode;

/** Turn the sheet so the scroll's height runs up and the view is from the written side. ATLAS grids need it; tifxyz keeps its own layout. */
function turn(sheet, keep) {
  if (keep) return { t: false, fx: false, fy: false };
  const d = (sx, sy) => { const { w, h, P } = sheet, v = [0, 0, 0]; for (let y = 8; y < h - 8; y += 6) for (let x = 8; x < w - 8; x += 6) { const a = (y - 5 * sy) * w + x - 5 * sx, b = (y + 5 * sy) * w + x + 5 * sx; if (P[0][a] === P[0][a] && P[0][b] === P[0][b]) for (let k = 0; k < 3; k++) v[k] += P[k][b] - P[k][a]; } const l = Math.hypot(...v) || 1; return v.map(q => q / l); };
  const u = d(1, 0), v = d(0, 1), n = sheet.normal.map(q => q * sheet.sign), right = [n[1], -n[0], 0].map(q => -q); // looking along -n with +z up
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], t = Math.abs(u[2]) > Math.abs(v[2]), X = t ? v : u, Y = t ? u : v;
  return { t, fx: dot(X, right) < 0, fy: Y[2] > 0 };
}
function paint(cv, r, kind, o) {
  const { W, H } = r, w = o.t ? H : W, h = o.t ? W : H; if (cv.width !== w) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d'), im = g.createImageData(w, h), d = new Uint32Array(im.data.buffer), src = kind === 'ct' ? r.ct : r.sum[kind];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = o.fx ? w - 1 - x : x, b = o.fy ? h - 1 - y : y, i = o.t ? a * W + b : b * W + a; if (!r.wt[i]) continue;
    // models were trained with label smoothing: "no ink" sits near 0.25, so stretch 0.25..0.8
    const v = kind === 'ct' ? Math.min(255, Math.max(0, (src[i] - 50) * 1.6)) : 235 - 235 * Math.min(1, Math.max(0, (src[i] / r.wt[i] - .25) / .55));
    d[y * w + x] = 0xff000000 | (v << 16) | (v << 8) | v;
  }
  g.putImageData(im, 0, 0);
}
function card(sheet, big) {
  const cv = [0, 1, 2].map(() => $('canvas', { width: 4, height: 3 })), cap = $('span', { textContent: sheet.id }), info = $('span', { className: 'tag', textContent: 'waiting' });
  const names = big ? ['Papyrus surface (CT)', 'Ink, layers in mesh order', 'Ink, layers flipped'] : ['Papyrus surface (CT)', 'Ink, true layer order', 'Same model, layers reversed'];
  const el = $('figure', { className: 'card' + (big ? ' big' : '') }, $('div', { className: 'trio' }, ...cv.map((c, i) => { c.title = names[i]; c.setAttribute('role', 'img'); c.setAttribute('aria-label', names[i] + ', ' + sheet.id); return $('div', {}, c, $('span', { className: 'tag', textContent: names[i] })); })), $('figcaption', {}, cap, info));
  ui.grid.append(el); let last = 0;
  return { el, info, draw(r, force) { const now = performance.now(); if (!force && now - last < 900) return; last = now; const o = turn(sheet, big), k = r.swap ? [1, 0] : [0, 1]; paint(cv[0], r, 'ct', o); paint(cv[1], r, k[0], o); paint(cv[2], r, k[1], o); } };
}
const pc = v => (100 * v).toFixed(1) + '%';
function verdict() {
  const R = results.filter(r => r.score); if (R.length < 2) return ui.verdict.replaceChildren();
  const f = R.filter(r => r.fwd > .03 && r.fwd > 3 * r.rev).length, b = R.filter(r => r.rev > .03 && r.rev > 3 * r.fwd).length, n = f + b, p = C.binomTail(f, n);
  const text = n < 8 ? 'Too few strong sheets to compare layer orders yet' : p < .001 ? 'The true layer order wins clearly' : p < .05 ? 'The true layer order leads slightly' : 'Not settled across these patches';
  const note = p < .05 && n >= 8 ? 'That is what real ink does, but it does not prove letters.' : 'Small patches often cannot settle this: PHerc. 211 has known text and still split 12 to 12 on 70 patches. A tie is not proof that there is no ink. Look at the first patches below: strong ink with 0% reversed is worth following.';
  ui.verdict.replaceChildren($('b', { textContent: text }), $('p', { textContent: `Strong in the true order only: ${f} sheets. Strong in the reversed order only: ${b}. A split this uneven happens by chance ${p < .0001 ? 'less than 0.01%' : pc(p)} of the time. ${note}` }));
}
/** Once enough sheets are in, find the scroll's axis and make sure "true order" starts at the written side for all of them. */
function reface() {
  if (results.length < 12) return; axis = C.fitAxis(results.map(r => r.sheet));
  for (const r of results) { const old = r.sheet.sign; const s0 = r.sheet.signRun; r.sheet.faceAxis(axis(r.sheet.mean[2])); r.swap = r.sheet.sign !== s0; [r.fwd, r.rev] = r.swap ? [r.score[1], r.score[0]] : r.score; if (old !== r.sheet.sign) r.card.draw(r, true); label(r); }
}
const label = r => { r.card.info.textContent = r.big ? `ink ${pc(r.fwd)} in mesh order, ${pc(r.rev)} flipped` : `ink ${pc(r.fwd)}, reversed ${pc(r.rev)}`; r.card.info.className = 'tag' + (r.fwd > .03 && r.fwd > 3 * r.rev ? ' hit' : ''); };

async function run() {
  ctl = new AbortController(); ui.go.disabled = true; ui.stop.disabled = false; ui.csv.disabled = true; results = []; ui.grid.replaceChildren(); verdict();
  const t0 = performance.now(), b0 = C.stats.bytes, opts = { model: ui.model.value, shifts: ui.depth.value.split(',').map(Number), signal: ctl.signal };
  try {
    say('Loading the ink model (38 MB, first time only)…'); await C.loadModel(opts.model);
    let jobs, big = false;
    if (ui.src.value === 'atlas') {
      const rows = atlas.rows.filter(r => r.scroll === ui.scroll.value).sort((a, b) => a.centre[2] - b.centre[2]), n = Math.min(rows.length, Math.max(1, +ui.count.value || 24));
      volume = await openVolume(ui.scroll.value, rows[0].volume); jobs = Array.from({ length: n }, (_, i) => () => atlas.sheet(rows[Math.floor(i * rows.length / n)]));
    } else {
      big = true; let s;
      if (ui.src.value === 'url') s = await C.tifxyzFromUrl(ui.url.value.trim());
      else { const f = {}; for (const x of ui.file.files) f[x.name.toLowerCase()] = await x.arrayBuffer(); for (const k of ['x.tif', 'y.tif', 'z.tif', 'meta.json']) if (!f[k]) throw Error('Missing ' + k + '. Select all four files together.'); s = await C.tifxyz(f); }
      const m = s.meta, scroll = ui.vol.value.trim() || m.scroll_source; if (!scroll) throw Error('meta.json does not name the scroll. Type it, for example PHerc0358.');
      volume = await openVolume(scroll, (m.volume || m.target_volume || '').match(/\d{14}/)?.[0]); jobs = [async () => s];
    }
    let next = 0, done = 0; const total = jobs.length;
    const tick = extra => say(`${done} of ${total} sheets${extra || ''} · ${((C.stats.bytes - b0) / 1e6).toFixed(0)} MB streamed · ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    const one = async () => {
      while (next < total && !ctl.signal.aborted) {
        const job = jobs[next++]; let c;
        try {
          const sheet = await job(), mid = axis ? axis(sheet.mean[2]) : [volume.shape[2] / 2, volume.shape[1] / 2]; if (!big) sheet.faceAxis(mid); sheet.signRun = sheet.sign; c = card(sheet, big);
          const r = await C.detect(volume, sheet, { ...opts, ahead: big ? 8 : 4, onTile: q => { c.info.textContent = `${q.done} of ${q.total} tiles`; c.draw(q); tick(big ? `, ${q.done} of ${q.total} tiles` : ''); } });
          Object.assign(r, { sheet, card: c, big, fwd: r.score[0], rev: r.score[1] }); c.draw(r, true); results.push(r); label(r); if (!big) { reface(); verdict(); }
        } catch (e) { console.error(e); if (c) c.info.textContent = 'failed: ' + e.message; else throw e; }
        done++; tick();
      }
    };
    axis = null; await Promise.all(Array.from({ length: big ? 1 : 5 }, one));
    if (!big) { results.sort((a, b) => (b.fwd - b.rev) - (a.fwd - a.rev)); ui.grid.append(...results.map(r => r.card.el)); }
    say(`${ctl.signal.aborted ? 'Stopped' : 'Finished'}: ${results.length} ${results.length === 1 ? 'sheet' : 'sheets'}, ${((C.stats.bytes - b0) / 1e6).toFixed(0)} MB streamed, ${((performance.now() - t0) / 1000).toFixed(0)} s.${big ? ' A mesh can face either way, so letters appear in only one of the two ink maps.' : ' Sorted by ink minus reversed.'}`);
  } catch (e) { console.error(e); say(e.message, true); }
  ctl = null; ui.stop.disabled = true; ui.csv.disabled = !results.length; mode();
}
ui.go.onclick = run; ui.stop.onclick = () => ctl?.abort();
ui.csv.onclick = () => { const t = ['id,model,volume,x,y,z,ink_fraction,reversed_fraction', ...results.map(r => [r.id, ui.model.value, volume.name, ...r.sheet.mean.map(Math.round), r.fwd.toFixed(5), r.rev.toFixed(5)].join(','))].join('\n'); const a = $('a', { href: URL.createObjectURL(new Blob([t], { type: 'text/csv' })), download: 'inktab-scores.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e3); };
window.InkTab = { run, atlas, ui, get results() { return results; } };

mode();
if (!navigator.gpu) say('This browser has no WebGPU. Open this page in a current Chrome or Edge.', true);
else {
  say('Reading the ATLAS-15k index…');
  atlas.index(p => say(`Reading the ATLAS-15k index… ${Math.round(100 * p)}%`)).then(rows => {
    const n = {}; for (const r of rows) (n[r.scroll] ??= [0, 0])[0]++, n[r.scroll][1] += r.area;
    ui.scroll.replaceChildren(...Object.keys(n).sort().map(s => opt(s, `${s.replace('PHerc', 'PHerc. ')} (${n[s][0]} patches, ${n[s][1].toFixed(0)} cm²)`))); ui.scroll.value = 'PHerc0841'; ui.scroll.disabled = false; mode();
    say('Ready. PHerc. 841 is selected first because its text is already known, so you can see what real ink looks like.');
  }).catch(e => say('Could not read the ATLAS-15k index: ' + e.message + '. You can still load a tifxyz.', true));
}
})();

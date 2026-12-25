(() => {
'use strict';
const C = window.InkCore, $ = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const css = `
:root{color-scheme:dark;--bg:#14120f;--panel:#1d1a16;--line:#37312a;--fg:#ece5da;--dim:#a89d8d;--hot:#e2a04a;--bad:#e07a5f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
header{padding:28px 24px 8px;max-width:1100px}h1{margin:0;font:600 26px/1.2 Georgia,serif}header p{margin:8px 0 0;color:var(--dim);max-width:70ch}
#bar{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 24px;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:end}
label{display:grid;gap:3px;font-size:13px;color:var(--dim)}select,input,textarea,button{font:inherit;color:var(--fg);background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:7px 10px;min-height:36px}
input[type=number]{width:90px}textarea{width:min(460px,80vw);height:36px;min-height:36px;resize:vertical;white-space:pre;overflow-x:hidden}textarea:focus{height:92px}button{cursor:pointer}button.go{background:var(--hot);color:#1b1206;border-color:var(--hot);font-weight:600}button:disabled{opacity:.45;cursor:default}
:focus-visible{outline:2px solid var(--hot);outline-offset:2px}
#status{padding:10px 24px;color:var(--dim);min-height:44px}#status.err{color:var(--bad)}
#verdict{margin:0 24px 14px;padding:14px 16px;background:var(--panel);border-radius:8px;max-width:1000px}#verdict:empty{display:none}#verdict b{font-size:17px}#verdict p{margin:4px 0 0;color:var(--dim)}
#grid{padding:0 24px 60px;display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(min(100%,440px),1fr))}
.card{margin:0}.card.big{grid-column:1/-1}.trio{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}.big .trio{grid-template-columns:1fr}.big .trio canvas{max-height:none}
canvas{width:100%;height:auto;display:block;background:#2a2620}figcaption{font-size:13px;color:var(--dim);display:flex;justify-content:space-between;gap:10px;padding:5px 0}
.card a{color:var(--hot);font-size:12px;margin-left:10px}.tag{font-size:12px;color:var(--dim)}.hit{color:var(--hot)}
`;
document.head.append($('style', { textContent: css }));
const ui = {};
const field = (name, node, text) => { ui[name] = node; return $('label', {}, text, node); };
const opt = (v, t) => $('option', { value: v, textContent: t });
document.body.replaceChildren(
  $('header', {}, $('h1', { textContent: 'InkTab: read a Herculaneum scroll in a browser tab' }),
    $('p', { textContent: 'CT streams from the Vesuvius Challenge open data, ink models run on your own GPU. Nothing to install and nothing is uploaded. Every sheet is read twice, once with its layers reversed, because real ink should not survive that. Shapes that look equally convincing in both are the model guessing.' })),
  $('div', { id: 'bar' },
    field('src', $('select', {}, opt('atlas', 'ATLAS-15k patches'), opt('seg', 'Published segments'), opt('url', 'tifxyz from links'), opt('file', 'tifxyz from my computer')), 'Sheets from'),
    ui.lScroll = field('scroll', $('select', { disabled: true }, opt('', 'Loading…')), 'Scroll'),
    ui.lCount = field('count', $('input', { type: 'number', min: 1, max: 2000, value: 24 }), 'Patches'),
    ui.lSs = field('ss', $('select', { disabled: true }, opt('', 'Loading…')), 'Scroll'),
    ui.lSeg = field('seg', $('select', { disabled: true }, opt('', 'Loading…')), 'Segment'),
    ui.lUrl = field('url', $('textarea', { rows: 1, spellcheck: false, placeholder: 'https://…/segment.tifxyz' }), 'tifxyz folders, one link per line, or a GitHub folder of meshes'),
    ui.lFile = field('file', $('input', { type: 'file', multiple: true, accept: '.tif,.json' }), 'x.tif, y.tif, z.tif, meta.json'),
    ui.lVol = field('vol', $('input', { type: 'text', placeholder: 'found in the link', size: 16 }), 'Scroll, if not in the link'),
    field('model', $('select', {}, ...Object.entries(C.MODELS).map(([k, m]) => opt(k, m.label))), 'Ink model'),
    field('depth', $('select', {}, opt('0', 'One depth, fastest'), opt('-4,-2,0,2,4', 'Five depths, 5× slower'), opt('-6,-4,-2,0,2,4,6', 'Seven, for rough meshes, 7× slower')), 'Depth'),
    ui.go = $('button', { className: 'go', textContent: 'Find ink', disabled: true }), ui.stop = $('button', { textContent: 'Stop', disabled: true }), ui.csv = $('button', { textContent: 'Save scores (CSV)', disabled: true }),
    ui.png = $('button', { textContent: 'Save ink map (PNG)', hidden: true })),
  ui.status = $('div', { id: 'status', role: 'status' }), ui.verdict = $('section', { id: 'verdict' }), ui.grid = $('main', { id: 'grid' }));
const say = (t, err) => { ui.status.textContent = t; ui.status.className = err ? 'err' : ''; };

const atlas = new C.Atlas(); let results = [], ctl, volume, axis;
const volCache = {}; const openVolume = (s, id) => volCache[s + id] ??= C.Volume.open(s, id);
const READY = 'Ready. PHerc. 841 is selected first because its text is already known, so you can see what real ink looks like.';
const only = { atlas: ['lScroll', 'lCount'], seg: ['lSs', 'lSeg'], url: ['lUrl', 'lVol'], file: ['lFile', 'lVol'] };
const mode = hint => {
  const m = ui.src.value; for (const k in only) for (const e of only[k]) { ui[e].hidden = !only[m].includes(e); ui[e].style.display = only[m].includes(e) ? '' : 'none'; }
  if (m === 'seg') loadPublished(); if (hint && !ctl) say({ atlas: atlas.rows.length ? READY : ui.status.textContent, seg: 'These segments come with a published ink map, so you can check this page against it. Large ones take several minutes; you can stop at any time.', url: 'Paste one link or many. A GitHub folder works too: every tifxyz mesh inside it is read, one after another.', file: 'Select the four files of a tifxyz folder.' }[m]); ui.go.disabled = !!ctl || (m === 'atlas' && !atlas.rows.length) || (m === 'seg' && !segs.length);
};
// the bucket's own segments: list scrolls once, then the segments of the chosen one
let segs = [], pubList;
const fail = e => say('Could not list the published segments: ' + e.message, true);
const loadPublished = () => pubList ??= C.published.scrolls().then(q => { ui.ss.replaceChildren(...q.map(([n, k]) => opt(n, `${n.replace('PHerc', 'PHerc. ')} (${k})`))); ui.ss.value = q.some(x => x[0] === 'PHerc0306B') ? 'PHerc0306B' : q[0][0]; ui.ss.disabled = false; return pickScroll(); }).catch(e => { pubList = null; fail(e); });
const pickScroll = async () => {
  const want = ui.ss.value; segs = []; ui.seg.disabled = true; ui.seg.replaceChildren(opt('', 'Loading…')); mode();
  const got = await C.published.segments(want); if (ui.ss.value !== want) return; segs = got;
  ui.seg.replaceChildren(...(got.length ? got.map((g, i) => opt(i, g.id)) : [opt('', 'None on a 7-11 µm scan')])); ui.seg.disabled = !got.length; mode();
};
ui.ss.onchange = () => pickScroll().catch(fail);
ui.src.onchange = () => mode(true);
ui.model.onchange = () => { const own = !!C.MODELS[ui.model.value].ownDepth; ui.depth.disabled = own; if (own) ui.depth.value = '0'; };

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
function card(sheet, big, map, other) {
  const cv = [0, 1, 2].map(() => $('canvas', { width: 4, height: 3 })), cap = $('span', { textContent: sheet.id }), info = $('span', { className: 'tag', textContent: 'waiting' });
  const names = big ? ['Papyrus surface (CT)', 'Ink, layers in mesh order', 'Ink, layers flipped'] : ['Papyrus surface (CT)', 'Ink, true layer order', 'Same model, layers reversed'];
  const el = $('figure', { className: 'card' + (big ? ' big' : '') }, $('div', { className: 'trio' }, ...cv.map((c, i) => { c.title = names[i]; c.setAttribute('role', 'img'); c.setAttribute('aria-label', names[i] + ', ' + sheet.id); return $('div', {}, c, $('span', { className: 'tag', textContent: names[i] })); })), $('figcaption', {}, cap, info));
  if (big) [...el.querySelectorAll('.trio > div')].forEach((d, i) => { d.style.order = [4, 1, 2][i]; }); // ink maps first
  if (map) { // the published map for the same model, same grid and same grey scale
    const pv = $('canvas', { width: 4, height: 1 }), box = $('div', {}, pv, $('span', { className: 'tag', textContent: other ? `Published map by another model, ${C.MODELS[other].label} (Vesuvius Challenge)` : 'Published map, same model (Vesuvius Challenge)' })); box.style.order = 3; pv.setAttribute('role', 'img'); pv.setAttribute('aria-label', 'Published ink map of ' + sheet.id); el.firstChild.append(box);
    map.then(t => { if (!t) return box.remove(); pv.width = t.w; pv.height = t.h; const g = pv.getContext('2d'), im = g.createImageData(t.w, t.h), d = new Uint32Array(im.data.buffer); for (let i = 0; i < d.length; i++) { const v = 235 - 235 * Math.min(1, Math.max(0, (t.data[i] / 255 - .25) / .55)); d[i] = 0xff000000 | (v << 16) | (v << 8) | v; } g.putImageData(im, 0, 0); });
  }
  ui.grid.append(el); let last = 0;
  return { el, info, cv, draw(r, force) { const now = performance.now(); if (!force && now - last < 900) return; last = now; const o = turn(sheet, big), k = r.swap ? [1, 0] : [0, 1]; paint(cv[0], r, 'ct', o); paint(cv[1], r, k[0], o); paint(cv[2], r, k[1], o); } };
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
const label = r => { r.card.info.textContent = r.big ? `${r.match ? `match with the published map: r = ${Math.max(...r.match).toFixed(3)} (${r.match[1] > r.match[0] ? 'flipped' : 'mesh'} order) · ` : ''}ink ${pc(r.fwd)} in mesh order, ${pc(r.rev)} flipped` : `ink ${pc(r.fwd)}, reversed ${pc(r.rev)}`; r.card.info.className = 'tag' + (r.fwd > .03 && r.fwd > 3 * r.rev ? ' hit' : ''); };

/** In a long list, keep the full-size ink map as a compressed PNG link, shrink the canvases and let go of the big arrays. */
async function pack(r) {
  const flip = r.rev > r.fwd, cv = r.card.cv, png = await new Promise(ok => cv[flip ? 2 : 1].toBlob(ok));
  if (png) r.card.info.after($('a', { href: URL.createObjectURL(png), download: fileName(r, flip), textContent: 'Save ink map (PNG)' }));
  for (const c of cv) { const k = Math.min(1, 1600 / c.width), t = $('canvas', { width: Math.max(1, Math.round(c.width * k)), height: Math.max(1, Math.round(c.height * k)) }), g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); c.width = t.width; c.height = t.height; c.getContext('2d').drawImage(t, 0, 0); }
  for (const k of ['sum', 'wt', 'ct', 'mask', 'ink']) r[k] = null; r.sheet = { mean: r.sheet.mean };
}
const fileName = (r, flip) => `${r.id.replace(/[^\w.-]+/g, '_')}_${ui.model.value}_${flip ? 'flipped' : 'mesh-order'}.png`;

const short = link => decodeURIComponent(link).split('/').slice(-2).join(' ');
async function run() {
  if (ctl) return;
  ctl = new AbortController(); ui.go.disabled = true; ui.stop.disabled = false; ui.csv.disabled = true; ui.png.hidden = true; results = []; ui.grid.replaceChildren(); verdict();
  const t0 = performance.now(), b0 = C.stats.bytes, opts = { model: ui.model.value, shifts: ui.depth.value.split(',').map(Number), signal: ctl.signal };
  try {
    say('Loading the ink model…'); const size = C.MODELS[opts.model].mb || 38; await C.loadModel(opts.model, p => say(p < 1 ? `Loading the ink model… ${Math.round(size * p)} of ${size} MB` : 'Preparing the ink model for your GPU…'));
    say(ui.src.value === 'atlas' ? 'Fetching the first patches… the first ones take longest' : 'Looking for meshes…'); let jobs, map, other, names, big = false, skipped = 0;
    if (ui.src.value === 'atlas') {
      const rows = atlas.rows.filter(r => r.scroll === ui.scroll.value).sort((a, b) => a.centre[2] - b.centre[2]), n = Math.min(rows.length, Math.max(1, +ui.count.value || 24));
      volume = await openVolume(ui.scroll.value, rows[0].volume); jobs = Array.from({ length: n }, (_, i) => () => atlas.sheet(rows[Math.floor(i * rows.length / n)]));
    } else {
      big = true; const pub = ui.src.value === 'seg' ? segs[+ui.seg.value] : null, links = pub ? [pub.mesh] : ui.src.value === 'url' ? await C.findMeshes(ui.url.value) : null;
      if (links && !links.length) throw Error('Paste a link to a folder with x.tif, y.tif, z.tif and meta.json.');
      const place = async (s, link) => { // which scroll and scan the mesh belongs to
        const m = s.meta, scroll = (pub ? ui.ss.value : ui.vol.value.trim()) || m.scroll_source || `${link} ${m.volume || ''} ${m.uuid || ''}`.match(/PHerc[A-Za-z0-9]+/)?.[0]; if (!scroll) throw Error('Neither the link nor meta.json names the scroll. Type it, for example PHerc0358.');
        s.volume = volume = await openVolume(scroll, link.match(/-on-(\d{14})/)?.[1] || [m.volume, m.target_volume, m.source_volume].join(' ').match(/\d{14}/)?.[0]); return s;
      };
      names = links?.map(short); if (links) jobs = links.map(link => async () => {
        const s = await C.tifxyzFromUrl(link);
        if (pub) { s.id = pub.id; other = pub.maps[opts.model] ? null : 'argus-v3'; const u = pub.maps[other || opts.model]; map = !u || s.W * s.H > 6e7 ? null : fetch(u).then(q => q.arrayBuffer()).then(C.readTiff).catch(e => (console.error(e), null)); }
        else if (links.length > 1) s.id = short(link);
        return place(s, link);
      });
      else { const f = {}; for (const x of ui.file.files) f[x.name.toLowerCase()] = await x.arrayBuffer(); for (const k of ['x.tif', 'y.tif', 'z.tif', 'meta.json']) if (!f[k]) throw Error('Missing ' + k + '. Select all four files together.'); jobs = [async () => place(await C.tifxyz(f), '')]; }
    }
    let next = 0, done = 0; const total = jobs.length, many = big && total > 1, wake = big ? await navigator.wakeLock?.request('screen').catch(() => null) : null;
    const tick = extra => say(`${done} of ${total} sheets${extra || ''} · ${((C.stats.bytes - b0) / 1e6).toFixed(0)} MB streamed · ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    const one = async () => {
      while (next < total && !ctl.signal.aborted) {
        const at = next, job = jobs[next++]; let c;
        try {
          const sheet = await job();
          if (!big) sheet.faceAxis(axis ? axis(sheet.mean[2]) : [volume.shape[2] / 2, volume.shape[1] / 2]); sheet.signRun = sheet.sign; c = card(sheet, big, map, other); if (big) tick(', streaming the first tiles');
          const r = await C.detect(sheet.volume || volume, sheet, { ...opts, ahead: C.MODELS[opts.model].ownDepth ? 2 : big ? 8 : 4, onTile: q => { c.info.textContent = `${q.done} of ${q.total} tiles`; c.draw(q); tick(big ? `, ${q.done} of ${q.total} tiles` : ''); } });
          Object.assign(r, { sheet, card: c, big, fwd: r.score[0], rev: r.score[1] }); c.draw(r, true); results.push(r); if (map && !other) { const t = await map; if (t) r.match = C.agreement(r, t); } label(r); if (big) { const k = r.match ? r.match[1] > r.match[0] : r.rev > r.fwd, d = c.el.querySelectorAll('.trio > div'); d[1].style.order = k ? 3 : 1; d[2].style.order = k ? 1 : 3; if (d[3]) d[3].style.order = 2; } r.vol = (sheet.volume || volume).name; if (many) await pack(r); ui.csv.disabled = false; if (!big) { reface(); verdict(); }
        } catch (e) { console.error(e); if (c) c.info.textContent = 'failed: ' + e.message; else if (many) { skipped++; ui.grid.append($('figure', { className: 'card big' }, $('figcaption', {}, $('span', { textContent: names[at] }), $('span', { className: 'tag', textContent: 'skipped: ' + e.message })))); } else throw e; }
        done++; tick();
      }
    };
    axis = null; await Promise.all(Array.from({ length: big ? 1 : 5 }, one));
    wake?.release();
    if (many) { results.sort((a, b) => Math.abs(b.fwd - b.rev) - Math.abs(a.fwd - a.rev)); ui.grid.prepend(...results.map(r => r.card.el)); }
    if (!big) { results.sort((a, b) => (b.fwd - b.rev) - (a.fwd - a.rev)); ui.grid.append(...results.map(r => r.card.el)); }
    say(`${ctl.signal.aborted ? 'Stopped' : 'Finished'}: ${results.length} ${results.length === 1 ? 'sheet' : 'sheets'}${skipped ? `, ${skipped} skipped` : ''}, ${((C.stats.bytes - b0) / 1e6).toFixed(0)} MB streamed, ${((performance.now() - t0) / 1000).toFixed(0)} s.${many ? ' Sorted by how one-sided the ink is.' : big ? ' A mesh can face either way, so letters appear in only one of the two ink maps.' : ' Sorted by ink minus reversed.'}`);
  } catch (e) { console.error(e); say(e.message, true); }
  ctl = null; ui.stop.disabled = true; ui.csv.disabled = !results.length; const one1 = results.length === 1 && results[0].big && !!results[0].sum; ui.png.hidden = !one1; mode();
}
ui.go.onclick = run; ui.stop.onclick = () => ctl?.abort();
const save = (blob, name) => { const a = $('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5e3); };
ui.csv.onclick = () => save(new Blob([['id,model,volume,x,y,z,ink_fraction,reversed_fraction', ...results.map(r => [r.id, ui.model.value, r.vol, ...r.sheet.mean.map(Math.round), r.fwd.toFixed(5), r.rev.toFixed(5)].join(','))].join('\n')], { type: 'text/csv' }), 'inktab-scores.csv');
// the layer order with more ink, one pixel per voxel, same grey scale as on screen
ui.png.onclick = () => { const r = results[0], flip = r.rev > r.fwd; r.card.cv[flip ? 2 : 1].toBlob(b => save(b, fileName(r, flip))); };
window.InkTab = { run, atlas, ui, get results() { return results; } };

mode();
if (!navigator.gpu) say('This browser has no WebGPU. Open this page in a current Chrome or Edge.', true);
else {
  say('Reading the ATLAS-15k index…');
  atlas.index(p => { if (ui.src.value === 'atlas') say(`Reading the ATLAS-15k index… ${Math.round(100 * p)}%`); }).then(rows => {
    const n = {}; for (const r of rows) (n[r.scroll] ??= [0, 0])[0]++, n[r.scroll][1] += r.area;
    ui.scroll.replaceChildren(...Object.keys(n).sort().map(s => opt(s, `${s.replace('PHerc', 'PHerc. ')} (${n[s][0]} patches, ${n[s][1].toFixed(0)} cm²)`))); ui.scroll.value = 'PHerc0841'; ui.scroll.disabled = false; mode();
    if (ui.src.value === 'atlas') say(READY);
  }).catch(e => say('Could not read the ATLAS-15k index: ' + e.message + '. You can still load a tifxyz.', true));
}
})();

/* Reader V5 by Domenico Russo (code MIT, Copyright (c) 2026 Domenico Russo; weights CC BY-NC 4.0). https://github.com/DomRusso2/reader-v5
   This file: fills a weight-free graph with the weights from the author's own file.
   The file is read as plain numbers. Its pickle is only scanned for names and positions; nothing in it is ever run. */
(root => {
const half = (() => { const t = new Float32Array(65536); for (let i = 0; i < 65536; i++) { const s = i >> 15 ? -1 : 1, e = i >> 10 & 31, f = i & 1023; t[i] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15); } return t; })();
const td = new TextDecoder();
/** {name: [start, size]} of a stored (uncompressed) zip */
function zip(u) {
  const v = new DataView(u.buffer, u.byteOffset, u.length), out = {}; let e = u.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw Error('Not a zip file');
  let n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true);
  if (p === 0xffffffff || n === 0xffff) { const q = Number(v.getBigUint64(e - 20 + 8, true)); n = Number(v.getBigUint64(q + 32, true)); p = Number(v.getBigUint64(q + 48, true)); }
  for (let i = 0; i < n; i++) { if (v.getUint32(p, true) !== 0x02014b50) throw Error('Damaged zip index'); if (v.getUint16(p + 10, true)) throw Error('Compressed zip entries are not supported');
    const size = v.getUint32(p + 24, true), a = v.getUint16(p + 28, true), b = v.getUint16(p + 30, true), c = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true), name = td.decode(u.subarray(p + 46, p + 46 + a)); out[name.replace(/^[^/]*\//, '')] = [at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), size]; p += 46 + a + b + c; }
  return out;
}
/** A reader for the few pickle codes a PyTorch state dict uses. Classes are kept as names and never called. */
function unpickle(u) {
  const v = new DataView(u.buffer, u.byteOffset, u.length), S = [], memo = []; let p = 0; const M = Symbol('mark'), pop = () => { const o = []; let x; while ((x = S.pop()) !== M) o.unshift(x); return o; }, str = n => { const s = td.decode(u.subarray(p, p + n)); p += n; return s; }, line = () => { const a = p; while (u[p] !== 10) p++; return td.decode(u.subarray(a, p++)); };
  for (;;) { const c = u[p++]; switch (c) {
    case 0x80: p++; break; case 0x7d: S.push(new Map()); break; case 0x5d: S.push([]); break; case 0x29: S.push([]); break; case 0x28: S.push(M); break; case 0x4e: S.push(null); break; case 0x88: S.push(true); break; case 0x89: S.push(false); break;
    case 0x58: { const n = v.getUint32(p, true); p += 4; S.push(str(n)); break; } case 0x8c: S.push(str(u[p++])); break;
    case 0x71: memo[u[p++]] = S.at(-1); break; case 0x72: memo[v.getUint32(p, true)] = S.at(-1); p += 4; break; case 0x94: memo.push(S.at(-1)); break; case 0x68: S.push(memo[u[p++]]); break; case 0x6a: S.push(memo[v.getUint32(p, true)]); p += 4; break;
    case 0x4b: S.push(u[p++]); break; case 0x4d: S.push(v.getUint16(p, true)); p += 2; break; case 0x4a: S.push(v.getInt32(p, true)); p += 4; break; case 0x47: S.push(v.getFloat64(p, false)); p += 8; break; case 0x8a: { const n = u[p++]; let r = 0; for (let i = 0; i < n; i++) r += u[p + i] * 256 ** i; p += n; S.push(r); break; }
    case 0x63: S.push({ cls: line() + '.' + line() }); break; case 0x93: { const n = S.pop(), m = S.pop(); S.push({ cls: m + '.' + n }); break; }
    case 0x74: S.push(pop()); break; case 0x85: S.push([S.pop()]); break; case 0x86: { const b = S.pop(), a = S.pop(); S.push([a, b]); break; } case 0x87: { const d = S.pop(), b = S.pop(), a = S.pop(); S.push([a, b, d]); break; }
    case 0x51: S.push({ storage: S.pop() }); break;
    case 0x52: { const a = S.pop(), f = S.pop(); if (f.cls === 'torch._utils._rebuild_tensor_v2') S.push({ type: a[0].storage[1].cls, key: a[0].storage[2], offset: a[1], size: a[2], stride: a[3] }); else if (f.cls === 'collections.OrderedDict') S.push(new Map()); else throw Error('Unexpected object in the weights file: ' + f.cls); break; }
    case 0x73: { const b = S.pop(), a = S.pop(); S.at(-1).set(a, b); break; } case 0x75: { const a = pop(); for (let i = 0; i < a.length; i += 2) S.at(-1).set(a[i], a[i + 1]); break; } case 0x65: S.at(-2); { const a = pop(); S.at(-1).push(...a); } break; case 0x61: { const a = S.pop(); S.at(-1).push(a); break; }
    case 0x62: S.pop(); break; case 0x2e: return S.pop(); default: throw Error('Unexpected code in the weights file: 0x' + c.toString(16)); } }
}
const vb = n => { const o = []; while (n > 127) { o.push(n % 128 | 128); n = Math.floor(n / 128); } o.push(n); return Uint8Array.from(o); };
/** file: Uint8Array of reader-v5.pt; graph: Uint8Array; slots: [[initializer index, weight name, 1 if a 3D kernel], ...]. Returns {model, priors}. */
function build(file, graph, slots) {
  const z = zip(file), top = unpickle(file.slice(z['data.pkl'][0], z['data.pkl'][0] + z['data.pkl'][1])); if (top.get('format') !== 'reader-v5') throw Error('Not a Reader V5 file');
  if (Math.abs(top.get('w_volumetric') - .8) > 1e-9 || Math.abs(top.get('w_plain') - .55) > 1e-9) throw Error('This Reader V5 file mixes its networks differently from the graph');
  const sd = top.get('state_dict'), tensor = name => { const t = sd.get(name); if (!t) throw Error('Missing weight ' + name); const n = t.size.reduce((a, b) => a * b, 1); let s = 1; for (let i = t.size.length; i--;) { if (t.size[i] > 1 && t.stride[i] !== s) throw Error('Unexpected layout of ' + name); s *= t.size[i]; }
    const a = z['data/' + t.key][0], o = new Float32Array(n); if (t.type === 'torch.HalfStorage') { const q = new Uint16Array(file.slice(a + 2 * t.offset, a + 2 * (t.offset + n)).buffer); for (let i = 0; i < n; i++) o[i] = half[q[i]]; } else if (t.type === 'torch.FloatStorage') o.set(new Float32Array(file.slice(a + 4 * t.offset, a + 4 * (t.offset + n)).buffer)); else throw Error('Unexpected number type ' + t.type); return { o, size: t.size }; };
  const at = new Map(slots.map(s => [s[0], s])), u = graph, vr = q => { let r = 0, m = 1, b; do { b = u[q++]; r += (b & 127) * m; m *= 128; } while (b & 128); return [r, q]; }; let q = 0, ga = 0, gb = 0, gs = 0;
  while (q < u.length) { const st = q; let k, n; [k, q] = vr(q); if ((k & 7) === 0) [, q] = vr(q); else { [n, q] = vr(q); if (k >> 3 === 7) { gs = st; ga = q; gb = q + n; } q += n; } }
  const parts = []; let idx = 0; q = ga;
  while (q < gb) { const st = q; let k, n; [k, q] = vr(q); if ((k & 7) === 0) { [, q] = vr(q); parts.push(u.subarray(st, q)); continue; } [n, q] = vr(q); const c = q; q += n;
    if (k >> 3 === 5) { const m = at.get(idx++); if (m) { let { o, size } = tensor(m[1]); if (m[2]) { const [A, B, D] = size, R = size[3] * size[4], w = new Float32Array(o.length); for (let a = 0; a < A; a++) for (let b = 0; b < B; b++) for (let d = 0; d < D; d++) w.set(o.subarray(((a * B + b) * D + d) * R, ((a * B + b) * D + d + 1) * R), ((a * D + d) * B + b) * R); o = w; } const raw = new Uint8Array(o.buffer), h = vb(raw.length); parts.push(Uint8Array.of(42), vb(n + 1 + h.length + raw.length), u.subarray(c, q), Uint8Array.of(74), h, raw); continue; } }
    parts.push(u.subarray(st, q)); }
  const len = parts.reduce((t, x) => t + x.length, 0), hd = vb(len), model = new Uint8Array(gs + 1 + hd.length + len + u.length - gb); model.set(u.subarray(0, gs)); model[gs] = 58; model.set(hd, gs + 1); let p = gs + 1 + hd.length; for (const x of parts) { model.set(x, p); p += x.length; } model.set(u.subarray(gb), p);
  const prior = f => { const s = Math.min(14, Math.max(1.5, Math.exp(tensor(f + '.log_prior_sigma').o[0]))); return Float32Array.from({ length: 13 }, (_, i) => .5 * ((i - 6) / s) ** 2); };
  return { model, priors: [prior('focus_volumetric'), prior('focus_planar')], weights: sd.size };
}
/** The author's normalisation: clip to the 1st-99th percentile of every 23rd voxel, centre on the median, scale by the MAD; empty voxels stay 0. */
function normalise(v) {
  const pct = (s, p) => { const k = (s.length - 1) * p, i = Math.floor(k), j = Math.min(i + 1, s.length - 1); return s[i] + (s[j] - s[i]) * (k - i); }, all = [], full = [];
  for (let i = 0; i < v.length; i += 23) { all.push(v[i]); if (v[i]) full.push(v[i]); }
  const masked = full.length >= 64, q = Float64Array.from(masked ? full : all).sort(), lo = pct(q, .01), hi = pct(q, .99), cl = a => Math.min(hi, Math.max(lo, a)); for (let i = 0; i < q.length; i++) q[i] = cl(q[i]);
  const med = pct(q, .5); let s = 1.4826 * pct(Float64Array.from(q, a => Math.abs(a - med)).sort(), .5); if (!(s > 1e-6)) { const m = q.reduce((a, b) => a + b, 0) / q.length; s = Math.max(Math.sqrt(q.reduce((a, b) => a + (b - m) ** 2, 0) / q.length), 1); }
  const lut = Float32Array.from({ length: 256 }, (_, a) => masked && !a ? 0 : (cl(a) - med) / s), o = new Float32Array(v.length); for (let i = 0; i < o.length; i++) o[i] = lut[v[i]]; return o;
}
/** The author's tile weights along one side: a Gaussian that fades out over the last 24 pixels. */
const blend = (S = 384) => { const g = Float32Array.from({ length: S }, (_, i) => Math.exp(-.5 * ((2 * i / (S - 1) - 1) / .38) ** 2)); for (let i = 0; i < 24; i++) { const e = Math.max(.5 * (1 - Math.cos(Math.PI * i / 23)), 1e-3); g[i] *= e; g[S - 1 - i] *= e; } return g.map(a => Math.max(a, 1e-4)); };
root.ReaderV5 = { build, normalise, blend };
})(typeof window === 'undefined' ? globalThis : window);

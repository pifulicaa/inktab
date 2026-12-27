/* InkTab core: read Herculaneum CT from the public bucket, render a sheet, run ink models on WebGPU.
   MIT licence. No build step, no server. */
(() => {
'use strict';
const BUCKET = 'vesuvius-challenge-open-data';
// Chrome allows 6 connections per host. The bucket answers on several official names.
const HOSTS = [
  `https://${BUCKET}.s3.us-east-1.amazonaws.com`, `https://${BUCKET}.s3.amazonaws.com`,
  `https://${BUCKET}.s3.dualstack.us-east-1.amazonaws.com`,
  `https://s3.us-east-1.amazonaws.com/${BUCKET}`, `https://s3.amazonaws.com/${BUCKET}`,
];
const CDN = 'https://cdn.jsdelivr.net/npm/';
const ORT = CDN + 'onnxruntime-web@1.22.0/dist/';
const ONNX = 'https://huggingface.co/archie-fox/vesuvius-lite-onnx/resolve/main/';
const ATLAS = i => `https://huggingface.co/datasets/Qualzz20/ATLAS-15k/resolve/main/data/train-${String(i).padStart(5, '0')}-of-00018.parquet`;
const MODELS = {
  'argus-v3': { file: 'argus_v3_int8_qdq.onnx', label: 'Argus V3' },
  'reader-v3': { file: 'reader_v3_int8_qdq.onnx', label: 'Reader V3' },
  'reader-v4': { file: 'reader_v4_int8_qdq.onnx', label: 'Reader V4' },
  'ink-9um': { file: 'ink_9um_int8_qdq.onnx', label: 'ink_9um (team)' },
  // two planar nets and the mean of their logits in one file, MIT, from the author's page
  'kalamos-s': { label: 'KALAMOS S', url: 'https://huggingface.co/andreashad/kalamos-s/resolve/main/kalamos_s_int8.onnx', mb: 70 },
  // Domenico Russo's file, read straight from his page at a fixed version and checked by its fingerprint. The graph in v5/ holds no weights.
  'reader-v5': { label: 'Reader V5 (finds the depth itself, about 10× slower)', url: 'https://huggingface.co/domenicor046/reader-v5/resolve/187f7bd61d9597a01e5e46740da8bcdc55d49b6c/reader-v5.pt', sha256: 'f0b95b10be83ffdfc92005646b268266768b5b466205a4969b3ea9554d8ef826', mb: 129, tile: 384, depth: 21, stride: 192, ownDepth: true },
};
const DEPTH = 17, TILE = 256;
const stats = { bytes: 0, requests: 0, tiles: 0 };

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function retry(fn, n = 4) {
  for (let i = 0; ; i++) try { return await fn(); } catch (e) { if (i >= n) throw e; await sleep(400 * 2 ** i); }
}
function limiter(max) {
  let busy = 0; const wait = [];
  return async fn => {
    if (busy >= max) await new Promise(r => wait.push(r));
    busy++;
    try { return await fn(); } finally { busy--; wait.shift()?.(); }
  };
}
const limit = limiter(6 * HOSTS.length);
let hostN = 0;
const bucketFetch = (path, opt) => fetch(HOSTS[hostN++ % HOSTS.length] + '/' + path, opt);
async function range(path, header) {
  return limit(() => retry(async () => {
    const r = await bucketFetch(path, { headers: { Range: header } });
    if (r.status === 404 || r.status === 403) return null;
    if (r.status !== 206) throw Error(`HTTP ${r.status} for ${path}`);
    const b = new Uint8Array(await r.arrayBuffer());
    stats.bytes += b.length; stats.requests++;
    return b;
  }));
}
async function list(prefix) {
  const x = new DOMParser().parseFromString(await (await fetch(`${HOSTS[0]}/?list-type=2&delimiter=/&max-keys=1000&prefix=${encodeURIComponent(prefix)}`)).text(), 'text/xml');
  return {
    dirs: [...x.getElementsByTagName('CommonPrefixes')].map(e => e.textContent),
    files: [...x.getElementsByTagName('Contents')].map(e => e.getElementsByTagName('Key')[0].textContent),
  };
}

/* ---------- vc-delta3d chunks: reuse the decoder the project ships with its own viewer ---------- */
let decoder;
function getDecoder() {
  return decoder ??= (async () => {
    const names = ['_apps/ng/33d3a7d065634548.wasm'];
    const probe = async key => {
      const r = await fetch(`${HOSTS[0]}/${key}`);
      if (!r.ok) return null;
      const m = await WebAssembly.compile(await r.arrayBuffer());
      return WebAssembly.Module.exports(m).some(e => e.name === 'vc_delta3d_decompress') ? m : null;
    };
    let mod = await probe(names[0]);
    if (!mod) for (const f of (await list('_apps/ng/')).files) if (f.endsWith('.wasm') && (mod = await probe(f))) break;
    if (!mod) throw Error('No vc-delta3d decoder found in the bucket');
    const e = (await WebAssembly.instantiate(mod, { env: { emscripten_notify_memory_growth() {} } })).exports;
    e._initialize?.();
    return u => {
      const a = e.malloc(u.length); new Uint8Array(e.memory.buffer).set(u, a);
      const n = e.vc_delta3d_decoded_size(a, u.length), o = e.malloc(n);
      const rc = e.vc_delta3d_decompress(a, u.length, o, n);
      const out = rc === 0 ? new Uint8Array(e.memory.buffer, o, n).slice() : null;
      e.free(a); e.free(o);
      if (!out) throw Error('vc-delta3d decode error ' + rc);
      return out;
    };
  })();
}

/* ---------- CT volume: OME-Zarr v3, 1024^3 shards of 64^3 chunks ---------- */
class Volume {
  constructor(prefix, shape) { this.prefix = prefix; this.shape = shape; this.index = new Map(); this.chunks = new Map(); this.max = 1600; }
  static async open(scroll, volumeId) {
    const { dirs } = await list(`${scroll}/volumes/`);
    const fast = dirs.filter(d => d.includes('vcd3d'));
    const dir = fast.find(d => volumeId && d.split('/')[2].startsWith(volumeId)) || (volumeId ? null : fast[0]);
    if (!dir) throw Error(`No compressed volume ${volumeId || ''} for ${scroll}`);
    const meta = await (await bucketFetch(dir + '0/zarr.json')).json();
    const c = meta.codecs?.[0];
    if (c?.name !== 'sharding_indexed' || meta.chunk_grid.configuration.chunk_shape[0] !== 1024 || c.configuration.chunk_shape[0] !== 64)
      throw Error('Unexpected volume layout');
    const v = new Volume(dir, meta.shape);
    v.name = dir.split('/')[2]; v.um = parseFloat(v.name.match(/-([\d.]+)um/)?.[1] || '9'); v.scroll = scroll; v.id = v.name.match(/^\d+/)?.[0];
    return v;
  }
  shard(s) {
    if (!this.index.has(s)) this.index.set(s, range(`${this.prefix}0/c/${s}`, 'bytes=-65540').then(b => b && new DataView(b.buffer, b.byteOffset, b.length)));
    return this.index.get(s);
  }
  /** Bytes [a, a+n) of a shard. Reads asked for within a few ms are sorted, and neighbours less than 32 KB apart share one request. */
  read(s, a, n) {
    return new Promise((ok, no) => {
      this.queue ??= new Map(); let q = this.queue.get(s);
      if (!q) { this.queue.set(s, q = []); setTimeout(() => { this.queue.delete(s); this.flush(s, q); }, 4); }
      q.push({ a, e: a + n, ok, no });
    });
  }
  flush(s, q) {
    q.sort((x, y) => x.a - y.a); let run = [], end = 0;
    const send = g => { const a = g[0].a, e = Math.max(...g.map(x => x.e)); range(`${this.prefix}0/c/${s}`, `bytes=${a}-${e - 1}`).then(b => { for (const x of g) x.ok(b && b.subarray(x.a - a, x.e - a)); }, err => { for (const x of g) x.no(err); }); };
    for (const x of q) { if (run.length && (x.a - end > 32768 || x.e - run[0].a > 2e6)) { send(run); run = []; } run.push(x); end = run.length > 1 ? Math.max(end, x.e) : x.e; }
    send(run);
  }
  // returns a promise of Uint8Array(64^3), or null for empty space
  chunk(z, y, x) {
    const k = ((z * 4096) + y) * 4096 + x;
    let c = this.chunks.get(k);
    if (c) { this.chunks.delete(k); this.chunks.set(k, c); return c.p; }
    c = { v: undefined };
    c.p = (async () => {
      if (z < 0 || y < 0 || x < 0) return c.v = null;
      const s = `${z >> 4}/${y >> 4}/${x >> 4}`, ix = await this.shard(s);
      if (!ix) return c.v = null;
      const i = ((z & 15) * 256 + (y & 15) * 16 + (x & 15)) * 16, off = ix.getBigUint64(i, true);
      if (off === 0xffffffffffffffffn) return c.v = null;
      const a = Number(off), n = Number(ix.getBigUint64(i + 8, true));
      const [dec, b] = await Promise.all([getDecoder(), this.read(s, a, n)]);
      return c.v = b ? dec(b) : null;
    })();
    c.p.catch(() => this.chunks.delete(k));
    this.chunks.set(k, c);
    if (this.chunks.size > this.max) for (const [q, d] of this.chunks) { if (this.chunks.size <= this.max * .8) break; if (d.v !== undefined) this.chunks.delete(q); }
    return c.p;
  }
}

/* ---------- a sheet: node grid (x, y, z in level-0 voxels) with `step` voxels between nodes ---------- */
function blur(a, w, h, s) {
  const R = Math.max(1, Math.ceil(3 * s)), k = []; for (let i = -R; i <= R; i++) k.push(Math.exp(-i * i / (2 * s * s)));
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  const pass = (src, dst, n, m, sn, sm) => {
    for (let b = 0; b < m; b++) for (let a0 = 0; a0 < n; a0++) {
      let S = 0, W = 0;
      for (let i = -R; i <= R; i++) { const q = a0 + i; if (q < 0 || q >= n) continue; const v = src[b * sm + q * sn]; if (v !== v) continue; S += v * k[i + R]; W += k[i + R]; }
      dst[b * sm + a0 * sn] = W ? S / W : NaN;
    }
  };
  pass(a, t, w, h, 1, w); pass(t, o, h, w, w, 1); return o;
}
class Sheet {
  constructor(id, x, y, z, w, h, step) {
    Object.assign(this, { id, w, h, step });
    const bad = i => !(x[i] > 0 && y[i] > 0 && z[i] > 0), n = w * h;
    this.P = [x, y, z].map(a => { const b = new Float32Array(n); for (let i = 0; i < n; i++) b[i] = bad(i) ? NaN : a[i]; return b; });
    const S = this.P.map(a => blur(a, w, h, Math.max(.8, 8 / step)));
    this.N = [0, 1, 2].map(() => new Float32Array(n));
    const m = [0, 0, 0], q = [0, 0, 0]; let c = 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const o = j * w + i, l = j * w + Math.max(0, i - 1), r = j * w + Math.min(w - 1, i + 1), u = Math.max(0, j - 1) * w + i, d = Math.min(h - 1, j + 1) * w + i;
      const a = S.map(s => s[r] - s[l]), b = S.map(s => s[d] - s[u]);
      const v = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], L = Math.hypot(...v) || 1;
      for (let e = 0; e < 3; e++) this.N[e][o] = v[e] / L;
      if (!isNaN(this.P[0][o]) && !isNaN(v[0])) { for (let e = 0; e < 3; e++) { m[e] += this.P[e][o]; q[e] += v[e] / L; } c++; }
    }
    this.mean = m.map(v => v / c); const L = Math.hypot(...q) || 1; this.normal = q.map(v => v / L);
    this.W = Math.round((w - 1) * step) + 1; this.H = Math.round((h - 1) * step) + 1;
    this.sign = 1; // +1: layer order follows the grid normal
  }
  /** Point layers along +normal towards (cx, cy): the written side faces the scroll's axis. */
  faceAxis([cx, cy]) { this.sign = (cx - this.mean[0]) * this.normal[0] + (cy - this.mean[1]) * this.normal[1] >= 0 ? 1 : -1; }
  /** Flattened CT for one tile: {vol: Uint8Array(D*S*S), mask, n}. Depth runs along +normal*sign. */
  async tile(V, x0, y0, S = TILE, D = DEPTH, shift = 0) {
    const { w, h, step, P, N, W, H, sign } = this, pt = new Float32Array(S * S * 6), mask = new Uint8Array(S * S), half = (D - 1) / 2; let n = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const X = x0 + x, Y = y0 + y; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
      const u = X / step, v = Y / step, i = Math.min(w - 2, u | 0), j = Math.min(h - 2, v | 0), a = u - i, b = v - j, o = j * w + i;
      const w0 = (1 - a) * (1 - b), w1 = a * (1 - b), w2 = (1 - a) * b, w3 = a * b, c = (y * S + x) * 6;
      const s = P[0][o] * w0 + P[0][o + 1] * w1 + P[0][o + w] * w2 + P[0][o + w + 1] * w3; if (s !== s) continue;
      for (let e = 0; e < 3; e++) {
        pt[c + e] = P[e][o] * w0 + P[e][o + 1] * w1 + P[e][o + w] * w2 + P[e][o + w + 1] * w3;
        pt[c + 3 + e] = sign * (N[e][o] * w0 + N[e][o + 1] * w1 + N[e][o + w] * w2 + N[e][o + w + 1] * w3);
      }
      mask[y * S + x] = 1; n++;
    }
    if (!n) return { vol: null, mask, n };
    const key = (z, y, x) => (z * 4096 + y) * 4096 + x, need = new Map();
    for (let y = 0; y < S; y += 5) for (let x = 0; x < S; x += 5) {
      if (!mask[y * S + x]) continue; const c = (y * S + x) * 6;
      for (let d = -half - 1; d <= half + 2; d += 3) for (const e of [-3, 4]) {
        const q = [2, 1, 0].map(k => Math.floor((pt[c + k] + (d + shift) * pt[c + 3 + k] + e) / 64)); need.set(key(...q), q);
      }
    }
    await Promise.all([...need].map(async ([k, q]) => need.set(k, await V.chunk(...q))));
    const vol = new Uint8Array(D * S * S); let lk = -1, lc = null;
    const at = (z, y, x) => { const k = key(z >> 6, y >> 6, x >> 6); if (k !== lk) { lk = k; lc = need.get(k); } return lc ? lc[((z & 63) << 12) | ((y & 63) << 6) | (x & 63)] : 0; };
    for (let d = 0; d < D; d++) {
      const t = d - half + shift;
      for (let i = 0; i < S * S; i++) {
        if (!mask[i]) continue; const o = i * 6, fx = pt[o] + t * pt[o + 3], fy = pt[o + 1] + t * pt[o + 4], fz = pt[o + 2] + t * pt[o + 5];
        const X = Math.floor(fx), Y = Math.floor(fy), Z = Math.floor(fz), a = fx - X, b = fy - Y, c = fz - Z;
        vol[d * S * S + i] = Math.round((1 - c) * ((1 - b) * ((1 - a) * at(Z, Y, X) + a * at(Z, Y, X + 1)) + b * ((1 - a) * at(Z, Y + 1, X) + a * at(Z, Y + 1, X + 1)))
          + c * ((1 - b) * ((1 - a) * at(Z + 1, Y, X) + a * at(Z + 1, Y, X + 1)) + b * ((1 - a) * at(Z + 1, Y + 1, X) + a * at(Z + 1, Y + 1, X + 1))));
      }
    }
    // outside the scanned volume the CT is exactly 0; models paint false ink along that border, so drop those pixels
    for (let i = 0; i < S * S; i++) if (mask[i]) { let d = 0; while (d < D && !vol[d * S * S + i]) d++; if (d === D) { mask[i] = 0; n--; } }
    return { vol, mask, n };
  }
}

/* ---------- sources of sheets ---------- */
const lib = {};
const parquet = () => lib.pq ??= Promise.all([import(CDN + 'hyparquet@1.17.1/+esm'), import(CDN + 'hyparquet-compressors@1.1.1/+esm')]).then(([a, b]) => ({ ...a, codecs: b.compressors }));
function thrift(u, o) { // minimal compact-protocol reader for Parquet page headers
  let p = o; const vi = () => { let r = 0, m = 1, b; do { b = u[p++]; r += (b & 127) * m; m *= 128; } while (b & 128); return r; };
  const zz = () => { const v = vi(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const val = t => { switch (t) { case 1: return true; case 2: return false; case 3: return u[p++]; case 4: case 5: case 6: return zz(); case 7: p += 8; return 0; case 8: { const n = vi(); p += n; return n; } case 9: case 10: { const h = u[p++]; let n = h >> 4; if (n === 15) n = vi(); const a = []; for (let i = 0; i < n; i++) a.push(val(h & 15)); return a; } case 12: return st(); } throw Error('thrift ' + t); };
  const st = () => { const r = {}; let id = 0; for (;;) { const h = u[p++]; if (!h) return r; id = h >> 4 ? id + (h >> 4) : zz(); r[id] = val(h & 15); } };
  return [st(), p];
}
/** ATLAS-15k: read single patches out of 480 MB Parquet files with range requests. */
class Atlas {
  constructor() { this.rows = []; this.file = {}; this.pages = {}; this.cache = new Map(); this.dict = {}; }
  async index(progress) {
    const q = await parquet(); let done = 0;
    await Promise.all([...Array(18).keys()].map(async f => {
      const file = await q.asyncBufferFromUrl({ url: ATLAS(f) }), metadata = await q.parquetMetadataAsync(file);
      const rows = await q.parquetReadObjects({ file, metadata, compressors: q.codecs, columns: ['id', 'scroll', 'scan', 'voxel_um', 'size_vx', 'centre_xyz', 'area_cm2'] });
      let v0 = 0;
      this.file[f] = { file, metadata, rows: rows.map((r, k) => { const [w, h] = r.size_vx.map(n => Number(n) / 2); const o = { f, k, v0, w, h, id: r.id, scroll: r.scroll, volume: r.scan.match(/volumes\/(\d+)/)?.[1], um: r.voxel_um, area: r.area_cm2, centre: r.centre_xyz.map(Number) }; v0 += w * h; return o; }) };
      progress?.(++done / 18);
    }));
    for (let f = 0; f < 18; f++) this.rows.push(...this.file[f].rows);
    return this.rows;
  }
  table(f, c) { // page offsets of one coordinate column
    return this.pages[f + '_' + c] ??= (async () => {
      const m = this.file[f].metadata.row_groups[0].columns.find(x => x.meta_data.path_in_schema[0] === c).meta_data;
      let p = Number(m.dictionary_page_offset ?? m.data_page_offset), v = 0; const end = p + Number(m.total_compressed_size), out = [];
      while (p < end) {
        const b = new Uint8Array(await retry(() => this.file[f].file.slice(p, Math.min(p + 256, end)))), [h, q] = thrift(b, 0);
        const g = { off: p + q, len: h[3], raw: h[2], dict: h[1] === 2 }; if (!g.dict) { g.v0 = v; g.n = h[5][1]; g.enc = h[5][2]; v += g.n; }
        out.push(g); p += q + h[3];
      }
      return out;
    })();
  }
  async page(f, c, g) {
    const q = await parquet(), bytes = async p => { const b = new Uint8Array(await retry(() => this.file[f].file.slice(p.off, p.off + p.len))); stats.bytes += b.length; return q.codecs.SNAPPY(b, p.raw); };
    const u = await bytes(g), dv = new DataView(u.buffer, u.byteOffset, u.length); let p = 0; p += 4 + dv.getUint32(p, true); p += 4 + dv.getUint32(p, true);
    if (g.enc === 0) return new Float32Array(u.slice(p, p + g.n * 4).buffer);
    const D = await (this.dict[f + '_' + c] ??= (async () => new Float32Array((await bytes((await this.table(f, c)).find(x => x.dict))).slice().buffer))());
    const out = new Float32Array(g.n), bw = u[p++]; let i = 0;
    while (i < g.n) {
      let h = 0, s = 0, b; do { b = u[p++]; h |= (b & 127) << s; s += 7; } while (b & 128);
      if (h & 1) { let acc = 0, nb = 0; const e = p + (h >> 1) * bw, div = 2 ** bw; for (let j = (h >> 1) * 8; j--;) { while (nb < bw) { acc += u[p++] * 2 ** nb; nb += 8; } if (i < g.n) out[i++] = D[acc % div]; acc = Math.floor(acc / div); nb -= bw; } p = e; }
      else { let v = 0; for (let j = 0; j < (bw + 7) >> 3; j++) v |= u[p++] << (8 * j); out.fill(D[v], i, Math.min(g.n, i + (h >> 1))); i += h >> 1; }
    }
    return out;
  }
  async sheet(r) {
    const n = r.w * r.h, cols = await Promise.all(['x', 'y', 'z'].map(async c => {
      const out = new Float32Array(n);
      for (const g of (await this.table(r.f, c)).filter(g => !g.dict && g.v0 < r.v0 + n && g.v0 + g.n > r.v0)) {
        const k = `${r.f}_${c}_${g.v0}`; if (!this.cache.has(k)) { this.cache.set(k, this.page(r.f, c, g)); if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value); }
        const v = await this.cache.get(k), a = Math.max(r.v0, g.v0), b = Math.min(r.v0 + n, g.v0 + g.n); out.set(v.subarray(a - g.v0, b - g.v0), a - r.v0);
      }
      return out;
    }));
    return new Sheet(r.id, ...cols, r.w, r.h, 2);
  }
}
/** Single-band TIFF reader: strips or tiles; no compression, LZW or Deflate; predictors 1-3. Returns {w, h, data: Float32Array}. */
function lzw(src, size) {
  const out = new Uint8Array(size), from = new Int32Array(4097), len = new Int32Array(4097); let n = 0, bit = 0, bits = 9, next = 258, prev = -1, at = 0;
  const end = src.length * 8;
  while (bit + bits <= end && n < size) {
    const o = bit >> 3, code = (((src[o] << 16) | ((src[o + 1] || 0) << 8) | (src[o + 2] || 0)) >> (24 - bits - (bit & 7))) & ((1 << bits) - 1); bit += bits;
    if (code === 257) break;
    if (code === 256) { bits = 9; next = 258; prev = -1; continue; }
    const start = n; let f, l;
    if (code < 256) { out[n++] = code; }
    else {
      if (code < next) { f = from[code]; l = len[code]; } else if (code === next && prev >= 0) { f = at; l = prev + 1; } else throw Error('Damaged LZW data in TIFF');
      for (let i = 0; i < l && n < size; i++) out[n++] = out[f + i];
    }
    if (prev >= 0 && next < 4096) { from[next] = at; len[next] = prev + 1; next++; }
    at = start; prev = n - start;
    bits = next >= 2047 ? 12 : next >= 1023 ? 11 : next >= 511 ? 10 : 9;
  }
  return out;
}
async function readTiff(buf) {
  const v = new DataView(buf), le = v.getUint16(0) === 0x4949, big = v.getUint16(2, le) === 43; if (!le && v.getUint16(0) !== 0x4d4d) throw Error('Not a TIFF file');
  const size = { 1: 1, 3: 2, 4: 4, 16: 8 }, num = (y, o) => y === 1 ? v.getUint8(o) : y === 3 ? v.getUint16(o, le) : y === 4 ? v.getUint32(o, le) : Number(v.getBigUint64(o, le)), T = {};
  const at = big ? Number(v.getBigUint64(8, le)) : v.getUint32(4, le), cnt = big ? Number(v.getBigUint64(at, le)) : v.getUint16(at, le);
  for (let i = 0; i < cnt; i++) {
    const o = at + (big ? 8 + i * 20 : 2 + i * 12), y = v.getUint16(o + 2, le), n = big ? Number(v.getBigUint64(o + 4, le)) : v.getUint32(o + 4, le), sz = size[y]; if (!sz) continue;
    const inl = o + (big ? 12 : 8), p = n * sz <= (big ? 8 : 4) ? inl : big ? Number(v.getBigUint64(inl, le)) : v.getUint32(inl, le); T[v.getUint16(o, le)] = Array.from({ length: n }, (_, k) => num(y, p + k * sz));
  }
  const w = T[256][0], h = T[257][0], bps = T[258]?.[0] ?? 1, spp = T[277]?.[0] ?? 1, fmt = T[339]?.[0] ?? 1, comp = T[259]?.[0] ?? 1, pred = T[317]?.[0] ?? 1, B = bps / 8;
  if (spp !== 1 || !((fmt === 3 && (bps === 32 || bps === 64)) || (fmt === 1 && (bps === 8 || bps === 16)))) throw Error(`Unsupported TIFF: ${spp} bands of ${bps} bits`);
  const tiled = !!T[322], bw = tiled ? T[322][0] : w, bh = tiled ? T[323][0] : Math.min(h, T[278]?.[0] ?? h), offs = T[324] || T[273], lens = T[325] || T[279], across = Math.ceil(w / bw), data = new Float32Array(w * h);
  for (let k = 0; k < offs.length; k++) {
    const x0 = (k % across) * bw, y0 = Math.floor(k / across) * bh, rows = tiled ? bh : Math.min(bh, h - y0), need = bw * rows * B, raw = new Uint8Array(buf, offs[k], lens[k]); if (y0 >= h || !lens[k]) continue;
    let u;
    if (comp === 1) u = raw.slice(); else if (comp === 5) u = lzw(raw, need);
    else if (comp === 8 || comp === 32946) u = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    else throw Error(`Unsupported TIFF compression ${comp}. Save the mesh with LZW, Deflate or no compression.`);
    if (pred === 3) { // floating-point predictor: bytes differenced, then grouped by significance
      const row = new Uint8Array(bw * B); for (let y = 0; y < rows; y++) { const o = y * bw * B; for (let i = 1; i < bw * B; i++) u[o + i] += u[o + i - 1]; row.set(u.subarray(o, o + bw * B)); for (let i = 0; i < bw; i++) for (let c = 0; c < B; c++) u[o + i * B + (le ? B - 1 - c : c)] = row[c * bw + i]; }
    }
    const d = new DataView(u.buffer, u.byteOffset, u.byteLength), rd = fmt === 3 ? (B === 4 ? o => d.getFloat32(o, le) : o => d.getFloat64(o, le)) : B === 1 ? o => d.getUint8(o) : o => d.getUint16(o, le);
    if (pred === 2) { // horizontal differencing on the integer view of each sample
      for (let y = 0; y < rows; y++) for (let x = 1; x < bw; x++) { const o = (y * bw + x) * B; if (B === 1) u[o] += u[o - 1]; else if (B === 2) d.setUint16(o, d.getUint16(o, le) + d.getUint16(o - 2, le), le); else if (B === 4) d.setUint32(o, d.getUint32(o, le) + d.getUint32(o - 4, le), le); else d.setBigUint64(o, d.getBigUint64(o, le) + d.getBigUint64(o - 8, le), le); }
    }
    for (let y = 0; y < rows && y0 + y < h; y++) for (let x = 0; x < bw && x0 + x < w; x++) data[(y0 + y) * w + x0 + x] = rd((y * bw + x) * B);
  }
  return { w, h, data };
}
/** tifxyz folder: x.tif, y.tif, z.tif, meta.json, given as {name: ArrayBuffer} */
async function tifxyz(files) {
  const meta = JSON.parse(new TextDecoder().decode(files['meta.json'])), [x, y, z] = await Promise.all(['x', 'y', 'z'].map(c => readTiff(files[c + '.tif'])));
  if (x.w !== y.w || x.w !== z.w || x.h !== y.h || x.h !== z.h) throw Error('x.tif, y.tif and z.tif have different sizes');
  const s = new Sheet(meta.name || meta.uuid || 'tifxyz', x.data, y.data, z.data, x.w, x.h, 1 / (Array.isArray(meta.scale) ? meta.scale[0] : meta.scale || .05));
  s.meta = meta; return s;
}
async function tifxyzFromUrl(base) {
  base = base.replace(/\/?$/, '/'); const files = {};
  await Promise.all(['x.tif', 'y.tif', 'z.tif', 'meta.json'].map(async n => { const r = await fetch(base + n); if (!r.ok) throw Error(`HTTP ${r.status} for ${n}`); files[n] = await r.arrayBuffer(); }));
  return tifxyz(files);
}

const trees = {};
/** Turn pasted links into mesh folders. A GitHub link to a folder (or a whole repository) stands for every tifxyz folder below it. */
async function findMeshes(text) {
  const out = [];
  for (const link of text.split(/[\s,]+/).filter(Boolean)) {
    if (!/^https?:\/\/[^/]+\//.test(link)) throw Error(`“${link.slice(0, 60)}” is not a link to a folder.`);
    const u = new URL(link), p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent); let q = null;
    if (/^(www\.)?github\.com$/.test(u.hostname) && p.length >= 2) q = { repo: p[0] + '/' + p[1].replace(/\.git$/, ''), ref: /^(tree|blob|raw)$/.test(p[2]) ? p[3] : 'HEAD', path: p.slice(4) };
    else if (u.hostname === 'raw.githubusercontent.com' && p.length >= 3) q = p.slice(2, 4).join('/') === 'refs/heads' ? { repo: p[0] + '/' + p[1], ref: p[4], path: p.slice(5) } : { repo: p[0] + '/' + p[1], ref: p[2], path: p.slice(3) };
    if (!q) { out.push(link.replace(/\/+$/, '')); continue; }
    if (/^([xyz]\.tif|meta\.json)$/.test(q.path.at(-1))) q.path.pop();
    const raw = d => `https://raw.githubusercontent.com/${q.repo}/${q.ref}/${d.split('/').map(encodeURIComponent).join('/')}`, dir = q.path.join('/');
    const t = await (trees[q.repo + q.ref] ??= fetch(`https://api.github.com/repos/${q.repo}/git/trees/${q.ref}?recursive=1`).then(r => r.ok ? r.json() : null).catch(() => null));
    const found = (t?.tree || []).filter(x => x.path.endsWith('/x.tif')).map(x => x.path.slice(0, -6)).filter(d => !dir || d === dir || d.startsWith(dir + '/')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (found.length) out.push(...found.map(raw)); else if (dir) out.push(raw(dir)); else throw Error(`No tifxyz folders found in ${q.repo}.`);
  }
  return [...new Set(out)];
}

/* ---------- models: strip int8 QDQ nodes in memory so plain float convolutions run on WebGPU ---------- */
function toFloatGraph(buf) {
  const u = new Uint8Array(buf), td = new TextDecoder(), te = new TextEncoder();
  const vr = p => { let r = 0, m = 1, b; do { b = u[p++]; r += (b & 127) * m; m *= 128; } while (b & 128); return [r, p]; };
  const fields = (s, e) => { const o = []; let p = s; while (p < e) { const st = p; let k, val, a, b; [k, p] = vr(p); const t = k & 7; if (t === 0) [val, p] = vr(p); else if (t === 1) p += 8; else if (t === 5) p += 4; else { let n; [n, p] = vr(p); a = p; p += n; b = p; } o.push({ f: Math.floor(k / 8), t, st, en: p, a, b, val }); } return o; };
  const cat = a => { let n = 0; for (const x of a) n += x.length; const o = new Uint8Array(n); n = 0; for (const x of a) { o.set(x, n); n += x.length; } return o; };
  const vb = n => { const o = []; while (n > 127) { o.push(n % 128 | 128); n = Math.floor(n / 128); } o.push(n); return Uint8Array.from(o); };
  const fld = (f, b) => cat([vb(f * 8 + 2), vb(b.length), b]), num = (f, n) => cat([vb(f * 8), vb(n)]), str = x => td.decode(u.subarray(x.a, x.b)), txt = s => te.encode(s);
  const top = fields(0, u.length), G = top.find(x => x.f === 7), gf = fields(G.a, G.b), init = new Map();
  const ints = (F, f) => F.filter(y => y.f === f).flatMap(y => { if (y.t === 0) return [y.val]; const o = []; let p = y.a, v; while (p < y.b) { [v, p] = vr(p); o.push(v); } return o; });
  for (const x of gf) if (x.f === 5) {
    const F = fields(x.a, x.b), dt = F.find(y => y.f === 2).val, raw = F.find(y => y.f === 9), fl = F.find(y => y.f === 4 && y.t === 2); let d = null;
    if (raw) { const b = u.slice(raw.a, raw.b); d = dt === 1 ? new Float32Array(b.buffer) : dt === 2 ? b : dt === 3 ? new Int8Array(b.buffer) : dt === 6 ? new Int32Array(b.buffer) : null; }
    else if (fl) d = new Float32Array(u.slice(fl.a, fl.b).buffer); else { d = ints(F, 5); if (dt === 3) d = d.map(v => v > 127 ? v - 2 ** 64 : v); }
    init.set(str(F.find(y => y.f === 8)), { dims: ints(F, 1), d });
  }
  const nodes = gf.filter(x => x.f === 1).map(x => { const F = fields(x.a, x.b); return { x, F, in: F.filter(y => y.f === 1).map(str), out: F.filter(y => y.f === 2).map(str), op: str(F.find(y => y.f === 4)) }; });
  const outs = new Set(gf.filter(x => x.f === 12).map(x => str(fields(x.a, x.b).find(y => y.f === 1)))), prod = new Map(nodes.flatMap(n => n.out.map(o => [o, n])));
  const alias = new Map(), drop = new Set(), ident = new Map(), byField = new Map(nodes.map(n => [n.x, n]));
  for (const n of nodes) if (n.op === 'DequantizeLinear') { const q = prod.get(n.in[0]); if (q?.op === 'QuantizeLinear') { drop.add(n).add(q); outs.has(n.out[0]) ? ident.set(n, q.in[0]) : alias.set(n.out[0], q.in[0]); } }
  const real = s => { while (alias.has(s)) s = alias.get(s); return s; }, parts = [], used = new Set();
  for (const n of nodes) if (!drop.has(n) && n.op !== 'DequantizeLinear') n.in.forEach(i => used.add(real(i))); else if (ident.has(n)) used.add(real(ident.get(n)));
  for (const x of gf) {
    if (x.f === 5 && !used.has(str(fields(x.a, x.b).find(y => y.f === 8)))) continue;
    const n = x.f === 1 && byField.get(x);
    if (!n) { parts.push(u.subarray(x.st, x.en)); continue; }
    if (drop.has(n)) { if (ident.has(n)) parts.push(fld(1, cat([fld(1, txt(real(ident.get(n)))), fld(2, txt(n.out[0])), fld(4, txt('Identity'))]))); continue; }
    if (n.op === 'DequantizeLinear') { // constant weight: fold to float
      const [W, S, Z] = n.in.map(k => init.get(k)); if (!W?.d || !S?.d) throw Error('Cannot fold ' + n.in[0]);
      let ax = 1; for (const y of n.F) if (y.f === 5) { const A = fields(y.a, y.b); if (str(A.find(z => z.f === 1)) === 'axis') ax = A.find(z => z.f === 3)?.val ?? 0; }
      const inner = W.dims.slice(ax + 1).reduce((a, b) => a * b, 1), one = S.d.length === 1, o = new Float32Array(W.d.length);
      for (let i = 0; i < o.length; i++) { const k = one ? 0 : Math.floor(i / inner) % W.dims[ax]; o[i] = (W.d[i] - (Z?.d?.[k] || 0)) * S.d[k]; }
      parts.push(fld(5, cat([...W.dims.map(d => num(1, d)), num(2, 1), fld(8, txt(n.out[0])), fld(9, new Uint8Array(o.buffer))]))); continue;
    }
    parts.push(fld(1, cat(n.F.map(y => y.f === 1 ? fld(1, txt(real(str(y)))) : u.subarray(y.st, y.en)))));
  }
  return cat(top.map(x => x === G ? fld(7, cat(parts)) : u.subarray(x.st, x.en)));
}
const sessions = {};
let gpu = Promise.resolve();
function loadModel(name, onProgress) {
  return sessions[name] ??= (async () => {
    if (!navigator.gpu) throw Error('This browser has no WebGPU. Use a current Chrome or Edge.');
    const o = await (lib.ort ??= import(ORT + 'ort.webgpu.min.mjs')); o.env.wasm.wasmPaths = ORT; o.env.wasm.numThreads = 1; o.env.logLevel = 'error'; lib.O = o;
    const M = MODELS[name], r = await fetch(M.url || ONNX + M.file); if (!r.ok) throw Error('Model download failed: HTTP ' + r.status);
    const total = +r.headers.get('content-length') || 38e6, bits = [], rd = r.body.getReader(); let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; bits.push(value); n += value.length; onProgress?.(Math.min(1, n / total)); }
    const file = await new Blob(bits).arrayBuffer(), v5 = M.ownDepth && await readerV5(file, M);
    if (v5) M.priors = v5.priors;
    const ses = await o.InferenceSession.create(v5 ? v5.model : toFloatGraph(file), { executionProviders: ['webgpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
    // a crashed or overloaded graphics card never answers, so turn its loss into an error the page can show
    lib.lost ??= Promise.resolve(o.env.webgpu.device).then(d => d.lost).then(() => { throw Error('The graphics card stopped responding, probably out of memory. Reload the page and try a smaller model.'); }); lib.lost.catch(() => {});
    return ses;
  })().catch(e => { delete sessions[name]; throw e; });
}
async function readerV5(file, M) {
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', file))].map(b => b.toString(16).padStart(2, '0')).join(''); if (hex !== M.sha256) throw Error('The Reader V5 file is not the published one. Reload the page to try again.');
  const get = async f => { const r = await fetch('v5/' + f); if (!r.ok) throw Error(`HTTP ${r.status} for ${f}`); return r; }, [g, slots] = await Promise.all([get('graph.bin').then(r => r.arrayBuffer()), get('slots.json').then(r => r.json())]);
  const graph = new Uint8Array(await new Response(new Blob([g]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return window.ReaderV5.build(new Uint8Array(file), graph, slots);
}
/** The team's robust-MAD normalisation (1st-99th percentile clip, median, 1.4826 MAD), via a 256-bin histogram. */
function normalise(u) {
  const n = u.length, h = new Uint32Array(256); for (let i = 0; i < n; i++) h[u[i]]++;
  const kth = (k, ord, val) => { let c = 0; for (const i of ord) { c += h[i]; if (c > k) return val[i]; } return val[ord[255]]; }, seq = [...Array(256).keys()];
  const pct = (q, ord, val) => { const p = q * (n - 1), l = Math.floor(p); return kth(l, ord, val) * (1 - p + l) + kth(Math.min(n - 1, l + 1), ord, val) * (p - l); };
  const lo = pct(.01, seq, seq), hi = pct(.99, seq, seq), cl = v => v < lo ? lo : v > hi ? hi : v, med = cl(pct(.5, seq, seq));
  const dev = seq.map(i => Math.abs(cl(i) - med)), mad = 1.4826 * pct(.5, seq.slice().sort((a, b) => dev[a] - dev[b]), dev), s = mad > 1e-6 ? mad : 1;
  const lut = Float32Array.from(seq, i => (cl(i) - med) / s), o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = lut[u[i]]; return o;
}
const flipDepth = (v, S) => { const o = new Uint8Array(v.length), D = v.length / (S * S); for (let d = 0; d < D; d++) o.set(v.subarray(d * S * S, (d + 1) * S * S), (D - 1 - d) * S * S); return o; };
async function runTile(name, vol) {
  const M = MODELS[name], s = await loadModel(name), sure = p => Promise.race([p, lib.lost]), x = M.ownDepth ? window.ReaderV5.normalise(vol) : normalise(vol), run = gpu.then(async () => {
    if (M.ownDepth) { const T = (d, k) => new lib.O.Tensor('float32', d, k), r = await sure(s.run({ ct: T(x, [M.depth, 1, M.tile, M.tile]), prior_v: T(M.priors[0].slice(), [13, 1, 1, 1]), prior_p: T(M.priors[1].slice(), [13, 1, 1, 1]) })), d = await sure(r.ink.getData()); r.ink.dispose?.(); r.offset.dispose?.(); return d; }
    const t = new lib.O.Tensor('float32', x, [1, 1, DEPTH, TILE, TILE]), r = await sure(s.run({ [s.inputNames[0]]: t })), k = r[s.outputNames[0]], d = await sure(k.getData()); k.dispose?.(); return d;
  });
  gpu = run.catch(() => {}); stats.tiles++; return run;
}
const hann = Float32Array.from({ length: TILE }, (_, i) => Math.max(.03, .5 - .5 * Math.cos(2 * Math.PI * i / (TILE - 1))));

/** Run the model over a sheet in both layer orders. Calls onTile after each tile so a view can update. */
async function detect(V, sheet, { model = 'argus-v3',  shifts = [0], signal, onTile, ahead = 6 } = {}) {
  const M = MODELS[model], TILE = M.tile || 256, DEPTH = M.depth || 17, stride = M.stride || 128, win = M.ownDepth ? window.ReaderV5.blend() : hann; if (M.ownDepth) shifts = [0];
  const { W, H } = sheet, L = W * H, sum = [new Float32Array(L), new Float32Array(L)], wt = new Float32Array(L), ct = new Uint8Array(L), mask = new Uint8Array(L);
  const at = n => { const a = []; for (let p = 0; p + TILE < n; p += stride) a.push(p); a.push(Math.max(0, n - TILE)); return [...new Set(a)]; };
  const todo = at(H).flatMap(y => at(W).map(x => [x, y])), res = { id: sheet.id, W, H, sum, wt, ct, mask, total: todo.length, done: 0 };
  await loadModel(model);
  const work = async () => {
    while (todo.length) {
      if (signal?.aborted) return;
      const [x0, y0] = todo.shift();
      for (const shift of shifts) {
        const t = await sheet.tile(V, x0, y0, TILE, DEPTH, shift); if (!t.n) break;
        const [a, b] = await Promise.all([runTile(model, t.vol), runTile(model, flipDepth(t.vol, TILE))]);
        for (let y = 0; y < TILE && y0 + y < H; y++) for (let x = 0; x < TILE && x0 + x < W; x++) {
          const i = y * TILE + x; if (!t.mask[i]) continue; const o = (y0 + y) * W + x0 + x, w = win[y] * win[x];
          sum[0][o] += w / (1 + Math.exp(-a[i])); sum[1][o] += w / (1 + Math.exp(-b[i])); wt[o] += w; mask[o] = 1; if (!shift) ct[o] = t.vol[(DEPTH >> 1) * TILE * TILE + i];
        }
      }
      res.done++; onTile?.(res);
    }
  };
  await Promise.all(Array.from({ length: ahead }, work));
  return finish(res);
}
/** Pearson correlation between our ink maps (0-255) and a published one on the same grid, over pixels we have read: [mesh order, flipped]. */
const agreement = (r, T) => [0, 1].map(k => {
  let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0; const W = Math.min(r.W, T.w), H = Math.min(r.H, T.h);
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const i = y * r.W + x; if (!r.wt[i]) continue; const u = r.ink[k][i], v = T.data[y * T.w + x]; n++; a += u; b += v; aa += u * u; bb += v * v; ab += u * v; }
  return (ab / n - a / n * b / n) / Math.sqrt((aa / n - (a / n) ** 2) * (bb / n - (b / n) ** 2));
});
function finish(r) {
  let n = 0; const c = [0, 0]; r.ink = r.sum.map((s, k) => { const p = new Uint8Array(s.length); for (let i = 0; i < p.length; i++) if (r.wt[i]) { const v = s[i] / r.wt[i]; p[i] = Math.round(v * 255); if (v > .7) c[k]++; if (!k) n++; } return p; });
  r.pixels = n; r.score = c.map(v => n ? v / n : 0); return r;
}

/* ---------- segments the project publishes in the bucket ---------- */
const published = {
  async scrolls() {
    const all = (await list('')).dirs.filter(d => d.startsWith('PHerc')), has = await Promise.all(all.map(d => limit(() => retry(() => list(d + 'segments/')))));
    return all.map((d, i) => [d.slice(0, -1), has[i].dirs.length]).filter(q => q[1]);
  },
  /** Segments with a mesh on a 7-11 um volume that has a compressed copy: {id, mesh, maps}, where maps[model] links the published ink map on the same volume. */
  async segments(scroll) {
    const [{ dirs }, v] = await Promise.all([list(scroll + '/segments/'), list(scroll + '/volumes/')]), fast = new Set(v.dirs.filter(d => d.includes('vcd3d')).map(d => d.split('/')[2].slice(0, 14)));
    const out = await Promise.all(dirs.map(async d => {
      const [m, f] = await Promise.all(['mesh/', 'ink-detection/'].map(x => limit(() => retry(() => list(d + x))))), um = q => +(q.match(/([\d.]+)um/) || [])[1];
      const mesh = m.dirs.find(q => um(q.slice(d.length)) > 7 && um(q.slice(d.length)) < 11 && fast.has((q.match(/-on-(\d{14})/) || [])[1])); if (!mesh) return null;
      const vol = mesh.match(/-on-(\d{14})/)[1], maps = {};
      for (const k in MODELS) if (MODELS[k].file) { const q = f.files.find(q => q.includes(vol) && q.endsWith('.tif') && q.includes(k === 'ink-9um' ? 'ink9um' : k)); if (q) maps[k] = `${HOSTS[0]}/${q}`; }
      return { id: d.split('/')[2], mesh: `${HOSTS[0]}/${mesh}`, maps };
    }));
    return out.filter(Boolean);
  },
};

/* ---------- geometry helpers ---------- */
/** Least-squares scroll axis from sheet normals: every sheet should face it. Returns z => [x, y]. */
function fitAxis(rows) {
  const z0 = rows.reduce((s, r) => s + r.mean[2], 0) / rows.length; let w = rows.map(() => 1), q;
  for (let it = 0; it < 25; it++) {
    const M = [0, 0, 0, 0].map(() => [0, 0, 0, 0, 0]);
    rows.forEach((r, i) => { const l = Math.hypot(r.normal[0], r.normal[1]) || 1, t = [-r.normal[1] / l, r.normal[0] / l], z = (r.mean[2] - z0) / 5000, a = [t[0], t[1], t[0] * z, t[1] * z, t[0] * r.mean[0] + t[1] * r.mean[1]]; for (let j = 0; j < 4; j++) for (let k = 0; k < 5; k++) M[j][k] += w[i] * a[j] * a[k]; });
    for (let i = 0; i < 4; i++) { M[i][i] += 1e-6; let p = i; for (let j = i; j < 4; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j; [M[i], M[p]] = [M[p], M[i]]; for (let j = 0; j < 4; j++) if (j !== i) { const f = M[j][i] / M[i][i]; for (let k = i; k < 5; k++) M[j][k] -= f * M[i][k]; } }
    q = M.map((r, i) => r[4] / r[i]);
    w = rows.map(r => { const l = Math.hypot(r.normal[0], r.normal[1]) || 1, z = (r.mean[2] - z0) / 5000, d = (-r.normal[1] * (q[0] + q[2] * z - r.mean[0]) + r.normal[0] * (q[1] + q[3] * z - r.mean[1])) / l; return 1 / (1 + (d / 250) ** 2); });
  }
  return z => [q[0] + q[2] * (z - z0) / 5000, q[1] + q[3] * (z - z0) / 5000];
}
/** One-sided binomial tail P(X >= k | n, 1/2). */
function binomTail(k, n) { let lf = [0]; for (let i = 1; i <= n; i++) lf[i] = lf[i - 1] + Math.log(i); let p = 0; for (let i = k; i <= n; i++) p += Math.exp(lf[n] - lf[i] - lf[n - i] - n * Math.LN2); return Math.min(1, p); }

window.InkCore = { Volume, Sheet, Atlas, readTiff, tifxyz, tifxyzFromUrl, findMeshes, detect, finish, agreement, loadModel, published, fitAxis, binomTail, list, stats, MODELS, HOSTS, TILE, _toFloatGraph: toFloatGraph, _normalise: normalise };
})();

// Landmark-timing engine (browser port of lab/engine.py).
// t[i][k]: passage time of athlete i at shared course point k (NaN if not covered);
// k = 0 is the start, k = K-1 the finish. v[i][k]: rough speed there (m/s, NaN if unknown).
// Returns shared point distances x[k] (x[0] = 0, x[K-1] = L) and the vision scale s.

const fin = Number.isFinite;

function solveLeastSquares(A, y) {
  // normal equations with a tiny ridge, solved by Gaussian elimination with partial pivoting
  const n = A[0].length;
  const M = Array.from({ length: n }, () => new Float64Array(n + 1));
  for (let r = 0; r < A.length; r++) {
    const a = A[r];
    for (let i = 0; i < n; i++) {
      if (!a[i]) continue;
      for (let j = 0; j < n; j++) M[i][j] += a[i] * a[j];
      M[i][n] += a[i] * y[r];
    }
  }
  for (let i = 0; i < n; i++) M[i][i] += 1e-9;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || !M[r][c]) continue;
      const f = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return Array.from({ length: n }, (_, i) => M[i][n] / M[i][i]);
}

export function placePoints(t, v, L, smooth = 0.05) {
  const nA = t.length, K = t[0].length, unk = K - 2;
  const rows = [], rhs = [];
  const xcoef = (k) => {
    const c = new Float64Array(unk + 1);
    if (k === 0) return [c, 0];
    if (k === K - 1) return [c, L];
    c[k - 1] = 1;
    return [c, 0];
  };
  for (let i = 0; i < nA; i++) {
    const ks = [];
    for (let k = 0; k < K; k++) if (fin(t[i][k])) ks.push(k);
    for (let q = 0; q + 1 < ks.length; q++) {
      const a = ks[q], b = ks[q + 1], dt = t[i][b] - t[i][a];
      if (!(dt > 0)) continue;
      const sp = [v[i][a], v[i][b]].filter(fin);
      if (!sp.length) continue;
      const mean = sp.reduce((p, c) => p + c, 0) / sp.length;
      const [ca, ka] = xcoef(a), [cb, kb] = xcoef(b);
      const w = 1 / Math.max(dt, 0.5);
      const row = cb.map((val, j) => (val - ca[j]) * w);
      row[unk] = -dt * mean * w;
      rows.push(row); rhs.push((ka - kb) * w);
    }
    for (let q = 0; q + 2 < ks.length; q++) {
      const a = ks[q], b = ks[q + 1], c = ks[q + 2];
      const d1 = t[i][b] - t[i][a], d2 = t[i][c] - t[i][b];
      if (!(d1 > 0 && d2 > 0)) continue;
      const [ca, ka] = xcoef(a), [cb, kb] = xcoef(b), [cc, kc] = xcoef(c);
      const g = smooth * 10;
      rows.push(cc.map((_, j) => ((cc[j] - cb[j]) / d2 - (cb[j] - ca[j]) / d1) * g));
      rhs.push(-((kc - kb) / d2 - (kb - ka) / d1) * g);
    }
  }
  const sol = solveLeastSquares(rows, rhs);
  const x = [0, ...sol.slice(0, unk), L].map((val) => Math.min(L, Math.max(0, val)));
  for (let k = 1; k < K; k++) x[k] = Math.max(x[k], x[k - 1]);
  return { x, scale: sol[unk] };
}

// A surveyed distance can refine a passage when it is compatible with the video fit.
// A large mismatch can also mean the camera saw a different location on the course.
const MAX_CAMERA_DISTANCE_DISAGREEMENT = 0.02;

export function anchorCameraDistances(points, pointPos, distances) {
  const end = points.length - 1, length = points[end];
  const tolerance = length * MAX_CAMERA_DISTANCE_DISAGREEMENT;
  const applied = [], skipped = [], controls = [[0, 0]];
  const supplied = Object.entries(distances).map(([camera, distance]) => ({
    camera: Number(camera), index: pointPos.indexOf(Number(camera)) + 1, distance: Number(distance),
  })).sort((a, b) => a.index - b.index);
  for (const { camera, index, distance } of supplied) {
    const [previous, previousDistance] = controls.at(-1);
    if (!index || index !== pointPos.lastIndexOf(camera) + 1 ||
        !(distance > previousDistance && distance < length) ||
        !(points[index] > points[previous] && points[index] < length) ||
        Math.abs(points[index] - distance) > tolerance) {
      skipped.push(camera);
      continue;
    }
    controls.push([index, distance]);
    applied.push(camera);
  }
  if (!applied.length) return { points, applied, skipped };

  // Re-space the estimated points between compatible anchors without flattening a section.
  controls.push([end, length]);
  const adjusted = [...points];
  for (let i = 1; i < controls.length; i++) {
    const [a, from] = controls[i - 1], [b, to] = controls[i];
    const scale = (to - from) / (points[b] - points[a]);
    for (let k = a + 1; k < b; k++) adjusted[k] = from + (points[k] - points[a]) * scale;
    adjusted[b] = to;
  }
  return { points: adjusted, applied, skipped };
}

// Monotone piecewise cubic Hermite interpolation (Fritsch-Carlson), like scipy's PCHIP.
export function pchip(xs, ys) {
  const n = xs.length;
  const h = [], d = [];
  for (let i = 0; i < n - 1; i++) { h.push(xs[i + 1] - xs[i]); d.push((ys[i + 1] - ys[i]) / h[i]); }
  const m = new Array(n).fill(0);
  if (n === 2) { m[0] = m[1] = d[0]; }
  else {
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] > 0) {
        const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
        m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }
    const end = (h0, h1, d0, d1) => {
      let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (Math.sign(s) !== Math.sign(d0)) s = 0;
      else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(s) > Math.abs(3 * d0)) s = 3 * d0;
      return s;
    };
    m[0] = end(h[0], h[1], d[0], d[1]);
    m[n - 1] = end(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  }
  const seg = (t) => {
    if (!(t >= xs[0] && t <= xs[n - 1])) return -1;
    let lo = 0, hi = n - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (xs[mid] <= t) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const value = (t) => {
    const i = seg(t); if (i < 0) return NaN;
    const s = (t - xs[i]) / h[i], s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h[i] * m[i] + (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h[i] * m[i + 1];
  };
  const slope = (t) => {
    const i = seg(t); if (i < 0) return NaN;
    const s = (t - xs[i]) / h[i], s2 = s * s;
    return ((6 * s2 - 6 * s) * ys[i] + (6 * s2 - 6 * s) * -ys[i + 1]) / h[i] + (3 * s2 - 4 * s + 1) * m[i] + (3 * s2 - 2 * s) * m[i + 1];
  };
  return { value, slope };
}

export function athleteCurve(tPass, x) {
  const pts = tPass.map((t, k) => [t, x[k]]).filter(([t]) => fin(t)).sort((a, b) => a[0] - b[0]);
  return pchip(pts.map((p) => p[0]), pts.map((p) => p[1]));
}

// Speed shaped by a prior: v(t) = prior(t) * c(t), with c piecewise linear between passages and as
// smooth as possible, solved so each segment between passages covers exactly its distance. The prior
// (a gravity and drag model) supplies the shape between cameras that passage times alone cannot.
export function priorCurve(tPass, x, prior, { dt = 0.02, smooth = 4, anchor = 0.3 } = {}) {
  const knots = tPass.map((t, k) => [t, x[k]]).filter(([t]) => fin(t)).sort((a, b) => a[0] - b[0]);
  const K = knots.length;
  if (K < 2) return athleteCurve(tPass, x);
  const t0 = knots[0][0], t1 = knots[K - 1][0], n = Math.max(2, Math.ceil((t1 - t0) / dt) + 1), step = (t1 - t0) / (n - 1);
  const grid = Float64Array.from({ length: n }, (_, i) => t0 + i * step);
  const vp = grid.map((t) => Math.max(1, prior(t)));
  // A[k], B[k]: integral of the prior times the falling and rising hat over segment k
  const seg = new Int32Array(n); let k = 0;
  for (let i = 0; i < n; i++) { while (k < K - 2 && grid[i] >= knots[k + 1][0]) k++; seg[i] = k; }
  const A = new Float64Array(K - 1), B = new Float64Array(K - 1);
  for (let i = 0; i < n - 1; i++) {
    const kk = seg[i], ta = knots[kk][0], tb = knots[kk + 1][0], tm = grid[i] + step / 2;
    const s = Math.min(1, Math.max(0, (tm - ta) / (tb - ta))), v = 0.5 * (vp[i] + vp[i + 1]) * step;
    A[kk] += v * (1 - s); B[kk] += v * s;
  }
  const rows = [], rhs = [], W = 50;
  for (let q = 0; q < K - 1; q++) { const r = new Float64Array(K); r[q] = A[q] * W / 100; r[q + 1] = B[q] * W / 100; rows.push(r); rhs.push((knots[q + 1][1] - knots[q][1]) * W / 100); }
  for (let q = 1; q < K - 1; q++) {
    const d1 = knots[q][0] - knots[q - 1][0], d2 = knots[q + 1][0] - knots[q][0], r = new Float64Array(K);
    r[q - 1] = smooth / d1; r[q] = -smooth / d1 - smooth / d2; r[q + 1] = smooth / d2; rows.push(r); rhs.push(0);
  }
  for (let q = 0; q < K; q++) { const r = new Float64Array(K); r[q] = anchor; rows.push(r); rhs.push(anchor); }
  const c = solveLeastSquares(rows, rhs);
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) { const kk = seg[i], ta = knots[kk][0], tb = knots[kk + 1][0], s = Math.min(1, Math.max(0, (grid[i] - ta) / (tb - ta))); v[i] = vp[i] * Math.max(0.05, c[kk] * (1 - s) + c[kk + 1] * s); }
  // integrate, then stretch each segment so it lands exactly on its passage distance
  const xs = new Float64Array(n); xs[0] = knots[0][1];
  for (let i = 1; i < n; i++) xs[i] = xs[i - 1] + 0.5 * (v[i - 1] + v[i]) * step;
  const xi = Float64Array.from(xs);
  for (let q = 0; q < K - 1; q++) {
    const ia = Math.round((knots[q][0] - t0) / step), ib = Math.round((knots[q + 1][0] - t0) / step);
    const got = xs[ib] - xs[ia], want = knots[q + 1][1] - knots[q][1], f = got > 0 ? want / got : 1;
    for (let i = ia + 1; i <= ib; i++) { xi[i] = knots[q][1] + (xs[i] - xs[ia]) * f; v[i] *= f; }
  }
  const at = (arr) => (t) => { if (!(t >= t0 && t <= t1)) return NaN; const u = (t - t0) / step, i = Math.min(n - 2, Math.floor(u)), f = u - i; return arr[i] * (1 - f) + arr[i + 1] * f; };
  return { value: at(xi), slope: at(v) };
}

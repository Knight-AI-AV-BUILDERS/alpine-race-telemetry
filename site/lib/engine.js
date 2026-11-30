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

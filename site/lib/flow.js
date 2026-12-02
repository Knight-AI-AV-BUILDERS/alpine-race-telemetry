// Camera motion between two grayscale frames: Shi-Tomasi corners, pyramidal Lucas-Kanade,
// and a RANSAC similarity (pan, tilt, roll, zoom). Plain JS, same method as lab/track.py.
// Images are { data: Float32Array, w, h } with values 0-255.

export function grayFromRGBA(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return { data: g, w, h };
}

function down(img) {
  const w = img.w >> 1, h = img.h >> 1, s = img.data, o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * img.w + 2 * x;
    o[y * w + x] = 0.25 * (s[i] + s[i + 1] + s[i + img.w] + s[i + img.w + 1]);
  }
  return { data: o, w, h };
}

export function pyramid(img, levels = 4) {
  const p = [img];
  for (let i = 1; i < levels; i++) p.push(down(p[i - 1]));
  return p;
}

export function at(img, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= img.w - 1 || y0 >= img.h - 1) return NaN;
  const fx = x - x0, fy = y - y0, i = y0 * img.w + x0, d = img.data;
  return (1 - fy) * ((1 - fx) * d[i] + fx * d[i + 1]) + fy * ((1 - fx) * d[i + img.w] + fx * d[i + img.w + 1]);
}

// Strongest corners on a grid (one per cell) by the minimum eigenvalue of the structure tensor.
export function corners(img, { cell = 24, max = 150, mask = null } = {}) {
  const { w, h, data: d } = img, pts = [];
  for (let cy = 8; cy + cell < h - 8; cy += cell) for (let cx = 8; cx + cell < w - 8; cx += cell) {
    let best = 0, bx = 0, by = 0;
    for (let y = cy; y < cy + cell; y += 2) for (let x = cx; x < cx + cell; x += 2) {
      if (mask && mask(x, y)) continue;
      let a = 0, b = 0, c = 0;
      for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
        const i = (y + v) * w + x + u;
        const gx = d[i + 1] - d[i - 1], gy = d[i + w] - d[i - w];
        a += gx * gx; b += gx * gy; c += gy * gy;
      }
      const lmin = (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b);
      if (lmin > best) { best = lmin; bx = x; by = y; }
    }
    if (best > 200) pts.push({ x: bx, y: by, q: best });
  }
  pts.sort((p, q) => q.q - p.q);
  return pts.slice(0, max);
}

// Pyramidal Lucas-Kanade: where does each point of pyrA move to in pyrB?
export function trackLK(pyrA, pyrB, pts, { half = 5, iters = 8, keep = false } = {}) {
  const L = pyrA.length, out = [];
  for (const p of pts) {
    let gx = 0, gy = 0, ok = true;
    for (let l = L - 1; l >= 0 && ok; l--) {
      const A = pyrA[l], B = pyrB[l], s = 2 ** l, px = p.x / s, py = p.y / s;
      // gradients and tensor over the window in A
      const Ix = [], Iy = [], I0 = [];
      let a = 0, b = 0, c = 0;
      for (let v = -half; v <= half; v++) for (let u = -half; u <= half; u++) {
        const ix = (at(A, px + u + 1, py + v) - at(A, px + u - 1, py + v)) / 2;
        const iy = (at(A, px + u, py + v + 1) - at(A, px + u, py + v - 1)) / 2;
        const i0 = at(A, px + u, py + v);
        if (!Number.isFinite(ix + iy + i0)) { ok = false; break; }
        Ix.push(ix); Iy.push(iy); I0.push(i0); a += ix * ix; b += ix * iy; c += iy * iy;
      }
      if (!ok) break;
      const det = a * c - b * b;
      if (det < 1e-3) { ok = false; break; }
      let dx = 0, dy = 0;
      for (let it = 0; it < iters; it++) {
        let ex = 0, ey = 0, n = 0;
        for (let v = -half; v <= half; v++) for (let u = -half; u <= half; u++, n++) {
          const i1 = at(B, px + gx + dx + u, py + gy + dy + v);
          if (!Number.isFinite(i1)) { ok = false; break; }
          const e = I0[n] - i1; ex += e * Ix[n]; ey += e * Iy[n];
        }
        if (!ok) break;
        const sx = (c * ex - b * ey) / det, sy = (a * ey - b * ex) / det;
        dx += sx; dy += sy;
        if (sx * sx + sy * sy < 1e-4) break;
      }
      gx = 2 * (gx + dx); gy = 2 * (gy + dy);
      if (l === 0) { gx /= 2; gy /= 2; }
    }
    if (ok) out.push({ x: p.x, y: p.y, x2: p.x + gx, y2: p.y + gy });
    else if (keep) out.push(null);
  }
  return out;
}

function fitSimilarity(m) {
  // least squares for x' = a x - b y + tx, y' = b x + a y + ty
  let n = 0, sx = 0, sy = 0, sx2 = 0, sy2 = 0;
  for (const p of m) { n++; sx += p.x; sy += p.y; sx2 += p.x2; sy2 += p.y2; }
  const mx = sx / n, my = sy / n, mx2 = sx2 / n, my2 = sy2 / n;
  let num_a = 0, num_b = 0, den = 0;
  for (const p of m) {
    const x = p.x - mx, y = p.y - my, X = p.x2 - mx2, Y = p.y2 - my2;
    num_a += x * X + y * Y; num_b += x * Y - y * X; den += x * x + y * y;
  }
  const a = num_a / den, b = num_b / den;
  return [a, -b, mx2 - a * mx + b * my, b, a, my2 - b * mx - a * my];
}

export function estimateSimilarity(matches, { iters = 200, thresh = 1.5, rng = Math.random } = {}) {
  if (matches.length < 6) return null;
  let best = null, bestIn = [];
  for (let it = 0; it < iters; it++) {
    const i = Math.floor(rng() * matches.length), j = Math.floor(rng() * matches.length);
    if (i === j) continue;
    const M = fitSimilarity([matches[i], matches[j]]);
    if (!M.every(Number.isFinite)) continue;
    const inl = matches.filter((p) => Math.hypot(M[0] * p.x + M[1] * p.y + M[2] - p.x2, M[3] * p.x + M[4] * p.y + M[5] - p.y2) < thresh);
    if (inl.length > bestIn.length) { bestIn = inl; best = M; }
  }
  if (bestIn.length < 6) return null;
  return { M: fitSimilarity(bestIn), inliers: bestIn.length };
}

// Seeded random numbers for RANSAC, so the same videos always give the same answer.
export function seededRng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

export function cameraMotion(prevPyr, curPyr, { mask = null, rng, iters = 200 } = {}) {
  const pts = corners(prevPyr[0], { mask });
  const m = trackLK(prevPyr, curPyr, pts);
  return estimateSimilarity(m, { rng, iters });
}

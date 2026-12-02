// Loads lab detector results (JSON lines with key, pan, h_full) into a speedAt(code, pos) function.
import { readFileSync } from 'node:fs';

export function loadVision(paths, bodyHeight = 1.284) {
  const vis = {};
  for (const f of paths.split(';')) {
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      vis[r.key] = r;
    }
  }
  return (code, pos) => {
    const r = vis[`${code}:${pos}`];
    return r && r.h_full && r.pan ? (bodyHeight * r.pan * 2) / r.h_full : NaN;
  };
}

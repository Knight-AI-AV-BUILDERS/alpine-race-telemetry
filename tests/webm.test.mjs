import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileKind, clipEntry, isBeaverCreekName } from '../site/lib/intake.js';
import { opusPacketSeconds } from '../site/lib/webm.js';

test('detects EBML footage with a missing extension and preserves the clock preset on official filenames', async () => {
  const bytes = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.equal(await fileKind(new File([bytes], 'camera export')), 'movie');
  assert.equal(await fileKind(new File(['pretend container'], 'bad.webm')), 'invalid');
  const name = 'RYACOC_251203_BEAVERCREEK_DH_GJNKJ2_POS3.webm';
  assert.equal(isBeaverCreekName(name), true);
  const clip = clipEntry(new File([bytes], name), 'movie');
  assert.deepEqual([clip.nameInput, clip.posInput], ['RYACOC', '3']);
});

test('uses Opus framing for packet duration independent of container offsets', () => {
  const seconds = (...bytes) => opusPacketSeconds(Uint8Array.of(...bytes));
  assert.equal(seconds(3 << 3), 0.06);
  assert.equal(seconds((13 << 3) | 1), 0.04);
  assert.equal(seconds((16 << 3) | 2), 0.005);
  assert.equal(seconds((19 << 3) | 3, 4), 0.08);
  assert.throws(() => seconds((19 << 3) | 3), /discontinuous/);
  assert.throws(() => seconds((19 << 3) | 3, 7), /discontinuous/);
});

// The static Pages deployment serves this bundle directly. The version and
// builder are locked in package-lock.json so an offline release can reproduce it.
import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = new URL('../site/vendor/', import.meta.url);
await build({
  stdin: {
    contents: "export { AudioSampleSink, BlobSource, EncodedPacketSink, Input, WEBM } from 'mediabunny';",
    resolveDir: root,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
  banner: { js: '/*! Mediabunny 1.66.5, MPL-2.0. Source: https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.5.tgz */' },
  outfile: fileURLToPath(new URL('mediabunny-webm.js', destination)),
});
await copyFile(new URL('../node_modules/mediabunny/LICENSE', import.meta.url), new URL('mediabunny.LICENSE.txt', destination));

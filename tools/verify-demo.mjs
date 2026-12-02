/* Purposeful headless UI controls. Use only after the host's resource admission gate. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require=createRequire(import.meta.url);
if(!process.env.ALPINE_PLAYWRIGHT || !process.env.ALPINE_BROWSER || !process.env.ALPINE_EVIDENCE_DIR) {
  throw new Error('Set the existing Playwright module, browser executable and a private evidence folder. Do not install dependencies automatically.');
}
const { chromium }=require(process.env.ALPINE_PLAYWRIGHT);
const root=fileURLToPath(new URL('../',import.meta.url));
const evidence=path.resolve(process.env.ALPINE_EVIDENCE_DIR);
await mkdir(evidence,{recursive:false});
const tempParent=path.resolve(tmpdir());
const temp=await mkdtemp(path.join(tempParent,'alpine-ui-fixture-'));
const report={checks:[],pageErrors:[],unexpectedRequests:[],syntheticFixturesOnly:true,browserClosed:false};
let browser,context;
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.ALPINE_BROWSER,args:['--disable-background-networking','--no-first-run']});
  context=await browser.newContext({viewport:{width:1440,height:1000},deviceScaleFactor:1,reducedMotion:'reduce'});
  const page=await context.newPage();
  page.on('pageerror',e=>report.pageErrors.push(e.message));
  await context.route(/^https?:\/\//,route=>{report.unexpectedRequests.push(route.request().url());return route.abort();});
  const loaded=async n=>page.waitForFunction(n=>document.querySelector('#film').dataset.frame===String(n),n,{timeout:5000});
  const text=async(id,re)=>assert.match(await page.locator('#'+id).textContent(),re);
  await page.goto(pathToFileURL(path.join(root,'site/simulation.html')).href);
  await loaded(0);await text('provenanceNote',/fictional/);
  await page.locator('#scrub').fill('950');await loaded(950);
  assert.equal(await page.locator('#film').getAttribute('data-timestamp-us'),'3958333');
  await page.screenshot({path:path.join(evidence,'desktop-simulation.png'),fullPage:true});
  await page.locator('#gapExample').click();await text('track',/Gap/);
  await page.locator('#sg').click();await loaded(0);await text('stageTitle',/Super-G/);
  await page.locator('#scrub').fill('3580');await loaded(3580);await page.locator('#play').click();await loaded(3600);
  await text('phase',/Inspect/);assert.equal(await page.locator('#film').count(),1);
  report.checks.push('Both fictional disciplines, exact timeline index, gap shortcut, same-scene end inspection');
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:path.join(evidence,'mobile-simulation.png'),fullPage:true});
  report.checks.push('390px viewport has no horizontal document overflow');
  await page.setViewportSize({width:1440,height:1000});
  const bad=path.join(temp,'bad-bundle');await mkdir(bad);await writeFile(path.join(bad,'frames.json'),'{');
  await page.locator('#bundle').setInputFiles(bad);await text('loadStatus',/not valid JSON/);
  await text('stageTitle',/Super-G/);
  await page.screenshot({path:path.join(evidence,'import-error.png'),fullPage:true});
  const good=path.join(temp,'synthetic-empty-evidence');await mkdir(good);await mkdir(path.join(good,'frames'));
  const webp=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.fillStyle='#deeaf3';x.fillRect(0,0,1,1);return c.toDataURL('image/webp').split(',')[1];}),'base64');
  for(let i=0;i<2;i++)await writeFile(path.join(good,`frames/${String(i).padStart(6,'0')}.webp`),webp);
  await writeFile(path.join(good,'frames.json'),JSON.stringify({version:1,kind:'source',title:'Synthetic import control',discipline:'DH',width:1,height:1,frames:[{tUs:0,file:'frames/000000.webp'},{tUs:41667,file:'frames/000001.webp'}]}));
  // One controlled decoder rejection proves recovery UI without relying on a flaky network or corrupt customer media.
  await page.evaluate(()=>{const original=globalThis.createImageBitmap;let rejectOnce=true;globalThis.createImageBitmap=(...args)=>{if(rejectOnce){rejectOnce=false;return Promise.reject(new Error('Synthetic decoder rejection'));}return original(...args);};});
  await page.locator('#bundle').setInputFiles(good);await page.locator('#retry').waitFor({state:'visible'});
  await text('decodeStatus',/could not be opened/);
  await page.locator('#retry').click();await loaded(0);await text('origin',/Original decoded frame/);
  await text('provenanceTitle',/Your local clip/);await text('speedEvidence',/No calibrated or visible speed/);await text('timeEvidence',/no matched comparison/);
  assert.equal(await page.locator('#sceneState').isVisible(),false);
  await page.screenshot({path:path.join(evidence,'empty-evidence-recovered.png'),fullPage:true});
  await page.locator('#next').click();await loaded(1);
  assert.equal(await page.locator('#film').getAttribute('data-timestamp-us'),'41667');
  report.checks.push('Malformed manifest preserves prior view; controlled decode failure recovers on retry; synthetic imported clip has blank unmeasured values');
  assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.unexpectedRequests,[]);
  report.passed=true;
} catch(error) {
  report.passed=false;report.error=error.message;throw error;
} finally {
  const cleanupErrors=[];
  try { await context?.close(); } catch(e) { cleanupErrors.push(e.message); }
  try { await browser?.close();report.browserClosed=true; } catch(e) { cleanupErrors.push(e.message); }
  if(path.dirname(path.resolve(temp))!==tempParent || !path.basename(temp).startsWith('alpine-ui-fixture-')) {
    cleanupErrors.push('Temporary fixture path failed containment check.');
  } else {
    try { await rm(temp,{recursive:true,force:true}); } catch(e) { cleanupErrors.push(e.message); }
  }
  report.cleanupErrors=cleanupErrors;
  if(cleanupErrors.length)report.passed=false;
  await writeFile(path.join(evidence,'browser-receipt.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  if(cleanupErrors.length)throw new Error('UI-control cleanup failed; see receipt.');
}

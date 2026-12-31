// SPDX-License-Identifier: AGPL-3.0-or-later
// Run after both full drives and node qa/tour.mjs.
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdirSync,existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const tmp=resolve('../.cache-cda/tmp');
mkdirSync(resolve('../.cache-cda/tmp'),{recursive:true});
Object.assign(process.env,{TEMP:tmp,TMP:tmp,TMPDIR:tmp,PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH||resolve('../.cache-cda/playwright'),XDG_CACHE_HOME:resolve('../.cache-cda')});
const base='http://127.0.0.1:4196/';
const sites=JSON.parse(readFileSync('sites.json'));
const cities=await (await fetch(base+'world/index.json')).json();
const starts=cities.find(c=>c.id==='cuttack').starts;
const manifest=await (await fetch(base+'world/cuttack/world_manifest.json')).json();
for(const [i,[name,pose]] of sites.pins.entries()){
  assert.equal(starts[i].key,'tonpe'+i);
  assert.ok(starts[i].name.includes(name));
  assert.deepEqual(starts[i].pose,pose);
  assert.deepEqual(manifest.landmarks['tonpe'+i],pose);
}
const hash=b=>createHash('sha256').update(b).digest('hex');
for(const path of ['tonpe/tonpe.glb','tonpe/botany.webp','tonpe/road.webp','tonpe/soil.webp','tonpe/shade.webp','_next/static/sim.js','_next/static/tile-worker.js']){
  const data=Buffer.from(await (await fetch(base+path)).arrayBuffer());
  assert.equal(hash(data),hash(readFileSync(path.startsWith('tonpe/')?'assets/'+path.slice(6):'overlay/'+path)));
}
for(const key of ['medium','high']){
  const probe=JSON.parse(readFileSync('qa/release-'+key+'/frames.json'));
  const meta=JSON.parse(readFileSync('qa/release-'+key+'/report.json'));
  assert.equal(meta.missingFrames,0);
  assert.equal(meta.nonRoadTicks,0);
  assert.equal(meta.lostContactTicks,0);
  const active=probe.loads.filter(l=>l.key.endsWith('/collider') && l.status==='mounted');
  console.log(key,active.length,'collision tiles. New registrations during drive',active.filter(l=>l.startMs>=probe.frames[0].at).length);
}
const {chromium}=await import('playwright-core');
const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),(process.env.ProgramFiles||'')+'/Google/Chrome/Application/chrome.exe',(process.env['ProgramFiles(x86)']||'')+'/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
const browser=await chromium.launch({headless:true,executablePath});
try{
  for(const width of [1366,390]){
    const page=await browser.newPage({viewport:{width,height:860}});
    const issues=[];
    page.on('pageerror',e=>issues.push(e.message));
    await page.goto(pathToFileURL(resolve('Route.html')).href);
    await page.locator('nav button').last().click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#caption').innerText(),'Plantation road');
    const info=await page.evaluate(async()=>{
      await Promise.all([...document.images].map(im=>im.decode()));
      return [document.body.scrollWidth,document.images.length];
    });
    assert.ok(info[0]<=width);
    assert.equal(info[1],9);
    assert.deepEqual(issues,[]);
    await page.close();
  }
  console.log('Offline gallery, ten starts, server files, route coverage and telemetry verified.');
} finally {await browser.close()}

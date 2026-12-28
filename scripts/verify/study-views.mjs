// SPDX-License-Identifier: AGPL-3.0-or-later
// Use the garage's two additional public starts. Keep the game, assets,
// traffic, default physics and controls intact during these checks.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const root=resolve(process.argv[2] || 'dist'), out=resolve(process.argv[3] || 'qa/approaches');
const origin='http://127.0.0.1:4173';
const executablePath=process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium'].find(existsSync);
const entries=JSON.parse(readFileSync(resolve(root,'world/index.json'),'utf8')).find(w=>w.id==='cuttack').starts;
const browser=await chromium.launch({headless:true,executablePath});
mkdirSync(out,{recursive:true});
const errors=[],results=[];
try {
  const context=await browser.newContext({viewport:{width:1600,height:900},serviceWorkers:'block'});
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
    if(url.origin!==origin||!file.startsWith(root+sep)||!existsSync(file)) return route.abort();
    return route.fulfill({path:file});
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error') errors.push(m.text().slice(0,500));});
  page.setDefaultTimeout(60000);
  await page.addInitScript(()=>{
    document.addEventListener('indolibre:frame',e=>{window.live=e.detail},true);
  });
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  for(const key of ['market_approach','forest_lane','buxi_bazaar','green_corridor']) {
    await page.goto(origin+'/?diagnostics=1');
    await page.getByRole('button',{name:'Start driving'}).waitFor();
    await page.getByRole('combobox',{name:'Starting point'}).selectOption(key);
    if(key==='market_approach') {
      await page.screenshot({path:resolve(out,'garage.png')});
      await page.setViewportSize({width:390,height:844});
      await page.screenshot({path:resolve(out,'garage-mobile.png')});
      await page.setViewportSize({width:1600,height:900});
    }
    if(key==='forest_lane'||key==='buxi_bazaar') await click('Next car');
    await click('Settings');
    await page.getByRole('combobox',{name:'Graphics quality'}).selectOption('medium');
    await click('Close');
    await click('Start driving');
    await page.waitForFunction(()=>window.live?.pose.tick>10);
    await page.keyboard.down('Space');
    await page.waitForFunction(()=>{const f=window.live;return f.pose.tick>1100 && !f.pose.waiting &&
      f.stream.pending===0 && f.tiles.length===f.stream.wanted});
    const initial=await page.evaluate(()=>({pose:window.live.pose,geometry:window.live.inspectCity(),car:window.live.car}));
    const target=entries.find(e=>e.key===key).pose;
    console.log('spawn',key,target,initial.pose.x,initial.pose.z,initial.pose.speedKmh,initial.pose.groundedWheels,initial.pose.nonRoadTicks);
    await page.screenshot({path:resolve(out,key+'.png')});
    if (target) assert(Math.hypot(initial.pose.x-target.x,initial.pose.z-target.z)<2);
    await page.keyboard.up('Space');
    await page.keyboard.down('w');
    try {
      await page.waitForFunction(()=>window.live.pose.speedKmh>14,undefined,{timeout:15000});
    } catch (err) {
      console.error(await page.evaluate(()=>({focus:document.hasFocus(),visibility:document.visibilityState,
        tick:window.live.pose.tick,rpm:window.live.pose.rpm,speed:window.live.pose.speedKmh,
        pause:document.body.innerText.slice(0,220)})));
      throw err;
    }
    await page.keyboard.up('w');
    const after=await page.evaluate(()=>window.live.pose);
    assert.equal(after.groundedWheels,4);
    assert.equal(after.lostContactTicks+after.nonRoadTicks,0);
    if(key==='forest_lane') assert(initial.geometry.trees>0);
    console.log(key,initial.car,initial.geometry.trees,'visible trees',after.speedKmh,'km/h');
    results.push({key,initial,after});
  }
  assert.deepEqual(errors,[]);
} finally {
  writeFileSync(resolve(out,'drives.json'),JSON.stringify({errors,results},null,2));
  await browser.close();
}

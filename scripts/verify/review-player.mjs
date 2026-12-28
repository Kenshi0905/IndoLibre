// SPDX-License-Identifier: AGPL-3.0-or-later
// Open the generated local reviewer. No game, web server or external resources required.
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const qa = resolve(process.env.INDOLIBRE_ASSETS_DIR, 'qa');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const browser = await chromium.launch({executablePath, headless:true, args:['--disable-gpu']});
const result = {browser:browser.version(), errors:[], requests:[], pairs:[], layouts:[]};
try {
  const page = await browser.newPage({viewport:{width:1360,height:900}, deviceScaleFactor:.7});
  page.setDefaultTimeout(10000);
  page.on('pageerror', e=>result.errors.push(e.message));
  page.on('request', r=>{if(!r.url().startsWith('file:'))result.requests.push(r.url())});
  await page.goto(pathToFileURL(resolve(qa,'review.html')).href);
  const ready = path=>page.waitForFunction(p=>{
    const v=document.querySelector('video');
    return v.currentSrc.endsWith(p) && !v.error && !v.seeking && v.readyState>=2 && v.duration>19;
  },path);
  const data=await page.evaluate(()=>({
    links:[...document.links].map(a=>a.href),
    clips:JSON.parse(document.getElementById('clips').textContent),
    followups:JSON.parse(document.getElementById('followups').textContent)
  }));
  for(const href of data.links)assert.ok(href.startsWith('file:') && existsSync(fileURLToPath(href)),href);
  assert.equal(data.clips.length,15);
  result.originals=data.clips.length;
  for (const c of data.clips) {
    await page.locator('[data-clip="'+c.id+'"]').click();
    await ready(c.movie);
    assert.equal(await page.locator('#file').getAttribute('href'), c.movie);
    assert.ok(existsSync(resolve(qa,c.telemetry)));
  }
  for (const c of data.followups) {
    const old=data.clips.find(x=>x.id===c.id);
    await page.locator('[data-after="'+c.movie+'"]').click();
    await ready(c.movie);
    await page.locator('video').evaluate(v=>{v.currentTime=12.1});
    await page.waitForFunction(()=>!document.querySelector('video').seeking);
    for (const path of [old.movie,c.movie]){
      await page.locator('#compare').click();
      await ready(path);
      const time = await page.locator('video').evaluate(v=>v.currentTime);
      assert.ok(Math.abs(time-12.1)<.08,path+' at '+time);
    }
    result.pairs.push(c.movie);
  }
  await page.locator('#car').selectOption('LC-GT3');
  await page.locator('#next').click();
  assert.match(await page.locator('#description').textContent(),/LC-GT3/);
  await page.locator('#peak').click();
  assert.ok(Number(await page.locator('#speed').textContent())>0);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('video').readyState>=2);
  await page.locator('video').evaluate(v=>{v.currentTime=8.25});
  await page.waitForFunction(()=>!document.querySelector('video').seeking);
  await page.evaluate(()=>scrollTo(0,0));
  await page.screenshot({path:resolve(qa,'review-preview.jpg'),quality:86});
  for(const width of [320,375,768,1080,1440]) {
    await page.setViewportSize({width,height:840});
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth);
    result.layouts.push({width,overflow});
    assert.ok(overflow<=1,'Page overflow at '+width);
  }
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.requests,[]);
  result.passed=true;
} finally {
  await browser.close();
  writeFileSync(resolve(qa,'review-check.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result);
}

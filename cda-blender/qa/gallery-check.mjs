// SPDX-License-Identifier: AGPL-3.0-or-later
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {strict as assert} from 'node:assert';
import {mkdirSync,existsSync} from 'node:fs';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const cache=resolve('../.cache-cda'),temp=resolve(cache,'tmp');
mkdirSync(resolve('../.cache-cda/tmp'),{recursive:true});
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,XDG_CACHE_HOME:cache,PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH||resolve(cache,'playwright')});
const {chromium}=await import('playwright-core');
const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),(process.env.ProgramFiles||'')+'/Google/Chrome/Application/chrome.exe',
  (process.env['ProgramFiles(x86)']||'')+'/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
const b=await chromium.launch({headless:true,executablePath});
const errors=[];
try{
 const p=await b.newPage({viewport:{width:1440,height:960}});
 p.on('pageerror',e=>errors.push(e.message));
 await p.goto(new URL('../CDA.html',import.meta.url).href);
 assert.equal(await p.locator('nav button').count(),13);
 assert.equal(await p.locator('#markers g').count(),13);
 await p.screenshot({path:'qa/atlas-preview.png',fullPage:true});
 let renders=0;
 for(const button of await p.locator('nav button').all()){
   await button.click();
   const sector=Number(await button.innerText());
   assert((await p.locator('#name').innerText()).startsWith('CDA '+sector+' ·'));
   assert((await p.locator('#source').getAttribute('href')).startsWith('https://www.google.com/maps/@?api=1'));
   await p.locator('#picture').evaluate(el=>el.decode());
   if(await p.locator('#still').isVisible()){
     await p.locator('#still').click();
     await p.locator('#picture').evaluate(el=>el.decode());
     await p.locator('#web').click();
     renders++;
   }
 }
 await p.keyboard.press('ArrowRight');
 assert.equal(await p.locator('nav [aria-current=true]').innerText(),'1');
 await p.locator('#markers g').filter({hasText:/^6$/}).click();
 assert.equal(await p.locator('nav [aria-current=true]').innerText(),'6');
 await p.setViewportSize({width:390,height:844});
 assert(await p.evaluate(()=>document.body.scrollWidth<=390));
 await p.screenshot({path:'qa/atlas-mobile.png',fullPage:true});
 await p.goto(new URL('../Street-Index.html',import.meta.url).href);
 assert.equal(await p.locator('#title').innerText(),'Parbati Medical Store');
 assert(await p.evaluate(()=>document.body.scrollWidth<=390));
 const count=await p.locator('#list button').count();
 assert(count>=71);
 await p.locator('#filter').fill('Mio Amore');
 assert.equal(await p.locator('#list button:visible').count(),1);
 assert.equal(await p.locator('#title').innerText(),'Mio Amore');
 await p.setViewportSize({width:1440,height:960});
 await p.locator('#filter').fill('');
 await p.locator('#area').click();
 await p.locator('#plus').click();
 await p.locator('#fit').click();
 await p.locator('#label').waitFor();
 assert(await p.evaluate(()=>document.getElementById('label').width===328));
 await p.screenshot({path:'qa/street-preview.png',fullPage:true});
 const results=await p.evaluate(()=>marks.every(m=>m.route.length>0&&m.start.key&&m.source&&m.point.every(Number.isFinite)));
 assert(results);
 console.log('Verified search, zoom, mobile width, sign preview and graph paths for',count,'destinations');
 assert.deepEqual(errors,[]);
 console.log('Verified 13 web captures,',renders,'renders, marker selection, keyboard navigation and mobile width');
}finally{await b.close()}

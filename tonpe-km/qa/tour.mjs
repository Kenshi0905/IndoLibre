// SPDX-License-Identifier: AGPL-3.0-or-later
// An offline contact sheet with full resolution previews and real frame times.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const get=name=>JSON.parse(fs.readFileSync('qa/'+name+'.json','utf8'));
const fingerprint=path=>createHash('sha256').update(fs.readFileSync(path)).digest('hex');
const sha=fingerprint('assets/tonpe.glb'),client=fingerprint('overlay/_next/static/sim.js');
const reports=['release-medium','release-high'].map(name=>{
 const r=get(name+'/report');
 assert.equal(r.modelSHA256,sha);
 assert.equal(r.clientSHA256,client);
 assert.equal(r.errors.length,0);
 assert.ok(r.endStation>=1065);
 const bins=Array.from({length:100},()=>[]);
 for(const f of get(name+'/frames').frames.slice(1)){
   bins[Math.min(99,Math.max(0,Math.floor((f.s-65)/10)))].push(f.dt);
 }
 r.trace=bins.map((a,i)=>{
   const dt=a.reduce((s,n)=>s+n,0)/(a.length||1);
   return [i*10+5,Math.round(dt*100)/100];
 });
 return r;
});
const frames=[
 ['Game','Plantation road','qa/high/s0230.png','165 m'],
 ['Game','Shops and houses','qa/high/s0465.png','400 m'],
 ['Game','Residential stretch','qa/high/s0677.png','612 m'],
 ['Game','Market approach','qa/high/s0875.png','810 m'],
 ['Game','Western shops','qa/high/s1018.png','953 m'],
 ['Blender','Under the canopy','qa/cycles-reserve.png','137 m'],
 ['Blender','Arched gate','qa/cycles-gate.png','556 m'],
 ['Blender','Shopfronts','qa/cycles-street.png','933 m']
];
for(const a of frames)assert.ok(fs.existsSync(a[2]));
const series=reports.map((r,i)=>'<polyline fill="none" stroke="'+(i?'#efb674':'#83dcc1')+'" stroke-width="2.3" points="'+r.trace.map(([x,t])=>x+','+Math.max(0,150-(t-12)*10)).join(' ')+'"/>').join('');
const html=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dr Tonpe Road · IndoLibre</title>
<style>
*{box-sizing:border-box}body{background:#101914;color:#faf7e9;margin:0;font:16px/1.45 system-ui,sans-serif}
main{width:min(1190px,94%);margin:34px auto}header,footer,.bar{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
h1{font-size:clamp(31px,5vw,56px);margin:0;letter-spacing:-.045em;line-height:1.16}h2{font-size:26px;margin:24px 0 0}
.small,small{font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:700;color:#acc7b9}
a{color:#a0edd2}header>a{background:#dafa83;color:#14210a;text-decoration:none;padding:12px 21px;border-radius:9px;font-weight:700}
.hero{display:block;position:relative;margin-top:25px;background:#22322a}
.hero img{width:100%;display:block;aspect-ratio:16/9;object-fit:contain}
#meta{color:#bdd0c2}.bar{padding:13px 0 17px}.bar strong{font-size:19px}
nav{display:grid;gap:9px;grid-template-columns:repeat(8,minmax(0,1fr))}
button{font:inherit;color:inherit;cursor:pointer;border:2px solid transparent;background:transparent;text-align:left;padding:5px;border-radius:5px}
button[selected]{border-color:#dafa83;background:#222e25}button:hover{background:#26382f}button img{width:100%;display:block}button span{display:block;font-size:12px;padding-top:5px}
section{border-top:1px solid #44514a;margin-top:27px}p,footer{color:#b7c4bb}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;text-align:right}
td,th{padding:11px 7px;border-bottom:1px solid #36463b;white-space:nowrap}th{font-size:13px;font-weight:500;color:#bac8be}
td:first-child,th:first-child{text-align:left}tr:nth-child(1) td:first-child{color:#83dcc1}tr:nth-child(2) td:first-child{color:#efb674}
svg{width:100%;display:block;margin-top:14px}footer{font-size:13px;border-top:1px solid #44514a;padding-top:18px}
@media(max-width:820px){nav{grid-template-columns:repeat(4,minmax(0,1fr))}button span{font-size:11px}body{font-size:14px}.bar{gap:4px}}
</style></head>
<body><main><header><div><span class="small">IndoLibre  /  CDA · Cuttack  /  1 km</span><h1>Dr Tonpe Road</h1></div>
<a href="http://127.0.0.1:4196/">Open local drive ↗</a></header>
<a class="hero" id="open" target="_blank"><img id="hero" alt=""></a>
<div class="bar"><strong id="caption" aria-live="polite"></strong><span id="meta"></span></div>
<nav aria-label="Route previews">${frames.map(([type,title,file,d],i)=>'<button title="'+title+'" aria-label="'+title+'"><img alt="" src="'+file+'"><span>'+type+' · '+d+'</span></button>').join('')}</nav>
<p>The first five views are from a High graphics drive. The last three are offline Blender Cycles renders. Select a thumbnail or use the arrow keys. Click the large image to see it at full size.</p>
<section><h2>Driving performance</h2>
<p>Two full runs with traffic, noon lighting and a 60 FPS limit. No screenshots were taken during these timed drives. Each line shows the mean frame time per 10 metres. Lower is faster.</p>
<div style="overflow:auto"><table><thead><tr><th>Quality</th><th>Render size</th><th>Average FPS</th><th>95th percentile</th><th>Slowest frame</th><th>Over 33.3 ms</th></tr></thead>
<tbody>${reports.map(r=>'<tr><td>'+r.quality.toUpperCase()+'</td><td>'+r.canvas.join(' × ')+'</td><td>'+r.fps.toFixed(2)+'</td><td>'+r.p95Ms.toFixed(1)+' ms</td><td>'+r.worstMs.toFixed(1)+' ms</td><td>'+r.framesOver33ms+'</td></tr>').join('')}</tbody></table></div>
<svg role="img" aria-label="Frame time by distance" viewBox="-6 -5 1016 195">
<path stroke="#37473d" d="M0 20H1000 M0 70H1000 M0 120H1000 M0 150H1000"/>
<path stroke="#98a792" stroke-dasharray="6 6" d="M0 103.33H1000"/>
<g fill="#bbcabf" font-size="14"><text x="0" y="15">25 ms</text><text x="0" y="65">20 ms</text><text x="0" y="181">East · 0 m</text><text x="500" y="181" text-anchor="middle">500 m</text><text x="1000" text-anchor="end" y="181">1,000 m · West</text></g>${series}</svg>
<p>Dashed line at 16.67 ms. Tests ran on this PC in Chromium with the integrated Radeon. Other devices and lighting settings may perform differently.</p>
</section>
<footer><span>Start-Tonpe.cmd starts the local server. Choose Start driving, then follow the road west.</span>
<a href="README.md">Route notes and references</a><a href="qa/release-medium/report.json">Medium data</a><a href="qa/release-high/report.json">High data</a></footer>
</main><script>
const frames=${JSON.stringify(frames)},buttons=[...document.querySelectorAll('button')];
let current=0;
function show(i){
 current=(i+frames.length)%frames.length;
 const [type,name,file,d]=frames[current];
 document.getElementById('hero').src=file;
 document.getElementById('hero').alt=name;
 document.getElementById('open').href=file;
 document.getElementById('caption').textContent=name;
 document.getElementById('meta').textContent=(type==='Game'?'In game · High':'Blender · Cycles')+'  /  '+d+' from the eastern start';
 buttons.forEach((b,j)=>{b.toggleAttribute('selected',j===current);b.setAttribute('aria-pressed',String(j===current))});
}
buttons.forEach((b,i)=>b.onclick=()=>show(i));
document.onkeydown=e=>{if(e.key==='ArrowRight')show(current+1);if(e.key==='ArrowLeft')show(current-1)};
show(0);
</script></body></html>`;
fs.writeFileSync('Route.html',html);
console.table(reports.map(r=>({quality:r.quality,fps:r.fps,p95:r.p95Ms,dropped:r.droppedMs,issues:r.budgetIssues.join(', ')})));

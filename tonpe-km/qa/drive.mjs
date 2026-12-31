// SPDX-License-Identifier: AGPL-3.0-or-later
// node qa/drive.mjs [--quick 0] [--high] [--out NAME] [--speed 60] [--no-shots]
// Use the public menu and an emulated gamepad only. Never move the car or
// advance its clock from the test. Save every frame including streaming hitches.
import {fileURLToPath} from 'node:url';
import {resolve,dirname,join} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {control} from '../../scripts/verify/routes.mjs';

const qa=dirname(fileURLToPath(import.meta.url)), base=resolve(qa,'..'),cache=resolve(base,'../.cache-cda');
const temp=join(cache,'tmp');
mkdirSync(temp,{recursive:true});
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH||join(cache,'playwright'),XDG_CACHE_HOME:cache});
const {chromium}=await import('playwright-core');
const {values:args}=parseArgs({options:{
  quick:{type:'string'},high:{type:'boolean'},out:{type:'string'},speed:{type:'string',default:'60'},
  'no-shots':{type:'boolean'},defaults:{type:'boolean'},
}});
const sites=JSON.parse(readFileSync(join(base,'sites.json'),'utf8'));
const quick=args.quick!==undefined,pin=Number(args.quick??0),speedKmh=Number(args.speed);
assert.ok(Number.isInteger(pin)&&pin>=0&&pin<sites.pins.length,'Pick an existing pin, e.g. --quick 0');
assert.ok(speedKmh>=24&&speedKmh<=100,'Use --speed 24..100');
const [name,spawn]=sites.pins[pin], key='tonpe'+pin;
const quality=args.high?'high':'medium',viewport=args.high?{width:1600,height:900}:{width:1280,height:720};
const label=args.out??((quick?key:'drive')+'-'+quality);
assert(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(label),'Use a simple --out NAME');
const out=join(qa,label);
mkdirSync(out,{recursive:true});
const save=(filename,value)=>writeFileSync(join(out,filename),JSON.stringify(value,null,filename==='frames.json'?0:2));
const fingerprint=relative=>createHash('sha256').update(readFileSync(join(base,relative))).digest('hex');
const modelSHA256=fingerprint('assets/tonpe.glb'), clientSHA256=fingerprint('overlay/_next/static/sim.js');
const route={points:sites.path.map(([x,,z])=>[x,z]),speedKmh,name,key,spawn,quick,shots:!args['no-shots']};
// Reuse the exact WebGL counters from the browser release test. Restrict
// the source slice to its existing self-contained observer.
const verify=readFileSync(resolve(base,'../scripts/verify/city-browser.mjs'),'utf8');
const observer=verify.slice(verify.indexOf('function observe()'),verify.indexOf('async function drive(')).trim();
assert.ok(observer.startsWith('function observe()')&&observer.endsWith('}'));
const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),(process.env.ProgramFiles||'')+'/Google/Chrome/Application/chrome.exe',
 (process.env['ProgramFiles(x86)']||'')+'/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
const url='http://127.0.0.1:4196/?diagnostics=1';
const browser=await chromium.launch({executablePath,headless:true,args:['--enable-precise-memory-info']});

async function measure(route){
  const q=window.qa,gl=q.gl,dbg=gl.getExtension('WEBGL_debug_renderer_info');
  const device=gl.getParameter(dbg?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
  const {points,quick}=route;
  const spans=[],frames=[],tiles=new Set();
  let total=0;
  for(let i=1;i<points.length;i++){
    const [x,z]=points[i-1],dx=points[i][0]-x,dz=points[i][1]-z,len=Math.hypot(dx,dz);
    if(len>0){spans.push([x,z,dx/len,dz/len,len,total]);total+=len}
  }
  const project=pose=>{
    let station=0,dist=Infinity;
    for(let j=0;j<spans.length;j++){
      const s=spans[j],u=pose.x-s[0],v=pose.z-s[1],a=Math.max(0,Math.min(s[4],u*s[2]+v*s[3]));
      const r=(u-a*s[2])**2+(v-a*s[3])**2;
      if(r<dist){dist=r;station=s[5]+a}
    }
    return [station,Math.sqrt(dist)];
  };
  const before=q.live.inspectMaterials(),startGeo=q.live.inspectCity(),warm=q.rendered;
  const size=[q.canvas.width,q.canvas.height];
  const events=[],thresholds=quick||!route.shots?[]:[230,465,677,875,1018];
  let first,last,end,idx=0,previous=0;
  const cutoff=quick?6000:Math.max(100000,5400000/route.speedKmh+30000);
  function checkGL(){
    const err=gl.getError();
    if(gl.isContextLost()||err!==gl.NO_ERROR)q.errors.push('WebGL error '+err);
  }
  checkGL();
  if(!quick)window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Frame stream stopped')),cutoff+15000);
    q.consume=(d,calls)=>{
      const at=performance.now(), p=d.pose, stream=d.stream;
      if(!first){first=p;last=at}
      const ms=frames.length?at-frames[0].at:0;
      const [s,offset]=project(p);
      const id='tile_'+Math.floor(p.x/500)+'_'+Math.floor(p.z/500);
      tiles.add(id);
      const missing=!!(p.waiting||stream.retry||!d.tiles.includes(id+'/collider')||!d.tiles.includes(id+'/lod0'));
      frames.push({at,ms,dt:at-last,s,offset,x:p.x,y:p.y,z:p.z,tick:p.tick,kmh:p.speedKmh,draws:calls.draws,
        three:d.draws,triangles:calls.triangles,tri:d.memory.triangles,originError:d.origin.errorM,
        heap:performance.memory?.usedJSHeapSize,cpuMs:d.cpuMs,gpuMs:d.gpuFrames?.at(-1)?.totalMs,
        pending:stream.pending,active:stream.active,missing,loaded:d.tiles.length,quality:d.quality.quality,
        trafficDensity:d.quality.trafficDensity,pixelRatio:d.quality.pixelRatio});
      last=at;
      if(!quick){
        const input=window.control(route,p,ms/1000);
        q.pad.axes[0]=input.steer;q.pad.buttons[7].value=input.throttle;q.pad.buttons[6].value=input.brake;
        if(s>=thresholds[idx]){
          const station=thresholds[idx++];
          events.push({station,s,ms});
          window.takeShot(station).catch(e=>q.errors.push(String(e)));
        }
        if(s>=previous+200){previous=s;window.progress(s,ms,p.speedKmh)}
      }
      if(ms>=cutoff||(!quick&&s>=1065)){
        end=p;clearTimeout(timer);q.consume=null;
        q.pad.axes[0]=0;q.pad.buttons[7].value=0;q.pad.buttons[6].value=quick?0:1;
        resolve();
      }
    };
  });
  checkGL();
  return {frames,first,end,startGeo,endGeo:q.live.inspectCity(),before,after:q.live.inspectMaterials(),device,
    size,warm,car:q.live.car,tiles:[...tiles],initialQuality:q.initialQuality,events,errors:q.errors,loads:q.loads};
}

const errors=[],images=[],assets=new Set(),tasks=[];
const context=await browser.newContext({viewport,deviceScaleFactor:1,serviceWorkers:'block'});
const page=await context.newPage();
const shot=async caption=>{
  const path=join(out,caption+'.png');
  await page.screenshot({path,timeout:10000});
  images.push(caption+'.png');
};
try{
  page.on('pageerror',e=>errors.push(e.message));
  page.on('crash',()=>errors.push('Browser crashed'));
  page.on('console',m=>{
    if(m.type()==='error'||/WebGL: INVALID|Could not decode|GL_INVALID|shader error|surface unavailable|[Ff]ailed to load/i.test(m.text()))
      errors.push(m.text().slice(0,500));
  });
  page.on('response',r=>{
    if(r.status()>=400)errors.push(r.status()+' '+r.url());
    else if(r.url().includes('/tonpe/'))assets.add(new URL(r.url()).pathname);
  });
  page.on('requestfailed',r=>{if(!r.failure()?.errorText.includes('ERR_ABORTED'))errors.push(r.url()+' '+r.failure()?.errorText)});
  await page.exposeFunction('takeShot',n=>{
    const task=shot('s'+String(n).padStart(4,'0')).catch(e=>errors.push(e.message));
    tasks.push(task); return task;
  });
  await page.exposeFunction('progress',(s,ms,speed)=>console.log('s',s.toFixed(0),'m',Math.round(ms/1000),'s',speed.toFixed(1),'km/h'));
  await page.addInitScript('('+observer+')();window.control='+control.toString());
  await page.goto(url,{timeout:60000});
  const button=name=>page.getByRole('button',{name,exact:true});
  const menu=name=>page.getByRole('combobox',{name,exact:true});
  const start=button('Start driving');
  await start.waitFor({timeout:60000});
  if(args.defaults){
    assert.equal(await menu('Drive area').inputValue(),'cuttack');
    assert.equal(await menu('Starting point').inputValue(),key);
  }else {
  await button('Free roam').click();
  await menu('Drive area').selectOption('cuttack');
  await menu('Starting point').selectOption(key);
  await button('Settings').click();
  await page.getByRole('group',{name:'Time of day'}).getByRole('button',{name:'Noon',exact:true}).click();
  await menu('Graphics quality').selectOption(quality);
  const traffic=page.getByRole('checkbox',{name:'Ambient traffic'});
  await traffic.check();
  assert.ok(await traffic.isChecked());
  await button('Close').click();
  }
  console.log('Starting',name,quality,quick?'stationary':speedKmh+' km/h','→',out);
  const startMs=Date.now();
  await start.click();
  await page.waitForFunction(()=>window.qa.live?.pose.tick>5,null,{timeout:75000});
  await page.keyboard.down('Space');
  await page.waitForFunction(()=>{
    const f=window.qa.live;
    return f&&window.qa.rendered>=140&&f.pose.tick>1150&&!f.pose.waiting&&!f.stream.pending&&!f.stream.active&&f.tiles.length===f.stream.wanted;
  },null,{timeout:90000});
  const warmupMs=Date.now()-startMs;
  const raw=await page.evaluate(measure,route);
  await Promise.all(tasks);
  if(route.shots)await shot(quick?key:'finish');
  const {frames,first,end}=raw;
  const ms=frames.at(-1).ms;
  const dt=frames.slice(1).map(f=>f.dt).sort((a,b)=>a-b);
  const percentile=q=>dt[Math.ceil(q*dt.length)-1];
  const peak=k=>Math.max(...frames.map(f=>f[k]));
  const avg=k=>frames.reduce((n,f)=>n+f[k],0)/frames.length;
  const delta=k=>end.timing[k]-first.timing[k];
  errors.push(...raw.errors);
  if(modelSHA256!==fingerprint('assets/tonpe.glb') || clientSHA256!==fingerprint('overlay/_next/static/sim.js'))
    errors.push('Build changed during test');
  if(!raw.startGeo.blenderChunks || !raw.endGeo.blenderChunks)errors.push('Missing Blender scenery');
  for(const file of ['tonpe.glb','botany.webp','soil.webp','shade.webp','road.webp']){
    if(!assets.has('/tonpe/'+file))errors.push('Missing '+file);
  }
  if(Math.hypot(first.x-spawn.x,first.z-spawn.z)>2)errors.push('Incorrect spawn');
  if(!quick&&(frames.at(-1).s<1065||Math.abs(frames[0].s-65)>1))errors.push('Incomplete route');
  if(quick&&Math.hypot(end.x-first.x,end.z-first.z)>.5)errors.push('Stationary test moved');
  if(frames.some(f=>f.missing)||raw.loads.some(l=>l.status==='error'))errors.push('Missing current physics or visual tile');
  if(frames.some(f=>f.draws!==f.three||Math.abs(f.triangles-f.tri)>=1))errors.push('WebGL and Three counters disagree');
  for(const sample of [raw.before,raw.after])if(!sample.checked||sample.black.length||sample.missing.length)errors.push('Missing or black materials');
  const report={mode:quick?'stationary':'drive',name,key,quality:args.defaults?'Auto':quality,traffic:true,time:'noon',viewport,
    modelSHA256,clientSHA256,device:raw.device,browser:browser.version(),car:raw.car,warmupMs,warmupFrames:raw.warm,canvas:raw.size,
    frames:frames.length,ms,fps:dt.length*1000/ms,p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),
    worstMs:dt.at(-1),avgDraws:avg('draws'),peakDraws:peak('draws'),peakTriangles:peak('triangles'),
    peakHeapMiB:peak('heap')/1048576,avgCpuMs:avg('cpuMs'),framesOver33ms:dt.filter(v=>v>33.34).length,
    initialQuality:raw.initialQuality?.quality,scales:[...new Set(frames.map(f=>f.pixelRatio))],
    trafficDensity:[...new Set(frames.map(f=>f.trafficDensity))],peakKmh:peak('kmh'),
    startStation:frames[0].s,endStation:frames.at(-1).s,maxOffset:peak('offset'),
    meters:Math.hypot(end.x-first.x,end.z-first.z),physicsHz:(end.tick-first.tick)*1000/delta('elapsedMs'),
    droppedMs:delta('droppedMs'),waitingMs:delta('waitingMs'),nonRoadTicks:end.nonRoadTicks-first.nonRoadTicks,
    lostContactTicks:end.lostContactTicks-first.lostContactTicks,tiles:raw.tiles,missingFrames:frames.filter(f=>f.missing).length,
    startGeometry:raw.startGeo,endGeometry:raw.endGeo,assets:[...assets].sort(),images,shotEvents:raw.events,errors};
  const issues=[];
  if(report.fps<59||report.p95Ms>22)issues.push('Frame rate or pacing');
  if(report.peakDraws>=150||report.peakTriangles>2e6||report.peakHeapMiB>512)issues.push('Graphics or heap budget');
  if(report.physicsHz<499||report.physicsHz>501||report.droppedMs||report.waitingMs||report.nonRoadTicks||report.lostContactTicks)issues.push('Physics budget');
  report.budgetIssues=issues;
  report.passed=!issues.length&&!errors.length;
  save('frames.json',raw); save('report.json',report);
  console.log(report.meters.toFixed(1)+' m',report.fps.toFixed(2)+' fps',report.p95Ms.toFixed(1)+' ms p95',
    report.avgDraws.toFixed(1)+' avg draws',report.peakDraws+' peak',report.peakTriangles+' tris',report.physicsHz.toFixed(2)+' Hz',
    report.peakHeapMiB.toFixed(1)+' MiB',report.missingFrames+' missing frames',errors,issues);
  if(!report.passed)process.exitCode=1;
}catch(e){
  await shot('failure').catch(()=>{});
  save('failure.json',{error:e.message,errors,assets:[...assets]});
  console.error(e,errors);process.exitCode=1;
}finally{await browser.close()}

// SPDX-License-Identifier: AGPL-3.0-or-later
// node qa/drive.mjs --all --out release
// node qa/drive.mjs --key cda06,cda09 --no-shots --out sample
// node qa/drive.mjs --key cda18 --distance 1000 --out long
// The server, public garage and actual gamepad/physics path are unchanged.
// Screenshots are taken after the timed drive to avoid stalling its frames.
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {control} from '../../scripts/verify/routes.mjs';

const qa=dirname(fileURLToPath(import.meta.url)),base=dirname(qa);
const cache=resolve(base,'../.cache-cda'),temp=join(cache,'tmp');
mkdirSync(temp,{recursive:true});
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,XDG_CACHE_HOME:cache,
  PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH||join(cache,'playwright')});
const {chromium}=await import('playwright-core');
const {limits}=await import('../../scripts/verify/city-browser.mjs');
const {values:args}=parseArgs({options:{
  all:{type:'boolean'},key:{type:'string'},out:{type:'string'},
  'no-shots':{type:'boolean'},seconds:{type:'string'},distance:{type:'string'},
}});
assert(!(args.key&&args.all),'Choose --all or --key KEY[,KEY...]');
assert(!(args.seconds&&args.distance),'Pick --seconds or --distance, in metres');
const ms=Number(args.seconds??9)*1000,distance=Number(args.distance??0);
assert(Number.isFinite(ms)&&ms>0,'Use a positive number of seconds');
if(args.distance!==undefined)assert(Number.isFinite(distance)&&distance>0,'Invalid --distance');
const source=readFileSync(join(base,'routes.json'));
const routes=JSON.parse(source.toString('utf8').replace(/^\uFEFF/,''));
const byKey=new Map(routes.map(r=>[r.key,r]));
assert(byKey.size===routes.length&&byKey.size>0,'Routes must have distinct keys');
const keys=args.key?args.key.split(',').map(k=>k.trim()):[...byKey.keys()];
assert(new Set(keys).size===keys.length,'Avoid duplicate route keys');
const safe=/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
for(const k of keys){
  const r=byKey.get(k);
  assert(r&&safe.test(k),'Unknown drive '+k);
  assert(r.points?.length>=2&&r.points.every(([x,z])=>Number.isFinite(x)&&Number.isFinite(z)),k+' needs a connected path');
  assert([r.spawn?.x,r.spawn?.y,r.spawn?.z,r.spawn?.heading,r.speedKmh].every(Number.isFinite)&&r.speedKmh>0,k+' needs spawn and speed');
}
const label=args.out||((args.key?keys.join('-'):'all')+'-medium');
assert(safe.test(label),'Use a simple folder name after --out');
const out=join(qa,label);
mkdirSync(out,{recursive:true});
const url='http://127.0.0.1:4206/?diagnostics=1',viewport={width:1280,height:720};
const sha=buf=>createHash('sha256').update(buf).digest('hex');
function save(name,data,pretty=true){
  const target=join(out,name+'.json'),bytes=JSON.stringify(data,null,pretty?2:0)+'\n';
  writeFileSync(target+'.tmp',bytes);
  renameSync(target+'.tmp',target);
  return sha(bytes);
}
function fingerprints(){
  const assets=['routes.json','assets/index.json','assets/atlas.webp','assets/uv.json','assets/paving.webp',
    'overlay/_next/static/sim.js','overlay/_next/static/tile-worker.js','overlay/_next/static/geometry.js','assets/horizon.webp','assets/verges.json',
    'assets/streets.json','data/places.json','../tonpe-km/assets/tonpe.glb','../tonpe-km/src/frontages.json'];
  return Object.fromEntries(assets.filter(f=>existsSync(join(base,f))).map(f=>[f,sha(readFileSync(join(base,f)))]));
}
// Use the existing counter implementation without launching its release
// server or changing the game's visible start list or spawn locations.
const verify=readFileSync(resolve(base,'../scripts/verify/city-browser.mjs'),'utf8');
const observer=verify.slice(verify.indexOf('function observe()'),verify.indexOf('async function drive(')).trim();
assert(observer.startsWith('function observe()')&&observer.endsWith('}'),'Check current WebGL observer');
const exec=[process.env.CHROME_PATH,chromium.executablePath(),(process.env.ProgramFiles||'')+'/Google/Chrome/Application/chrome.exe',
  (process.env['ProgramFiles(x86)']||'')+'/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
const browser=await chromium.launch({executablePath:exec,headless:true,args:['--enable-precise-memory-info']});
const report={url,viewport,quality:'medium',traffic:true,time:'noon',cap:60,durationMs:distance?null:ms,distanceM:distance||null,
  browser:browser.version(),limits,keys,full:keys.length===routes.length,shots:!args['no-shots'],
  files:fingerprints(),started:new Date().toISOString(),passed:false,runs:[],errors:[]};

// Executed inside the game page. Copy scalar telemetry only. The worker and
// renderer supply independent timestamps and independent submission counts.
async function measure({route,duration,distance}){
  const q=window.qa,gl=q.gl,dbg=gl.getExtension('WEBGL_debug_renderer_info');
  const device=gl.getParameter(dbg?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
  const spans=[],frames=[],tiles=new Set();
  let station=0,origin=0;
  const cutoff=distance?distance*7200/route.speedKmh+20000:duration;
  for(let i=1;i<route.points.length;i++){
    const [x,z]=route.points[i-1],dx=route.points[i][0]-x,dz=route.points[i][1]-z,len=Math.hypot(dx,dz);
    if(len>0){spans.push([x,z,dx/len,dz/len,len,station]);station+=len;}
  }
  if(!spans.length)throw Error('Degenerate route');
  function project(p){
    let s=0,best=Infinity;
    for(const [x,z,ux,uz,len,start] of spans){
      const dx=p.x-x,dz=p.z-z,pos=Math.max(0,Math.min(len,dx*ux+dz*uz));
      const d=(dx-pos*ux)**2+(dz-pos*uz)**2;
      if(d<best){best=d;s=start+pos;}
    }
    return [s,Math.sqrt(best)];
  }
  if(distance&&station-project(q.live.pose)[0]<distance){
    throw Error('Only '+(station-project(q.live.pose)[0]).toFixed(2)+' m of route ahead for target '+distance+' m');
  }
  const before=q.live.inspectMaterials(),startGeo=q.live.inspectCity(),warm=q.rendered;
  const canvas=[q.canvas.width,q.canvas.height],startMounted=q.live.tiles.slice();
  function checkGL(){
    const err=gl.getError();
    if(gl.isContextLost()||err!==gl.NO_ERROR)q.errors.push('WebGL error '+err);
  }
  let first,last,end;
  checkGL();
  window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{q.consume=null;reject(Error('Rendered frame stream stopped'));},cutoff+14000);
    q.consume=(d,calls)=>{
      const at=performance.now(),p=d.pose,stream=d.stream;
      if(!first){first={...p};last=at;}
      const ms=frames.length?at-frames[0].at:0;
      const [s,offset]=project(p);
      if(!frames.length)origin=s;
      const id='tile_'+Math.floor(p.x/500)+'_'+Math.floor(p.z/500);
      tiles.add(id);
      const missing=!!(p.waiting||stream.retry||!d.tiles.includes(id+'/collider')||!d.tiles.includes(id+'/lod0'));
      frames.push({at,ms,dt:at-last,s,offset,x:p.x,y:p.y,z:p.z,tick:p.tick,kmh:p.speedKmh,draws:calls.draws,
        three:d.draws,triangles:calls.triangles,subdraws:calls.subdraws,tri:d.memory.triangles,originError:d.origin.errorM,
        heap:performance.memory?.usedJSHeapSize,cpuMs:d.cpuMs,gpuMs:d.gpuFrames?.at(-1)?.totalMs,
        pending:stream.pending,active:stream.active,missing,loaded:d.tiles.length,quality:d.quality.quality,
        trafficDensity:d.quality.trafficDensity,pixelRatio:d.quality.pixelRatio});
      last=at;
      if(ms>=cutoff||(distance&&s-origin>=distance)){
        end={...p};clearTimeout(timer);q.consume=null;
        q.pad.axes[0]=q.pad.buttons[7].value=0;q.pad.buttons[6].value=1;
        resolve();
      }else{
        const input=window.control(route,p,ms/1000);
        q.pad.axes[0]=input.steer;q.pad.buttons[7].value=input.throttle;q.pad.buttons[6].value=input.brake;
      }
    };
  });
  checkGL();
  return {route,frames,first,end,startGeo,endGeo:q.live.inspectCity(),before,after:q.live.inspectMaterials(),device,
    canvas,warm,car:q.live.car,tiles:[...tiles],startMounted,endMounted:q.live.tiles.slice(),initialQuality:q.initialQuality,
    warmup:q.warmup,errors:q.errors,loads:q.loads};
}

function assess(run,raw) {
  const {first,end,frames,route}=raw;
  const elapsed=frames.at(-1).ms;
  const dt=frames.slice(1).map(f=>f.dt).sort((a,b)=>a-b);
  const percentile=p=>dt[Math.ceil(p*dt.length)-1];
  const peak=k=>Math.max(...frames.map(f=>f[k]));
  const avg=k=>frames.reduce((n,f)=>n+f[k],0)/frames.length;
  const delta=k=>end.timing[k]-first.timing[k];
  const issues=run.budgetIssues, errors=run.errors;
  Object.assign(run,{device:raw.device,canvas:raw.canvas,car:raw.car,warmupFrames:raw.warm,frames:frames.length,
    ms:elapsed,fps:dt.length*1000/elapsed,avgFrameMs:elapsed/dt.length,p50Ms:percentile(.5),p95Ms:percentile(.95),
    p99Ms:percentile(.99),worstMs:dt.at(-1),avgDraws:avg('draws'),peakDraws:peak('draws'),avgTriangles:avg('triangles'),
    peakTriangles:peak('triangles'),peakHeapMiB:peak('heap')/1048576,avgCpuMs:avg('cpuMs'),
    framesOver33ms:dt.filter(v=>v>33.34).length,initialQuality:raw.initialQuality?.quality,
    scales:[...new Set(frames.map(f=>f.pixelRatio))],trafficDensity:[...new Set(frames.map(f=>f.trafficDensity))],
    qualityLevels:[...new Set(frames.map(f=>f.quality))],peakKmh:peak('kmh'),startStation:frames[0].s,
    endStation:frames.at(-1).s,maxOffset:peak('offset'),meters:Math.hypot(end.x-first.x,end.z-first.z),
    physicsHz:(end.tick-first.tick)*1000/delta('elapsedMs'),wallHz:(end.tick-first.tick)*1000/elapsed,
    droppedMs:delta('droppedMs'),waitingMs:delta('waitingMs'),nonRoadTicks:end.nonRoadTicks-first.nonRoadTicks,
    lostContactTicks:end.lostContactTicks-first.lostContactTicks,tiles:raw.tiles,missingFrames:frames.filter(f=>f.missing).length,
    startGeo:raw.startGeo,endGeo:raw.endGeo});
  errors.push(...raw.errors);
  if(!raw.startGeo?.cdaMeshes||!raw.endGeo?.cdaMeshes)errors.push('Missing Blender scenery at start or finish');
  if(Math.hypot(first.x-route.spawn.x,first.z-route.spawn.z)>2)errors.push('Incorrect start from garage');
  run.longitudinalM=run.endStation-run.startStation;
  if(distance&&run.longitudinalM<distance)errors.push('Longitudinal distance target missed');
  if(raw.warm<120||(!distance&&elapsed<ms)||run.initialQuality!=='medium')errors.push('Wrong preset or incomplete capture');
  if(run.longitudinalM<=0||(elapsed>=limits.durationMs&&run.peakKmh<=10))errors.push('Car did not drive');
  if(elapsed<limits.durationMs)issues.push('Duration below release minimum');
  if(run.missingFrames||raw.loads.some(l=>l.status==='error'))errors.push('Missing visual or physics tiles');
  if(frames.some(f=>![f.heap,f.tick,f.kmh,f.draws,f.triangles,f.cpuMs,f.pixelRatio,f.trafficDensity].every(Number.isFinite)
      ||f.draws<1||f.triangles<100||f.originError>1e-5))errors.push('Invalid frame diagnostics');
  if(!run.trafficDensity.some(d=>d>0))errors.push('No traffic density');
  if(frames.some(f=>f.draws!==f.three||Math.abs(f.triangles-f.tri)>=1))errors.push('WebGL and Three counters disagree');
  for(const sample of [raw.before,raw.after])if(!sample.checked||sample.black.length||sample.missing.length)errors.push('Missing or black materials');
  if(run.fps<limits.minFps||run.p95Ms>limits.maxP95Ms)issues.push('Frame rate or pacing');
  if(run.peakDraws>=limits.maxDrawsExclusive||run.peakTriangles>limits.maxTriangles||peak('heap')>limits.maxHeapBytes)
    issues.push('Graphics or heap budget');
  if(!(run.physicsHz>=limits.minPhysicsHz&&run.physicsHz<=limits.maxPhysicsHz)||
      Math.abs(delta('elapsedMs')-elapsed)>=50||run.droppedMs||run.waitingMs||run.nonRoadTicks||run.lostContactTicks)
    issues.push('Physics budget');
}

const settled=()=>{
  const q=window.qa,f=q.live;
  return f&&q.rendered>=120&&f.pose.tick>1000&&!f.pose.waiting&&
    !f.stream.pending&&!f.stream.active&&f.tiles.length===f.stream.wanted;
};
let active=null;
function record(msg){(active?.errors??report.errors).push(msg);}
function writeReport(){save('report',report);}
function orient(route) {
  const points=route.points.filter(([x,z],i,p)=>i===0||x!==p[i-1][0]||z!==p[i-1][1]);
  const {x,z,heading}=route.spawn;
  let best=Infinity,reverse=false;
  for(let i=1;i<points.length;i++){
    const [a,b]=points[i-1],u=points[i][0]-a,v=points[i][1]-b;
    const t=Math.max(0,Math.min(1,((x-a)*u+(z-b)*v)/(u*u+v*v)));
    const d=(x-a-t*u)**2+(z-b-t*v)**2;
    if(d<best){best=d;reverse=u*Math.sin(heading)-v*Math.cos(heading)<0;}
  }
  return {...route,points:reverse?points.reverse():points};
}
try{
  const context=await browser.newContext({viewport,deviceScaleFactor:1,serviceWorkers:'block'});
  const page=await context.newPage();
  page.on('pageerror',e=>record(e.message));
  page.on('crash',()=>record('Browser page crashed'));
  page.on('console',m=>{
    if(m.type()==='error'||/WebGL: INVALID|Could not decode|GL_INVALID|shader error|surface unavailable|[Ff]ailed to load/i.test(m.text()))
      record(m.text().slice(0,500));
  });
  page.on('response',r=>{
    const name=new URL(r.url()).pathname;
    if(r.status()>=400)record(r.status()+' '+r.url());
    else if(active&&(/\.(glb|bin|webp)$/i.test(name)||name.includes('/cda/')))active.assets.push(name);
  });
  page.on('requestfailed',r=>{
    if(!r.failure()?.errorText.includes('ERR_ABORTED'))record(r.url()+' '+r.failure()?.errorText);
  });
  await page.addInitScript('('+observer+')();window.control='+control.toString());
  const button=name=>page.getByRole('button',{name,exact:true});
  const menu=name=>page.getByRole('combobox',{name,exact:true});
  const start=button('Start driving');
  async function garage(){
    await page.goto(url,{timeout:60000});
    await start.waitFor({timeout:60000});
    await button('Free roam').click();
    await menu('Drive area').selectOption('cuttack');
    await button('Settings').click();
    await page.getByRole('group',{name:'Time of day'}).getByRole('button',{name:'Noon',exact:true}).click();
    await menu('Graphics quality').selectOption('medium');
    await menu('Frame limit').selectOption('60');
    const traffic=page.getByRole('checkbox',{name:'Ambient traffic'});
    await traffic.check();
    assert(await traffic.isChecked()&&await menu('Graphics quality').inputValue()==='medium'&&await menu('Frame limit').inputValue()==='60');
    await button('Close').click();
  }
  console.log('CDA drives',keys.length,distance?distance+' m':ms/1000+' s','Medium 1280×720 noon traffic 60 fps',out);
  writeReport();
  let initialize=true;
  for(const key of keys){
    const route=orient(byKey.get(key));
    const run={key,name:route.name,sector:route.sector,targetKmh:route.speedKmh,errors:[],budgetIssues:[],assets:[],passed:false};
    active=run;
    report.runs.push(run);
    console.log('Starting',key,route.name,route.speedKmh+' km/h');
    try{
      if(initialize){await garage();initialize=false;}
      await start.waitFor();
      await menu('Starting point').selectOption(key,{timeout:15000});
      assert.equal(await menu('Starting point').inputValue(),key);
      await page.evaluate(()=>{
        const q=window.qa;
        q.pad.axes[0]=q.pad.buttons[6].value=q.pad.buttons[7].value=0;
        q.loads=[];q.errors=[];q.live=null;q.rendered=0;q.warmup=null;q.initialQuality=null;q.gl=null;q.consume=null;
      });
      const t0=Date.now();
      await start.click();
      await page.waitForFunction(()=>window.qa.live?.pose.tick>5,null,{timeout:75000});
      run.firstFrameMs=Date.now()-t0;
      await page.keyboard.down('Space');
      await page.waitForFunction(settled,null,{timeout:90000});
      // A streamed scene may finish after the base map. Do not include
      // startup or screenshot encoding in the timed driving interval.
      await page.waitForFunction(()=>window.qa.live?.inspectCity?.().cdaMeshes>0,null,{timeout:30000,polling:350});
      await page.waitForFunction(settled,null,{timeout:15000});
      run.warmupMs=Date.now()-t0;
      console.log('Ready',key,'first frame',run.firstFrameMs+' ms','warm',run.warmupMs+' ms');
      const raw=await page.evaluate(measure,{route,duration:ms,distance});
      await page.keyboard.up('Space');
      if(!args['no-shots']){
        run.screenshot=key+'.png';
        run.screenshotSha256=sha(await page.screenshot({path:join(out,run.screenshot),timeout:15000}));
      }
      await page.waitForFunction(settled,null,{timeout:30000});
      Object.assign(raw,await page.evaluate(()=>({
        mounted:window.qa.live.tiles,settledPose:window.qa.live.pose,loads:window.qa.loads,errors:window.qa.errors,
      })));
      run.telemetry=key+'.json';
      run.telemetrySha256=save(key,raw,false);
      assess(run,raw);
      await page.keyboard.press('Escape');
      await button('Garage').click({timeout:15000});
      await start.waitFor();
      console.log(key,run.fps.toFixed(2)+' fps',run.p95Ms.toFixed(1)+' ms p95',run.longitudinalM.toFixed(1)+' m',
        run.avgDraws.toFixed(1)+' avg draws',run.peakDraws+' peak',run.peakTriangles+' tris',run.physicsHz.toFixed(2)+' Hz',
        run.peakHeapMiB.toFixed(1)+' MiB',run.missingFrames+' missing frames',run.lostContactTicks+' lost contact ticks',
        'traffic',run.trafficDensity,'Blender meshes',run.startGeo?.cdaMeshes,'→',run.endGeo?.cdaMeshes,run.errors,run.budgetIssues);
    }catch(e){
      run.errors.push(e.message);
      console.error('Failure',key,run.errors);
      if(!args['no-shots'])await page.screenshot({path:join(out,key+'-failure.png'),timeout:5000}).catch(()=>{});
      await page.keyboard.up('Space').catch(()=>{});
      // A failed scene cannot be trusted to return to the public menu.
      // Reload the same page for the next key and keep the failure in the report.
      initialize=true;
    }
    run.assets=[...new Set(run.assets)].sort();
    run.passed=!run.errors.length&&!run.budgetIssues.length;
    active=null;
    writeReport();
  }
  await context.close();
  if(JSON.stringify(fingerprints())!==JSON.stringify(report.files))report.errors.push('Build changed during test');
  const valid=report.runs.filter(r=>Number.isFinite(r.fps));
  if(valid.length){
    report.fps=1000*valid.reduce((v,r)=>v+r.frames-1,0)/valid.reduce((v,r)=>v+r.ms,0);
    report.minFps=Math.min(...valid.map(r=>r.fps));
    report.worstP95Ms=Math.max(...valid.map(r=>r.p95Ms));
    report.peakDraws=Math.max(...valid.map(r=>r.peakDraws));
    report.peakTriangles=Math.max(...valid.map(r=>r.peakTriangles));
  }
  report.passed=report.runs.length===keys.length&&report.runs.every(r=>r.passed)&&report.errors.length===0;
}catch(e){
  report.errors.push(e.message);
  console.error(e);
}finally{
  report.finished=new Date().toISOString();
  writeReport();
  console.log('CDA browser checks:',report.runs.filter(r=>r.passed).length+'/'+keys.length,'passed',report.errors);
  if(!report.passed)process.exitCode=1;
  await browser.close();
}

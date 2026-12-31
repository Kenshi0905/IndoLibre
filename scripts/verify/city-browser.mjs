// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser release gate. Serve the export verbatim except for one graph-derived
// launch pin. Controller inputs go through the normal gamepad and worker paths.
// All runs reuse one WebGL context so returning to the garage exercises disposal.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { control } from './routes.mjs';
import { cdaStarts } from '../site/cda-starts.mjs';

// Absolute east/south metres in the Cuttack tangent plane. Includes W489208006
// from Jobra Circle, W459552689 alongside Ravenshaw's gate and W322964367
// south of the Chowdhuri Bazar address at OSM node 7079004189.
export const pins = [
  ['buxi', 'Buxi Bazaar', '77355403', -1010, -1128, 24],
  ['choudhury', 'Choudhury Bazaar', '322964367', -1268, -24, 22],
  ['badambadi', 'Badambadi', '1014249702', -51, 439, 32],
  ['cda', 'CDA Sector 6', '462049745', -4447, -1673, 30],
  ['barabati', 'Barabati Stadium', '1230825646', -1505, -2179, 39],
  ['jobra', 'Jobra Barrage', '489208006', 1898, -1944, 48],
  ['mahanadi', 'Mahanadi Bridge', '44946872', 2755, -1416, 110],
  ['college', 'College Square', '459552689', 1407, -439, 30],
  ['ring', 'Ring Road', '1213513245', -1378, -2580, 46],
  ['ranihat', 'Ranihat', '1479320070', 902, -568, 30],
  ['mangalabag', 'Mangalabag', '90613703', 375, -985, 33],
  ['grove', 'Wooded approach', '322931822', -6838, 4347, 39],
  ['buxi_market','Buxi Bazar Road','749341538',-617.22,-1508.74,24],
  ['choudhury_market','Choudhury Bazaar shops','408905341',-1569,-207,21],
  ...cdaStarts.map(([id,name,way,,x,z,kph])=>[id,name,way,x,z,kph]),
];
export const limits = Object.freeze({
  targetFps: 60, minFps: 59, maxP95Ms: 22, maxDrawsExclusive: 150, maxTriangles: 2_000_000,
  maxHeapBytes: 512*1024*1024, minPhysicsHz: 499, maxPhysicsHz: 501, durationMs: 5000,
});
const viewport = { width:1280, height:720 };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const writeJSON = (file,value) => {
  const bytes = JSON.stringify(value,null,2)+'\n';
  writeFileSync(file+'.tmp',bytes);
  renameSync(file+'.tmp',file);
  return sha(bytes);
};

export function pathFor(graph,[id,name,way,x,z,speedKmh],index) {
  const road = graph.edges.filter(e => String(e.way)===way);
  let first = -1, best = 50;
  for (const [i,e] of road.entries()) {
    const node = graph.nodes[e.a], d = Math.hypot(node.x-x,node.z-z);
    if (d<best) { best=d; first=i; }
  }
  assert(first>=0,'Missing source way or launch node at '+name);
  const start = graph.nodes[road[first].a], points = [[start.x,start.z]];
  let length = 0;
  for (let i=first;i<road.length && length<175;i++) {
    const e = road[i], a=graph.nodes[e.a], b=graph.nodes[e.b];
    if (i>first && road[i-1].b!==e.a) break;
    const span = Math.hypot(b.x-a.x,b.z-a.z);
    assert(span>0 && span<=13,'Disconnected road at '+name);
    if (id==='jobra'||id==='mahanadi') assert(e.bridge,'Bridge metadata lost at '+name);
    points.push([b.x,b.z]);
    length+=span;
  }
  assert(length>=speedKmh*5/3.6+12,'Short centreline at '+name);
  const spawn = {x:start.x,y:start.y,z:start.z,heading:Math.atan2(points[1][0]-start.x,start.z-points[1][1])};
  return { id,name,way,node:road[first].a,spawn,points,speedKmh,car:index%2?'liana':'lc-gt3' };
}

const types = {'.js':'application/javascript','.json':'application/json','.wasm':'application/wasm',
  '.html':'text/html','.css':'text/css','.ico':'image/x-icon','.png':'image/png','.webp':'image/webp',
  '.svg':'image/svg+xml','.glb':'model/gltf-binary','.woff2':'font/woff2','.wav':'audio/wav','.ogg':'audio/ogg'};
function serverFor(root,manifest,state) {
  return createServer((req,res)=>{
    const pathname = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    const file = resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
    if (req.method!=='GET'||!file.startsWith(root+sep)||!statSync(file,{throwIfNoEntry:false})?.isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const data = pathname==='/world/cuttack/world_manifest.json'
      ? Buffer.from(JSON.stringify({...manifest,landmarks:{...manifest.landmarks,verification:state.route.spawn}}))
      : readFileSync(file);
    if (pathname.endsWith('.glb')) state.loads.add(pathname);
    res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream',
      'Cache-Control':'no-store','Content-Length':data.length});
    res.end(data);
  });
}

// Independent count of API submissions on the actual game canvas between
// completed frames. This includes shadow, reflection and post passes. Count
// one WEBGL_multi_draw submission as one call and report subdraws separately.
function observe() {
  const counts = new WeakMap(), wrapped = new WeakSet();
  const proto = WebGL2RenderingContext.prototype;
  function tally(gl,mode,count,instances=1) {
    const s = counts.get(gl);
    if (!s) return;
    s.draws++;
    if (mode===gl.TRIANGLES) s.triangles+=count*instances/3;
    if (mode===gl.TRIANGLE_STRIP||mode===gl.TRIANGLE_FAN) s.triangles+=Math.max(0,count-2)*instances;
  }
  for (const key of ['drawArrays','drawElements','drawRangeElements','drawArraysInstanced','drawElementsInstanced']) {
    const original = proto[key];
    proto[key] = function(...args) {
      const count = key==='drawRangeElements'?args[3]:key.includes('Arrays')?args[2]:args[1];
      tally(this,args[0],count,key.endsWith('Instanced')?args.at(-1):1);
      return original.apply(this,args);
    };
  }
  const extension = proto.getExtension;
  proto.getExtension = function(key) {
    const ext = extension.call(this,key);
    if (ext && key.toLowerCase()==='webgl_multi_draw' && !wrapped.has(ext)) {
      wrapped.add(ext);
      for (const method of ['multiDrawArraysWEBGL','multiDrawElementsWEBGL',
          'multiDrawArraysInstancedWEBGL','multiDrawElementsInstancedWEBGL']) {
        const invoke = ext[method];
        if (!invoke) continue;
        ext[method] = (...args)=>{
          const s = counts.get(this);
          if (s) {
            const n=args.at(-1), k=method.includes('Arrays')?3:1;
            s.draws++; s.subdraws+=n;
            if (args[0]===this.TRIANGLES) for(let i=0;i<n;i++)
              s.triangles+=args[k][args[k+1]+i]*(method.includes('Instanced')?args.at(-3)[args.at(-2)+i]:1)/3;
          }
          return invoke.apply(ext,args);
        };
      }
    }
    return ext;
  };
  const pad={axes:[0],buttons:Array.from({length:8},()=>({value:0})),connected:true};
  Object.defineProperty(navigator,'getGamepads',{value:()=>[pad]});
  window.qa={pad,loads:[],errors:[],rendered:0};
  document.addEventListener('webglcontextlost',()=>window.qa.errors.push('WebGL context lost'),true);
  document.addEventListener('indolibre:frame',event=>{
    const q=window.qa, d=event.detail;
    q.canvas=event.target;
    q.gl??=q.canvas.getContext('webgl2');
    let sample=counts.get(q.gl);
    if (!sample) {
      sample={draws:0,triangles:0,subdraws:0};
      counts.set(q.gl,sample);
    }
    q.live=d;
    q.rendered++;
    if(q.rendered===1) q.initialQuality={...d.quality};
    if (d.warmup) q.warmup=d.warmup;
    if (d.tileLoads) q.loads.push(...d.tileLoads);
    q.consume?.(d,sample);
    sample.draws=sample.triangles=sample.subdraws=0;
  },true);
}

async function drive({route,durationMs,validTiles}) {
  const q=window.qa, frames=[], tiles = new Set(validTiles), gl=q.gl;
  const dbg=gl.getExtension('WEBGL_debug_renderer_info');
  const device=gl.getParameter(dbg?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
  const advance = (d,t)=>{
    const input = window.control(route,d.pose,t*.001);
    q.pad.axes[0]=input.steer;
    q.pad.buttons[7].value=input.throttle;
    q.pad.buttons[6].value=input.brake;
  };
  const start={...q.live.pose},preRollFrames=q.rendered,startMounted=q.live.tiles.slice();
  const before=q.live.inspectMaterials?.();
  const errors = q.errors;
  const checkGL=()=>{
    const code=gl.getError();
    if (gl.isContextLost()||code!==gl.NO_ERROR) errors.push('WebGL error '+code);
  };
  checkGL();
  window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));
  let first, last, end;
  const reached = new Set();
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Lost displayed frame stream')),durationMs+12000);
    q.consume=(d,calls)=>{
      const now=performance.now(), {pose,stream,quality,origin}=d;
      if (!first) { first={...pose}; last=now; }
      const elapsed=frames.length?now-frames[0].at:0;
      const id='tile_'+Math.floor(pose.x/500)+'_'+Math.floor(pose.z/500);
      reached.add(id);
      const mounted=d.tiles;
      const missing=!tiles.has(id)||!mounted.includes(id+'/collider')||!mounted.includes(id+'/lod0')||
        mounted.some(k=>!tiles.has(k.split('/')[0]))||stream.retry>0||pose.waiting;
      frames.push({
        at:now,ms:elapsed,dt:now-last,tick:pose.tick,speed:pose.speedKmh,x:pose.x,y:pose.y,z:pose.z,
        heap:performance.memory?.usedJSHeapSize, tri:d.memory.triangles,calls:d.draws,
        draws:calls.draws,subdraws:calls.subdraws,triangles:calls.triangles,
        cpuMs:d.cpuMs,gpu:d.gpuFrames,originError:origin.errorM,missing,pending:stream.pending,active:stream.active,
        wanted:stream.wanted,loaded:mounted.length,quality:quality.quality,pixelRatio:quality.pixelRatio,
        tilesWide:quality.tileRadius,geometries:d.memory.geometries,textures:d.memory.textures,
      });
      last=now;
      advance(d,elapsed);
      if(elapsed>=durationMs) {
        clearTimeout(timer); q.consume=null; end={...pose}; resolve();
      }
    };
  });
  q.pad.axes[0]=q.pad.buttons[7].value=0; q.pad.buttons[6].value=1;
  checkGL();
  const after = q.live.inspectMaterials?.(), geometry=q.live.inspectCity?.();
  return {device,start,first,end,frames,before,after,geometry,preRollFrames,startMounted,
    initialQuality:q.initialQuality,warmup:q.warmup,tiles:[...reached],car:q.live.car,
    width:q.canvas.width,height:q.canvas.height,errors,loads:q.loads};
}

// Pure checks on retained, unrounded per-frame telemetry. The worker's own
// elapsed time and browser wall time are checked independently.
export function assess(run,raw) {
  const {frames:f,first:a,end:b,loads,before,after,route}=raw;
  const errors=run.errors;
  const check=(condition,reason)=>{if(!condition)errors.push(reason)};
  assert(f.length>1 && a.timing && b.timing,'Missing worker telemetry');
  const peak=key=>Math.max(...f.map(row=>row[key]));
  const sorted=f.slice(1).map(row=>row.dt).sort((x,y)=>x-y);
  const quantile=ratio=>sorted[Math.ceil(sorted.length*ratio)-1];
  const durationMs=f.at(-1).at-f[0].at;
  const elapsed=b.timing.elapsedMs-a.timing.elapsedMs;
  const delta=key=>b.timing[key]-a.timing[key];
  const materialSamples=[before,after];
  const blackMeshes=materialSamples.flatMap(v=>v?.black??[]);
  const missingTextures=materialSamples.flatMap(v=>v?.missing??[]);
  Object.assign(run,{
    frames:f.length,durationMs,fps:(f.length-1)*1000/durationMs,
    medianMs:quantile(.5),p95Ms:quantile(.95),p99Ms:quantile(.99),worstMs:sorted.at(-1),
    peakDraws:peak('draws'),peakThreeDraws:peak('calls'),peakSubdraws:peak('subdraws'),
    peakTriangles:peak('triangles'),peakHeapBytes:peak('heap'),
    peakGeometries:peak('geometries'),peakTextures:peak('textures'),
    physicsHz:(b.tick-a.tick)*1000/elapsed,wallHz:(b.tick-a.tick)*1000/durationMs,
    droppedMs:delta('droppedMs'),waitingMs:delta('waitingMs'),lostContactTicks:b.lostContactTicks-a.lostContactTicks,
    nonRoadTicks:b.nonRoadTicks-a.nonRoadTicks,meters:Math.hypot(b.x-a.x,b.z-a.z),peakKmh:peak('speed'),
    missingTiles:f.filter(row=>row.missing).length+loads.filter(o=>o.status==='error').length,
    blackMeshes:blackMeshes.length,missingTextures:missingTextures.length,
    qualityLevels:[...new Set(f.map(row=>row.quality))],minRenderScale:Math.min(...f.map(row=>row.pixelRatio)),
    device:raw.device,tiles:raw.tiles,width:raw.width,height:raw.height,preRollFrames:raw.preRollFrames,warmup:raw.warmup,
    initialQuality:raw.initialQuality?.quality,geometry:raw.geometry,
  });
  check(f.every(row=>[row.at,row.dt,row.heap,row.triangles,row.draws,row.calls,row.tri,row.tick,row.ms,row.x,row.y,row.z,
    row.speed,row.loaded,row.wanted,row.pending,row.active,row.cpuMs,row.originError,row.pixelRatio].every(Number.isFinite)
      && typeof row.missing==='boolean'),'Missing frame diagnostics');
  check(f.every((row,i)=>row.ms===row.at-f[0].at && row.dt===row.at-(i?f[i-1].at:row.at))
    && f[0].tick===a.tick && f.at(-1).tick===b.tick,'Frame and worker samples disagree');
  check(run.initialQuality==='medium' && raw.width>0 && raw.height>0 && run.minRenderScale>0,'Incorrect preset or render size');
  check(Array.isArray(raw.errors) && raw.errors.length===0,'WebGL diagnostics failed');
  check(f.every(row=>row.heap>0 && row.triangles>100 && row.draws>0 && row.originError<1e-5),'Invalid rendered frame');
  check(f.every((row,i)=>!i || (row.tick>=f[i-1].tick && row.dt>0)),'Non-monotonic playback');
  check(f.every(row=>row.draws===row.calls && Math.abs(row.triangles-row.tri)<1),'WebGL and Three counters disagree');
  check(raw.car===route.car && Math.hypot(raw.start.x-route.spawn.x,raw.start.z-route.spawn.z)<4,'Incorrect car or spawn');
  check(raw.preRollFrames>=120 && durationMs>=limits.durationMs,'Short warmup or measured window');
  check(run.meters>5 && run.peakKmh>10,'Car failed to drive');
  check(run.fps>=limits.minFps,'Frame rate below budget');
  check(run.p95Ms<=limits.maxP95Ms,'Frame pacing outside budget');
  check(run.peakDraws<limits.maxDrawsExclusive,'Draw budget exceeded');
  check(run.peakTriangles<=limits.maxTriangles,'Triangle budget exceeded');
  check(run.peakHeapBytes<=limits.maxHeapBytes,'JS heap outside budget');
  check(run.physicsHz>=limits.minPhysicsHz && run.physicsHz<=limits.maxPhysicsHz &&
    Math.abs(elapsed-durationMs)<50 && delta('ticks')===b.tick-a.tick,'Worker clocks out of sync');
  check(run.droppedMs===0 && run.waitingMs===0 && run.lostContactTicks===0 && run.nonRoadTicks===0,
    'Lost physics time or tyre contact');
  check(run.missingTiles===0 && loads.some(o=>o.status==='mounted'),'Missing, unobserved or failed tiles');
  check(raw.geometry?.roads>0,'No road geometry visible');
  if(['buxi','choudhury'].includes(route.id)) check(raw.geometry?.buildings>0,'No bazaar buildings visible');
  if(route.id.endsWith('_market')) check(raw.geometry?.buildings>0 && raw.geometry.marketFronts>0 &&
    raw.geometry.marketProps>0,'Missing bazaar fronts or street furnishings');
  if(['jobra','mahanadi'].includes(route.id)) check(raw.geometry?.bridgeParts>0,'No bridge geometry visible');
  if(route.id==='grove') check(raw.geometry?.trees>0,'No woodland visible');
  if(route.id.startsWith('cda')) {
    check(raw.geometry?.trees>0,'No trees on CDA route');
    if(route.id==='cda_tonpe') check(raw.geometry?.trees>=80 && raw.geometry?.cdaFences>0,
      'Plantation canopy or roadside fence missing');
    if(route.id.endsWith('_lane')) check(raw.geometry?.cdaHomes>0,'Missing residential frontage');
    if(route.id==='cda13_west') check(raw.geometry?.cdaBlocks>0,'Missing western blocks');
  }
  check(materialSamples.every(v=>v?.checked>0 && Array.isArray(v.black) && Array.isArray(v.missing)),
    'Material diagnostics unavailable');
  check(!blackMeshes.length&&!missingTextures.length,'Black meshes or missing textures');
  return run;
}

async function screenshot(page,file) {
  const bytes=await page.screenshot({path:file,type:'png'});
  // Ignore map and HUD borders. Also catch mapped-but-black or blank output
  // that a material inspection alone would miss, e.g. a failed post pass.
  const crop=sharp(bytes).extract({left:240,top:90,width:800,height:520}).greyscale();
  const pixels=await crop.raw().toBuffer();
  let black=0,white=0,sum=0,squares=0;
  for (const y of pixels) {
    if(y<5)black++;
    if(y>250)white++;
    sum+=y; squares+=y*y;
  }
  const n=pixels.length;
  return {screenshotSha256:sha(bytes),blackRatio:black/n,whiteRatio:white/n,
    contrast:Math.sqrt(squares/n-(sum/n)**2)};
}

async function main() {
  const {values:args}=parseArgs({options:{
    dist:{type:'string',default:'dist'},report:{type:'string',default:'manifest/browser.json'},
    routes:{type:'string'},seconds:{type:'string',default:'5'},chrome:{type:'string'},
  }});
  const root=resolve(args.dist),report=resolve(args.report),out=join(dirname(report),'browser');
  const durationMs=Number(args.seconds)*1000;
  assert(durationMs>=2000 && durationMs<=limits.durationMs,'Use a 2–5 second diagnostic drive');
  const full=!args.routes && durationMs===limits.durationMs;
  assert(full || report!==resolve('manifest/browser.json'),'Use a separate --report under qa/ for probes');
  if (process.platform==='win32') {
    for(const path of [root,report,process.env.TEMP,process.env.TMP]) assert(/^D:/i.test(path),'D drive required');
  }
  mkdirSync(out,{recursive:true});
  const read=path=>readFileSync(join(root,path));
  const m=read('world/cuttack/world_manifest.json'),manifest=JSON.parse(m);
  const g=read('world/cuttack/road_graph.json'),graph=JSON.parse(g);
  assert(manifest.coverage.passed && !manifest.estimatedElevation && !manifest.synthetic);
  assert.equal(sha(g),manifest.roadGraphSha256);
  const chosen=args.routes?.split(',');
  const routes=pins.map((pin,i)=>pathFor(graph,pin,i)).filter(r=>!chosen || chosen.includes(r.id));
  assert(routes.length && (!chosen||routes.length===chosen.length),'Unknown or duplicate route');
  const summary={version:1,passed:false,full,viewport,quality:'medium',traffic:true,hour:'noon',limits,
    graphSha256:sha(g),manifestSha256:sha(m),scriptSha256:sha(read('_next/static/sim.js')),
    workerSha256:sha(read('_next/static/drive.js')),tileWorkerSha256:sha(read('_next/static/tile-worker.js')),
    started:new Date().toISOString(),runs:[]};
  writeJSON(report,summary);
  const executablePath=args.chrome || process.env.CHROME_PATH || [chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium'].find(existsSync);
  const browser=await chromium.launch({executablePath,headless:true,args:['--enable-precise-memory-info']});
  summary.browser=browser.version();
  const state={route:routes[0],loads:new Set()},server=serverFor(root,manifest,state);
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    const base='http://127.0.0.1:'+server.address().port;
    const context=await browser.newContext({viewport,deviceScaleFactor:1,serviceWorkers:'block'});
    const page=await context.newPage();
    let errors=[];
    page.on('console',m=>{
      if(m.type()==='error'||(m.type()==='warning' && /WebGL: INVALID|Could not decode|GL_INVALID|shader error/i.test(m.text())))
        errors.push(m.text().slice(0,500));
    });
    page.on('pageerror',e=>errors.push(e.message));
    page.on('crash',()=>errors.push('Crashed browser page'));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())});
    page.on('requestfailed',r=>{
      // Obsolete tile fetches are intentionally aborted by the streamer.
      if (!r.failure()?.errorText.includes('ERR_ABORTED')) errors.push(r.url()+' '+r.failure()?.errorText);
    });
    await page.addInitScript(observe);
    await page.addInitScript('window.control='+control.toString());
    await page.goto(base+'/?diagnostics=1&landmark=verification');
    const button=name=>page.getByRole('button',{name,exact:true});
    const start=button('Start driving');
    await start.waitFor();
    await button('Free roam').click();
    await page.getByRole('combobox',{name:'Drive area'}).selectOption('cuttack');
    await button('Settings').click();
    await page.getByRole('group',{name:'Time of day'}).getByRole('button',{name:'Noon',exact:true}).click();
    await page.getByRole('combobox',{name:'Graphics quality'}).selectOption('medium');
    await page.getByRole('checkbox',{name:'Ambient traffic'}).check();
    await button('Close').click();
    let car='lc-gt3';
    for (const route of routes) {
      const {id,name}=route;
      console.log('Starting',id,route.car);
      state.route=route;
      state.loads.clear();
      const run={id,name,car:route.car,way:route.way,node:route.node,errors,passed:false};
      summary.runs.push(run);
      try {
        if (car!==route.car) { await button('Next car').click(); car=route.car; await start.waitFor(); }
        await page.evaluate(()=>{
          const q=window.qa;
          q.pad.axes[0]=q.pad.buttons[6].value=q.pad.buttons[7].value=0;
          q.loads=[];q.errors=[];q.live=null;q.rendered=0;q.warmup=null;q.initialQuality=null;
        });
        await start.click();
        await page.waitForFunction(()=>window.qa.live?.pose.tick>5,null,{timeout:45000});
        await page.keyboard.down('Space');
        const settled=()=>{const f=window.qa.live;return f && window.qa.rendered>=120 && f.pose.tick>1000 && !f.pose.waiting &&
          !f.stream.pending && !f.stream.active && f.tiles.length===f.stream.wanted;};
        await page.waitForFunction(settled,null,{timeout:45000});
        const raw=await page.evaluate(drive,{route,durationMs,validTiles:Object.keys(manifest.tiles)});
        raw.route=route;
        await page.keyboard.up('Space');
        await page.waitForFunction(settled,null,{timeout:30000});
        const final=await page.evaluate(()=>{
          const {live,loads,errors}=window.qa;
          return {mounted:live.tiles,settledPose:live.pose,loads,errors};
        });
        Object.assign(raw,final);
        errors.push(...raw.errors);
        assess(run,raw);
        raw.fetchedAssets=[...state.loads].sort();
        for(const key of new Set([...raw.startMounted,...raw.mounted,...raw.loads.filter(o=>o.status==='mounted').map(o=>o.key)])) {
          const [tile,kind]=key.split('/');
          const path=manifest.tiles[tile]?.[kind];
          if(!path || !state.loads.has('/world/cuttack/'+path)) {
            errors.push('Missing mounted GLB '+key);
            run.missingTiles++;
          }
        }
        for(const [pose,mounted] of [[raw.start,raw.startMounted],[raw.settledPose,raw.mounted]]) {
          for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) {
            const tile='tile_'+(Math.floor(pose.x/500)+i)+'_'+(Math.floor(pose.z/500)+j);
            if(!manifest.tiles[tile])continue;
            if(!mounted.includes(tile+'/collider') || !mounted.some(k=>k.startsWith(tile+'/lod'))) {
              errors.push('Incomplete settled streaming ring '+tile);
              run.missingTiles++;
            }
          }
        }
        const screen=join(out,id+'.png'),telemetry=join(out,id+'.json');
        const ref=path=>relative(dirname(report),path).split(sep).join('/');
        run.screenshot=ref(screen);
        Object.assign(run,await screenshot(page,screen));
        if (!(run.blackRatio<.08 && run.whiteRatio<.8 && run.contrast>12)) errors.push('Black or blank viewport');
        run.telemetry=ref(telemetry);
        run.telemetrySha256=writeJSON(telemetry,raw);
        await page.keyboard.press('Escape');
        await button('Garage').click();
        await start.waitFor();
        run.passed=!errors.length && durationMs===limits.durationMs;
        console.log(id,run.fps.toFixed(2)+' fps',run.p95Ms.toFixed(1)+' ms p95',
          run.peakDraws+' draws',run.peakTriangles+' triangles',Math.round(run.peakHeapBytes/1048576)+' MiB',errors);
      } catch(e) {
        errors.push(e.message);
        console.error(id,errors);
        await page.screenshot({path:join(out,id+'-failure.png'),timeout:5000}).catch(()=>{});
        writeJSON(report,summary);
        throw e;
      }
      writeJSON(report,summary);
      errors=[];
    }
    await context.close();
    summary.errors=errors;
    summary.passed=full && !errors.length && summary.runs.length===pins.length && summary.runs.every(r=>r.passed);
    summary.finished=new Date().toISOString();
    writeJSON(report,summary);
    console.log('BROWSER_BUDGET_PASS: '+String(summary.passed).toUpperCase());
    if(!summary.passed)process.exitCode=1;
  } finally {
    await browser.close();
    server.close();
  }
}

// Also imported synchronously by the TypeScript parity checker under tsx.
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error=>{
    console.error(error);
    console.log('BROWSER_BUDGET_PASS: FALSE');
    process.exitCode=1;
  });
}

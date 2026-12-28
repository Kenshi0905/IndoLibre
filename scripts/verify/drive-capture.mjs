// SPDX-License-Identifier: AGPL-3.0-or-later
// A real application, real tiles, real sound bank and unmodified worker. Only the
// start point and virtual gamepad are supplied by this local, offline driver.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, renameSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { routes, control } from './routes.mjs';

const { values: opts } = parseArgs({ options: {
  dist:{type:'string'}, dir:{type:'string',default:'drives'}, route:{type:'string'}, hour:{type:'string'},
  seconds:{type:'string',default:'21'}, record:{type:'boolean'}, car:{type:'string'}, repeat:{type:'string',default:'1'},
  quality:{type:'string',default:'high'}, resume:{type:'boolean'}, camera:{type:'string'}, 'no-ao':{type:'boolean'},
  fps:{type:'string',default:'60'}, 'cruise-kmh':{type:'string'}, 'candidate-sim':{type:'string'},
}});
const assets = process.env.INDOLIBRE_ASSETS_DIR;
if (!assets) throw Error('Set INDOLIBRE_ASSETS_DIR before recording');
const dist = resolve(opts.dist || join(assets,'build/dist')), out = resolve(assets,'qa',opts.dir);
const script = opts['candidate-sim'] ? resolve(opts['candidate-sim']) : join(dist,'_next/static/sim.js');
assert(out.startsWith(resolve(assets,'qa') + sep));
mkdirSync(out, {recursive:true});
const data = file => readFileSync(join(dist,'world/cuttack',file));
const manifest = JSON.parse(data('world_manifest.json'));
assert(manifest.coverage.passed && manifest.coverage.roadKm >= 500 && manifest.coverage.buildings >= 40000);
for (const flag of ['estimatedScenery','estimatedElevation','synthetic']) assert.equal(manifest[flag], false);
const graph = data('road_graph.json');
assert.equal(createHash('sha256').update(graph).digest('hex'), manifest.roadGraphSha256);
const runs = routes(JSON.parse(graph));
const origin = 'http://127.0.0.1:4173';
const mime = { '.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json',
  '.ogg':'audio/ogg','.wav':'audio/wav','.webp':'image/webp','.glb':'model/gltf-binary','.woff2':'font/woff2' };
const hours = ['noon','golden','night'], labels = ['Noon','Golden Hour','Night'];
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium'].find(existsSync);
const browser = await chromium.launch({ executablePath, headless:true, args:['--enable-precise-memory-info'] });
const seconds = Number(opts.seconds);
assert(seconds >= 2 && seconds <= 300);

// Duplicate the final game mix before the hardware output. Never request microphone access.
function observe() {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination,...rest) {
    if (destination === this.context.destination && this.context.createMediaStreamDestination) {
      window.mix = this.context.createMediaStreamDestination();
      connect.call(this,window.mix);
    }
    return connect.call(this,destination,...rest);
  };
  window.pad = { axes:[0],buttons:Array.from({length:8},()=>({value:0})),connected:true };
  Object.defineProperty(navigator,'getGamepads',{value:()=>[window.pad]});
  window.tilesLog = [];
  window.longs = [];
  new PerformanceObserver(list=>{
    for (const e of list.getEntries()) window.longs.push({startMs:e.startTime,durationMs:e.duration});
  }).observe({type:'longtask',buffered:true});
  document.addEventListener('indolibre:frame',e=>{
    window.live = e.detail;
    window.screenCanvas = e.target;
    if (e.detail.tileLoads) window.tilesLog.push(...e.detail.tileLoads);
    window.consume?.(e.detail);
  },true);
}

async function drive({route,car,seconds,record,view,hour,fps}) {
  const canvas = window.screenCanvas;
  const gl = canvas.getContext('webgl2'), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const device = gl.getParameter(dbg?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  const audio = window.mix;
  if (!audio || audio.context.state !== 'running') throw Error('Real game mix unavailable');
  const frames = [];
  const setup = {device,quality:window.live.quality,light:window.live.lighting,
    geometry:window.live.inspectCity?.(),mixRate:audio.context.sampleRate,car,hour,view,route};
  let track, mux, ended;
  const parts = [];
  if(record) {
    const stream=canvas.captureStream(fps);
    setup.targetFps=fps;
    track=stream.getVideoTracks()[0];
    stream.addTrack(audio.stream.getAudioTracks()[0]);
    const mimeType='video/webm;codecs=vp8,opus';
    mux=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:16000000,audioBitsPerSecond:192000});
    ended=new Promise((resolve,reject)=>{
      mux.ondataavailable=e=>{if(e.data.size) parts.push(e.data)};
      mux.onstop=resolve;
      mux.onerror=e=>reject(Error(e.error?.message ?? 'capture error'));
    });
    setup.mime=mimeType;
  }
  const recordingStart=performance.now();
  mux?.start(1000);
  // Chromium can stall the first encoded GOP during its hardware capability check.
  // Let the encoder settle on a stationary car and retain timestamps for the edit.
  if (record) await new Promise(done=>setTimeout(done,3600));
  const start = performance.now(), audioStart = audio.context.currentTime;
  setup.preRollMs=record ? start-recordingStart : 0;
  setup.telemetryOffsetMs=-setup.preRollMs;
  window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Lost frame stream')),seconds*1000+12000);
    let last=start;
    window.consume = detail=>{
      const now=performance.now(),ms=now-start;
      const {pose,tiles,quality,draws,stream,memory,origin,geo,camera,cpuMs,gpuSource,gpuFrames}=detail;
      const input=window.control(route,pose,ms/1000);
      window.pad.axes[0]=input.steer;
      window.pad.buttons[7].value=input.throttle;
      window.pad.buttons[6].value=input.brake;
      frames.push({ms,wallMs:now,audioMs:1000*(audio.context.currentTime-audioStart),intervalMs:now-last,pose,
        input,tiles,quality,draws,stream,memory,origin,geo,camera,cpuMs,gpuSource,gpuFrames,
        environment:detail.lighting?.environment,environmentTime:detail.lighting?.environmentTime,
        hudRpm:Number(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')),
        width:canvas.width,height:canvas.height,heap:performance.memory?.usedJSHeapSize});
      last=now;
      if(ms>=seconds*1000) {clearTimeout(timer);window.consume=null;resolve()}
    };
  });
  if(mux) {
    // Give the encoder a short active tail before flushing its last video packet.
    await new Promise(done=>setTimeout(done,1100));
    mux.stop(); await ended; track.stop();
    const blob=new Blob(parts);
    for(let i=0;i<blob.size;i+=512*1024) {
      const data=await blob.slice(i,i+512*1024).arrayBuffer();
      let str=''; const bytes=new Uint8Array(data);
      for(let j=0;j<bytes.length;j+=8192) str+=String.fromCharCode(...bytes.subarray(j,j+8192));
      await window.chunk(btoa(str));
    }
    setup.bytes=blob.size;
  }
  return {...setup,startMs:start,frames,loads:window.tilesLog,
    programLinks:window.__linkTimes,
    longTasks:window.longs.filter(t=>t.startMs>=start && t.startMs<=start+frames.at(-1).ms)};
}

async function run(route,car,hour,name,view){
  if (opts['cruise-kmh']) {
    const speedKmh=Number(opts['cruise-kmh']);
    const available=route.points.slice(1).reduce((m,[x,z],i)=>
      m+Math.hypot(x-route.points[i][0],z-route.points[i][1]),0);
    assert(speedKmh>0 && speedKmh<=route.speedKmh && (speedKmh+4)*seconds/3.6+30<available,
      'Cruise target must stay within the measured route');
    route={...route,speedKmh};
  }
  console.log('Starting',name,route.way,view);
  const context=await browser.newContext({viewport:{width:1920,height:1080},serviceWorkers:'block'});
  const file=join(out,name), partial=file+'.partial';
  const errors=[];
  try {
    await context.route('**/*',async request=>{
      const u=new URL(request.request().url());
      if(u.origin!==origin || request.request().method()!=='GET') return request.abort();
      const path=decodeURIComponent(u.pathname), local=resolve(dist,'.'+(path==='/'?'/index.html':path));
      if(!local.startsWith(dist+sep)||!existsSync(local))return request.fulfill({status:404});
      if(path==='/_next/static/sim.js')return request.fulfill({path:script,contentType:mime['.js']});
      // No geometry replacement. An additional launch is derived from the same graph the
      // browser is about to load. This works with archived and new portable releases.
      if(path==='/world/cuttack/world_manifest.json')
        return request.fulfill({json:{...manifest,landmarks:{...manifest.landmarks,qa:route.spawn}}});
      return request.fulfill({path:local,contentType:mime[extname(local)]??'application/octet-stream'});
    });
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,500))});
    const session=await context.newCDPSession(page);
    const events=[];
    session.on('Tracing.dataCollected',({value})=>{for(const e of value)
      if(/^(MinorGC|MajorGC)$/.test(e.name)&&e.dur>0)events.push({name:e.name,us:e.ts,durationMs:e.dur/1000})});
    if(opts.record){
      writeFileSync(partial,'');
      await page.exposeFunction('chunk',str=>appendFileSync(partial,Buffer.from(str,'base64')));
    }
    await page.addInitScript(observe);
    await page.addInitScript('window.control='+control.toString());
    await page.goto(origin+'/?diagnostics=1&landmark=qa'+(opts['no-ao']?'&light-ao=off':''));
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('Start driving').waitFor();
    await button('Free roam').click();
    await page.getByRole('combobox',{name:'Drive area'}).selectOption('cuttack');
    if(car==='liana') await button('Next car').click();
    await button('Settings').click();
    await page.getByRole('group',{name:'Time of day'}).getByRole('button',{name:hour,exact:true}).click();
    await page.getByRole('combobox',{name:'Graphics quality'}).selectOption(opts.quality);
    // Prevent a visual-only traffic vehicle following an uncoordinated route through our car.
    await page.getByRole('checkbox',{name:'Ambient traffic'}).uncheck();
    await button('Close').click();
    await button('Start driving').click();
    await page.waitForFunction(()=>window.live?.pose.tick>5);
    await page.keyboard.down('Space');
    await page.waitForFunction(()=>{const f=window.live;return f.pose.tick>950&&!f.pose.waiting&&f.stream.pending===0&&
      f.tiles.length===f.stream.wanted && !!window.mix && window.mix.context.state==='running'},null,{timeout:45000});
    for(let i=0;i<view;i++)await page.keyboard.press('c');
    const warm=await page.evaluate(()=>window.live.pose.tick);
    await page.waitForFunction(t=>window.live.pose.tick>t+400,warm);
    assert(await page.locator('.il-osm').isVisible());
    const credit=await page.locator('.il-osm').innerText();
    assert(credit.includes('OpenStreetMap')&&credit.includes('ODbL'));
    if(!opts.record)await session.send('Tracing.start',{categories:'devtools.timeline,v8',transferMode:'ReportEvents'});
    const result=await page.evaluate(drive,{route,car,hour,view,record:opts.record,seconds,fps:Number(opts.fps)});
    await page.keyboard.up('Space');
    if(!opts.record){
      const complete=new Promise(done=>session.once('Tracing.tracingComplete',done));
      await session.send('Tracing.end');await complete;
      result.gc=events;
    }
    const {frames}=result,first=frames[0].pose,end=frames.at(-1).pose;
    result.graphSha256=manifest.roadGraphSha256;
    result.browser=browser.version(); result.errors=errors; result.credit=credit;
    result.scriptSha256=createHash('sha256').update(readFileSync(script)).digest('hex');
    result.summary={fps:(frames.length-1)*1000/(frames.at(-1).ms-frames[0].ms),durationMs:frames.at(-1).ms,
      meters:Math.hypot(end.x-first.x,end.z-first.z),speed:Math.max(...frames.map(f=>f.pose.speedKmh)),
      lostContactTicks:end.lostContactTicks-first.lostContactTicks,nonRoadTicks:end.nonRoadTicks-first.nonRoadTicks};
    if(opts.record) {
      assert(result.bytes>10000,'Empty recording');
      const webm=file+'.webm';
      renameSync(partial,webm);
      const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-count_packets','-show_streams','-show_entries','packet=stream_index,pts_time,duration_time','-of','json',webm],{maxBuffer:4000000}));
      result.media=probe.streams.map(({codec_type,codec_name,width,height,start_time,nb_read_packets})=>
        ({codec_type,codec_name,width,height,start_time,nb_read_packets}));
      for(const [i,s] of result.media.entries()){
        const packets=probe.packets.filter(p=>p.stream_index===i && Number(p.pts_time)>=result.preRollMs/1000);
        s.endSec=Number(packets.at(-1).pts_time)+Number(packets.at(-1).duration_time??0);
        s.maxGap=Math.max(...packets.slice(1).map((p,j)=>p.pts_time-packets[j].pts_time));
      }
      console.log(result.media);
      const diagnostics=join(out,'attempts');
      mkdirSync(diagnostics,{recursive:true});
      writeFileSync(join(diagnostics,name+'.json'),JSON.stringify(result));
      const through=seconds+result.preRollMs/1000-.5;
      assert(result.media.some(s=>s.codec_type==='video'&&s.width===1920&&s.height===1080&&Number(s.nb_read_packets)>seconds*5&&s.endSec>through)
        &&result.media.some(s=>s.codec_type==='audio'&&s.endSec>through),JSON.stringify(result.media));
    }
    writeFileSync(file+'.json',JSON.stringify(result));
    console.log('Finished',name,result.summary,'errors',errors,'codec',result.mime);
    assert.equal(errors.length,0);
    assert(result.summary.meters>0.5 && frames.every(f=>!f.pose.waiting && f.origin.errorM<1e-5));
  } catch(e) {
    console.error(name,errors,e);
    process.exitCode=1;
  } finally {await context.close()}
}
try{
  let count=0;
  for(let n=0;n<Number(opts.repeat);n++)for(const [i,route] of runs.entries()){
    if(opts.route&&!opts.route.split(',').includes(route.id))continue;
    for(const [j,key] of hours.entries()){
      if(opts.hour&&!opts.hour.split(',').includes(key))continue;
      const car=opts.car??((i+j)%2?'liana':'lc-gt3');
      const name=[route.id,key,car,...(Number(opts.repeat)>1?[String(n+1)]:[])].join('-');
      count++;
      if(opts.resume && existsSync(join(out,name+'.json'))&&(!opts.record||existsSync(join(out,name+'.webm'))))continue;
      await run(route,car,labels[j],name,Number(opts.camera??(j===1 ? 1 : 0)));
    }
  }
  assert(count,'No matching routes or lighting');
}finally{await browser.close()}

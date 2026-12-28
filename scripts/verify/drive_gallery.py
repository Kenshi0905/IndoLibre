# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the local driving review from completed, paired MP4 and JSON files.

The original matrix comes from qa/drives. Renderer comparisons use the same
trimmed media and telemetry format in qa/lighting-after, qa/final-video and qa/river-video.

python scripts/verify/drive_gallery.py [--qa path/to/qa] [--report phase2-report.json]
"""
import argparse
import html
import json
import math
import os
from pathlib import Path
from urllib.parse import quote


ROUTES = ['barabati', 'ring', 'buxi', 'cda', 'mahanadi']
HOURS = ['Noon', 'Golden Hour', 'Night']
CARS = {'lc-gt3': 'LC-GT3', 'liana': 'Liana'}
RECHECKS = [('final-video', 'Shutter warmup', 'barabati-noon-lc-gt3'),
            ('final-video', 'Shutter warmup', 'barabati-night-lc-gt3'),
            ('lighting-after', 'Sky lighting', 'barabati-golden-liana'),
            ('lighting-after', 'Sky lighting', 'ring-noon-liana'),
            ('river-video', 'River warmup', 'ring-noon-liana')]


def number(value, places=2):
    return None if value is None else round(value, places)


def collect(path, folder='drives'):
    data = json.loads(path.with_suffix('.json').read_bytes())
    media, frames = data['media'], data['frames']
    if path.stat().st_size != media['bytes'] or data.get('errors') or len(frames) < 2:
        raise ValueError('Missing or stale recording')
    route, hour = data['route']['id'], data['hour']
    if route not in ROUTES or hour not in HOURS:
        raise ValueError('Unknown location or lighting')
    offset = data.get('telemetryOffsetMs', 0)
    elapsed = frames[-1]['ms'] - frames[0]['ms']
    intervals = sorted(b['ms']-a['ms'] for a, b in zip(frames, frames[1:]))
    if min(intervals) < 0 or elapsed <= 0:
        raise ValueError('Unordered frame times')
    first, last = frames[0]['pose'], frames[-1]['pose']
    a, b = first.get('timing'), last.get('timing')
    worker_hz = late = None
    if a and b and b['elapsedMs'] > a['elapsedMs']:
        worker_hz = (b['ticks']-a['ticks'])*1000/(b['elapsedMs']-a['elapsedMs'])
        late = b['missedDeadlines']-a['missedDeadlines']
    peak = max(frames, key=lambda f: f['pose']['speedKmh'])
    brake = max(frames, key=lambda f: f['input']['brake'])
    # Keep observed samples. In addition to one frame per 100 ms, retain short
    # gear/contact changes and both sides of any gap in the source timeline.
    selected = {0, len(frames)-1}
    prev = None
    for i, frame in enumerate(frames):
        p = frame['pose']
        key = (int(frame['ms']//100), p['gear'], p['groundedWheels'], p['waiting'])
        if key != prev or frame is peak or frame is brake:
            selected.add(i)
        if i and frame['ms']-frames[i-1]['ms'] > 100:
            selected.update([i-1, i])
        prev = key
    samples = []
    for i in sorted(selected):
        frame = frames[i]
        pose, pads, geo = frame['pose'], frame['input'], frame.get('geo', {})
        tiles = frame['tiles']
        samples.append([
            number(frame['ms']-offset), number(pose['speedKmh'], 1), pose['gear'], round(pose['rpm']),
            round(100*pads['throttle']), round(100*pads['brake']), pose['groundedWheels'],
            number(geo.get('lat'), 6), number(geo.get('lon'), 6),
            sum(k.endswith('/lod0') for k in tiles), sum(k.endswith('/lod1') for k in tiles),
            pose['tick'], pose['waiting'],
        ])
    return dict(id=path.stem, movie=folder+'/'+quote(path.name),
                telemetry=folder+'/'+quote(path.with_suffix('.json').name),
                route=route, location=data['route']['name'], hour=hour, car=CARS[data['car']],
                camera={0: 'Chase', 1: 'Cockpit', 2: 'Elevated'}.get(data['view'], 'Alternate'),
                duration=max(media['videoDuration']+media['videoStart'], media['audioDuration']),
                encodedFps=number(media['averageFps']), renderFps=number(1000*len(intervals)/elapsed),
                frameP95=number(intervals[math.ceil(.95*len(intervals))-1]),
                workerHz=number(worker_hz), late=late,
                contactLoss=last['lostContactTicks']-first['lostContactTicks'],
                offRoad=last['nonRoadTicks']-first['nonRoadTicks'],
                peakAt=number(peak['ms']-offset), peakKmh=number(peak['pose']['speedKmh'], 1),
                brakeAt=number(brake['ms']-offset) if brake['input']['brake'] > .01 else None,
                samples=samples)


def followups(qa, clips):
    """Keep before/after pairs out of the original location and time matrix."""
    originals = {clip['id']: clip for clip in clips}
    after, rows = [], []
    for folder, label, stem in RECHECKS:
        original = originals.get(stem)
        movie = qa / folder / (stem + '.mp4')
        if not original or not movie.is_file() or not movie.with_suffix('.json').is_file():
            continue
        clip = collect(movie, folder)
        clip['revision'] = label
        if any(clip[k] != original[k] for k in ('route', 'hour', 'car')):
            raise ValueError('Mismatched scene comparison for ' + stem)
        after.append(clip)
        title = html.escape(clip['location'])
        rows.append(f'''<article>
<h3>{title} · {label}</h3>
<p class="muted">{clip['hour']} · {clip['car']} · {clip['camera']} camera</p>
<div class="links"><a href="{clip['movie']}" data-after="{clip['movie']}">Play updated MP4</a>
<a href="{clip['telemetry']}">Telemetry JSON ↗</a>
<a href="{original['movie']}" data-before="{stem}">Play original</a></div></article>''')
    return after, ''.join(rows) or '<p class="muted">No updated recording pairs are available in this copy.</p>'


PAGE = r"""<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>IndoLibre · Cuttack drive review</title>
<style>
:root{--bg:#101418;--ink:#f1f5f4;--dim:#abb7bd;--muted:#84949c;--line:#303a41;--a:#99f1d0;--b:#fda988;--panel:#181e23}
*{box-sizing:border-box}body{margin:0;color:var(--ink);background:var(--bg);font:15px/1.44 "Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1540px;margin:auto;padding:0 clamp(16px,4vw,70px) 30px}
header,nav,.head,.row,.links,.cluster,.under,footer,.live,.controls{display:flex;align-items:center;gap:18px}
header,.head,.under,footer,.row,.live,.controls{justify-content:space-between}
header{padding-block:20px;border-bottom:1px solid var(--line)}nav,.links{flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:11px;font-weight:750;letter-spacing:.12em}
.brand svg{width:32px;fill:var(--a)}a{color:var(--ink);text-decoration:none}
a:hover,button:hover:not(:disabled){color:var(--a)}a:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--a);outline-offset:4px}
button,select{font:inherit;color:inherit;cursor:pointer}button{background:none;border:0;padding:0}button:disabled{color:var(--muted);cursor:default}
nav a,.under a,footer a{font-size:14px}nav a:first-child,.under a{color:var(--a)}
.head{margin:22px 0 19px;gap:24px}h1,h2,p,figure,dl,dd{margin:0}h1{font-size:clamp(28px,3vw,42px);font-weight:620;letter-spacing:-.044em;line-height:1.15}
h2{font-weight:600;font-size:24px;letter-spacing:-.025em}.muted,.under,footer{color:var(--dim);font-size:14px}
.tag,dt,label span{font-size:11px;line-height:1.5;text-transform:uppercase;letter-spacing:.13em;font-weight:650;color:var(--dim)}
.tag{color:var(--a);margin-bottom:6px}.cluster{gap:12px;flex-wrap:wrap}
select{border:1px solid #414f57;border-radius:6px;padding:9px 30px 9px 12px;background:var(--panel);width:100%;min-height:42px}
label span{display:block;margin-bottom:5px}.controls{align-items:flex-end}.steps{display:flex;align-items:center;gap:6px}
.steps button{display:grid;place-items:center;border:1px solid #414f57;border-radius:6px;height:42px;width:42px}
.steps svg{width:19px;stroke:currentColor;fill:none;stroke-width:1.7}
.stage{display:grid;grid-template-columns:minmax(0,1fr) minmax(298px,25%);align-items:start;gap:clamp(20px,2vw,36px)}
.stage>*{min-width:0}.version{display:flex;gap:8px 16px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.version .tag{margin:0;color:var(--b)}.version .tag.updated,.version button{color:var(--a)}
.version button{font-size:14px;text-decoration:underline;text-underline-offset:4px}
#lighting{scroll-margin-top:16px;margin:0 0 32px}
#lighting>p{margin-top:6px}.checks{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr));gap:20px;margin-top:16px}
.checks article{border-left:3px solid #4b8875;padding:3px 0 5px 16px}
.checks h3{font-weight:570;font-size:18px;margin:0 0 3px}
.checks .links{margin-top:12px;gap:10px 20px;font-size:14px}.checks a:first-child{color:var(--a);font-weight:600}
.checks a[aria-current=true]{text-decoration:underline;text-underline-offset:4px}
.checks a:last-child{color:var(--dim)}#lighting a:hover,nav a:hover,.under a:hover{color:white;text-decoration:underline}
video{display:block;background:#070a0d;aspect-ratio:16/9;width:100%;border-radius:9px}
.under{margin-top:13px;flex-wrap:wrap;gap:9px}.under strong{color:var(--ink);font-weight:550}
aside{display:flex;flex-direction:column;gap:18px}.live{margin:0;border-bottom:1px solid var(--line);padding-bottom:11px}
.live .tag{margin:0}time,.mono{font:14px/1.4 Consolas,monospace;color:var(--dim)}
.speed{display:flex;align-items:baseline;gap:11px;line-height:.95}
.speed strong{font:600 clamp(43px,4.6vw,72px)/.98 "Segoe UI",system-ui,sans-serif;letter-spacing:-.055em;font-variant-numeric:tabular-nums}
.drive{display:flex;justify-content:space-between;align-items:flex-end}.drive dd{font-size:25px;font-weight:530}
.gear{text-align:right}.gear dd{font-size:35px;line-height:1.15}.rpm{display:flex;align-items:baseline;gap:8px}
.rpm strong{font-size:23px;font-weight:550}.plot{position:relative;padding-top:6px}
.plot svg{display:block;width:100%;height:82px;overflow:visible}.plot input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:ew-resize}
.plot:focus-within{outline:2px solid var(--a);outline-offset:5px}.jump{font-size:13px;gap:7px}.jump button{color:var(--a);padding-block:6px}
.jump button:last-child{color:var(--b)}.pedal{display:grid;grid-template-columns:65px 1fr 46px;align-items:center;gap:10px;font-size:13px;color:var(--dim)}
.pedal+.pedal{margin-top:11px}.pedal span:last-child{text-align:right}
.track{height:5px;background:#2c363c}.track i{height:100%;display:block;background:var(--a)}#brake{background:var(--b)}
.detail{border-top:1px solid var(--line);padding-top:13px;display:grid;gap:7px;font-size:14px}
.detail dt{letter-spacing:0;text-transform:none;font-size:14px;font-weight:400}
.detail dd{text-align:right}.detail .mono{color:var(--ink)}#notice{color:var(--b)}
.metrics{margin:24px 0 34px;border-block:1px solid var(--line);display:grid;grid-template-columns:repeat(6,1fr);padding-block:20px;row-gap:16px}
.metrics div{padding:0 1.4vw;border-left:1px solid var(--line)}
.metrics div:first-child{padding:0;border:0}.metrics dd{margin-top:6px;font-size:clamp(18px,1.6vw,25px);font-weight:540;line-height:1.2;letter-spacing:-.015em}
.catalogue{margin:18px 0 25px;border-collapse:collapse;width:100%;text-align:left;table-layout:fixed}
th,td{border-bottom:1px solid var(--line);padding:13px 8px}th{font-weight:540}th:first-child{width:29%;padding-left:0}
td{padding:6px}td a{display:flex;align-items:center;justify-content:space-between;gap:7px;border:1px solid transparent;padding:10px;border-radius:6px;background:var(--panel)}
td a[aria-current=true]{background:#173a32;border-color:#4b8875;color:var(--a)}
td a span{font-size:13px;color:var(--dim)}td a[aria-current=true] span{color:var(--a)}
details{font-size:14px;color:var(--dim);max-width:82ch}summary{color:var(--ink);cursor:pointer}details p{margin-top:9px}
footer{align-items:flex-start;flex-wrap:wrap;gap:12px;margin-top:28px;padding-top:20px;border-top:1px solid var(--line);font-size:13px}
footer .links{gap:12px}footer p{line-height:1.7}
@media(max-width:1100px){.head{align-items:flex-start;flex-direction:column;gap:16px}.controls{width:100%}.cluster{flex:1}.cluster label{flex:1;min-width:0}.cluster label:first-child{flex:1.7}
.stage{grid-template-columns:1fr}aside{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:15px 32px}.live{grid-column:1/-1}
.detail{padding:0;border:0}.drive{margin-bottom:12px}.plot svg{height:64px}.metrics{grid-template-columns:repeat(3,1fr)}.metrics div:nth-child(4){border:0;padding:0}}
@media(max-width:700px){header{flex-wrap:wrap;gap:13px;padding:16px 0}nav{gap:15px}.head{margin:17px 0}.steps{display:none}
.cluster{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cluster label:first-child{grid-column:1/-1}
select{padding:8px;font-size:16px}aside{gap:16px}.speed{gap:5px}.speed strong{font-size:37px}.gear dd{font-size:26px}
.rpm strong{font-size:20px}.speed .muted{font-size:12px}.plot svg{height:56px}.jump{flex-direction:column;align-items:start;gap:0}.jump button{padding:3px 0}
.pedals,.detail{grid-column:1/-1}.detail{border-top:1px solid var(--line);padding-top:10px}.metrics{margin-top:19px}
.metrics dt,thead .tag{font-size:10px;letter-spacing:.05em}.metrics dd{font-size:16px}.metrics div{padding:0 8px}
.catalogue{font-size:13px}th,td{padding:4px 2px}td a{padding:10px 3px;font-size:12px;display:block;text-align:center}
td a span{display:none}th:first-child{width:30%}thead th{text-align:center}thead th:first-child{text-align:left}.under{font-size:13px}
.row h2{font-size:21px}.row{gap:10px}#count{font-size:12px;text-align:right}.under .links{gap:14px}
.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.metrics dd{overflow-wrap:anywhere}.metrics div:nth-child(4){padding:0}
.stage,aside{min-width:0}.stage{grid-template-columns:minmax(0,1fr)}aside{grid-template-columns:repeat(2,minmax(0,1fr))}
.version{gap:5px 14px}.checks article{padding-left:12px}}
@media(max-width:390px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
.metrics div:nth-child(even){border-left:1px solid var(--line);padding:0 8px}
.metrics div:nth-child(odd){border:0;padding:0}.speed strong{font-size:30px}.drive{gap:8px}.live{gap:6px}.live .tag{letter-spacing:.04em}
.gear dd{font-size:23px}.gear dt{font-size:10px}.plot{margin-left:8px}.jump{align-items:end}.cluster{min-width:0}
.speed{flex-direction:column;gap:2px}.gear{align-self:flex-start}}
</style></head><body><main>
<header><div class="brand"><svg viewBox="0 0 40 24" aria-hidden="true"><path d="M0 23 13 1h6L6 23zm11 0L24 1h6L17 23zm11 0L35 1h5L27 23z"/></svg>INDOLIBRE</div>
<nav aria-label="Evidence">__NAV__<a href="#lighting">Compare drives ↓</a></nav></header>
<section id="viewer" aria-label="Recording player">
<div class="head"><div><p class="tag">Cuttack &nbsp; / &nbsp; Odisha</p><h1>Drive review</h1></div>
<div class="controls"><div class="cluster">
<label><span>Location</span><select id="route"></select></label>
<label><span>Time of day</span><select id="hour"></select></label>
<label><span>Filter by car</span><select id="car"><option value="">Both cars</option></select></label>
</div><div class="steps">
<button id="prev" aria-label="Previous recording"><svg viewBox="0 0 20 20"><path d="m12 4-6 6 6 6"/></svg></button>
<button id="next" aria-label="Next recording"><svg viewBox="0 0 20 20"><path d="m8 4 6 6-6 6"/></svg></button>
</div></div></div>
<div class="version"><span class="tag" id="version" aria-live="polite"></span><button id="compare" hidden></button></div>
<div class="stage"><figure>
<video controls playsinline preload="metadata" id="movie" aria-label="Recorded Cuttack gameplay"></video>
<figcaption class="under"><span id="description" aria-live="polite"></span>
<div class="links"><a id="file" href="#">Open MP4 ↗</a><a id="data" href="#">Telemetry JSON ↗</a></div></figcaption>
<p id="notice" hidden role="status"></p></figure>
<aside aria-label="Telemetry at the selected time">
<div class="live"><h2 class="tag">Recorded telemetry</h2><time id="clock"></time></div>
<div><div class="drive"><div class="speed"><strong id="speed"></strong><span class="muted">km/h</span></div>
<dl class="gear"><dt>Gear</dt><dd id="gear"></dd></dl></div>
<div class="rpm"><strong id="rpm"></strong><span class="muted">RPM</span></div></div>
<div><div class="plot">
<svg viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true">
<defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#99f1d0" stop-opacity=".22"/><stop offset="1" stop-color="#99f1d0" stop-opacity="0"/></linearGradient></defs>
<path d="M0 8h300M0 42h300M0 76h300" stroke="#344046" stroke-width="1" fill="none"/>
<path id="area" fill="url(#fill)"/><path id="line" fill="none" stroke="#99f1d0" stroke-width="2" vector-effect="non-scaling-stroke"/>
<line id="indicator" x1="0" x2="0" y1="0" y2="80" stroke="#fff" stroke-width="1.5"/>
</svg>
<input id="seek" type="range" min="0" step=".01" value="0" aria-label="Seek along the recorded speed trace"></div>
<div class="row jump"><button id="peak"></button><button id="stop">Peak braking ↗</button></div></div>
<div class="pedals"><div class="pedal">Throttle<div class="track"><i id="throttle"></i></div><span id="tVal"></span></div>
<div class="pedal">Brake<div class="track"><i id="brake"></i></div><span id="bVal"></span></div></div>
<dl class="detail">
<div class="row"><dt>Wheel contact</dt><dd id="wheels"></dd></div>
<div class="row"><dt>Tiles · LOD 0 / 1</dt><dd id="tiles"></dd></div>
<div class="row"><dt>Physics tick</dt><dd id="tick"></dd></div>
<div class="row"><dt>Lat / lon</dt><dd class="mono" id="position"></dd></div>
</dl></aside></div>
<dl class="metrics" aria-label="Measurements over the selected recording">
<div><dt>Video rate</dt><dd id="encoded"></dd></div><div><dt>Render rate</dt><dd id="render"></dd></div>
<div><dt>P95 frame</dt><dd id="p95"></dd></div><div><dt>Worker rate</dt><dd id="worker"></dd></div>
<div><dt>Ticks &gt; 2 ms</dt><dd id="late"></dd></div><div><dt>Contact loss</dt><dd id="loss"></dd></div>
</dl></section>
<section id="lighting" aria-labelledby="follow-title">
<h2 id="follow-title">Compare drives</h2>
<p class="muted">The __COUNT__ original drives predate the fixes. Each update builds on the last, from sky lighting to shutter warmup to river warmup.__COMPARE_HINT__</p>
<div class="checks">__CHECKS__</div></section>
<div class="row"><h2>Original recordings</h2><span id="count" class="muted"></span></div>
<table class="catalogue" aria-label="Select footage by route and time"><thead><tr>
<th class="tag" scope="col">Location</th><th class="tag" scope="col">Noon</th>
<th class="tag" scope="col">Golden hour</th><th class="tag" scope="col">Night</th></tr></thead>
<tbody id="grid">__MATRIX__</tbody></table>
<details><summary>How to read the measurements</summary>
<p>Select a recording, then scrub the video or speed trace. The panel follows the nearest stored observation. It keeps one driving sample per 100 ms plus gear changes, peak speed, maximum braking and contact changes. Times follow the video clock.</p>
<p>Video rate counts encoded frames per second. Render rate and the 95th percentile of render intervals use the original browser timestamps while recording. Capture overhead can affect both. The performance report separates runs made with recording off.</p>
<p>Worker rate uses completed simulation ticks over worker elapsed time. Ticks over 2 ms exceeded their compute budget. Contact loss counts ticks with fewer than four loaded wheels. LOD 0 and LOD 1 count mounted detailed and distant visuals. Coordinates use WGS84.</p>
<p>Each scene uses the car in its recording. The car filter limits the player choices. Selecting any entry in the full table clears that filter. The previous and next buttons step through the original recordings. Comparisons are separate recordings and can differ in speed and frame timing.</p></details>
<footer><p>© OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright<br>
Microsoft Global ML Building Footprints · CDLA Permissive 2.0<br>
DEM · Mapzen Terrain Tiles · USGS · NOAA</p><div class="links">__FOOTER__</div></footer>
</main>
<script type="application/json" id="clips">__CLIPS__</script>
<script type="application/json" id="followups">__FOLLOWUPS__</script>
<script>
'use strict';
const el=id=>document.getElementById(id), clips=JSON.parse(el('clips').textContent);
const originals=new Map(clips.map(c=>[c.id,c]));
const revisions=JSON.parse(el('followups').textContent);
const versions=new Map(revisions.map(c=>[c.movie,c]));
const updated=new Map(revisions.map(c=>[c.id,c]));
const movie=el('movie'), route=el('route'), hour=el('hour'), car=el('car'), seek=el('seek');
const print=(id,value)=>{el(id).textContent=value};
const entries=[...document.querySelectorAll('[data-clip],[data-after],[data-before]')];
const linked=a=>a.dataset.after?versions.get(a.dataset.after):originals.get(a.dataset.clip||a.dataset.before);
const unique=list=>[...new Set(list)];
const available=()=>clips.filter(c=>!car.value||c.car===car.value);
const rate=(v,suffix='')=>v==null?'—':v.toFixed(2)+suffix;
let active, previous=-1, startAt=.06;
for(const c of unique(clips.map(c=>c.car)).sort())car.add(new Option(c,c));
print('count',unique(clips.map(c=>c.route)).length+' locations · '+clips.length+' clips');
function paint(seconds){
  if(!active)return;
  const ms=seconds*1000, rows=active.samples;
  let lo=0,hi=rows.length-1;
  while(lo<hi){const m=(lo+hi)>>1;if(rows[m][0]<ms)lo=m+1;else hi=m}
  if(lo&&ms-rows[lo-1][0]<rows[lo][0]-ms)lo--;
  const cursor=Math.min(300,300*seconds/active.duration);
  el('indicator').setAttribute('x1',cursor);el('indicator').setAttribute('x2',cursor);
  seek.value=seconds;
  print('clock',seconds.toFixed(2)+' / '+active.duration.toFixed(2)+' s');
  if(lo===previous)return;
  previous=lo;
  const [at,speed,gear,rpm,gas,brake,wheels,lat,lon,near,far,tick,waiting]=rows[lo];
  print('speed',speed.toFixed(1));print('gear',gear>0?gear:gear<0?'R':'N');
  print('rpm',rpm.toLocaleString('en-US'));print('tVal',gas+'%');print('bVal',brake+'%');
  el('throttle').style.width=gas+'%';el('brake').style.width=brake+'%';
  print('tiles',near+' / '+far);print('wheels',wheels+' / 4');print('tick',tick+(waiting?' · waiting':''));
  print('position',lat==null||lon==null?'—':lat.toFixed(5)+' / '+lon.toFixed(5));
}
function select(c,at=.06){
  if(!c)return;
  if(car.value&&car.value!==c.car)car.value='';
  const list=available(), places=new Map(list.map(x=>[x.route,x.location]));
  route.replaceChildren(...[...places].map(([key,text])=>new Option(text,key)));
  hour.replaceChildren(...list.filter(x=>x.route===c.route).map(x=>new Option(x.hour,x.hour)));
  route.value=c.route;hour.value=c.hour;
  el('next').disabled=el('prev').disabled=list.length<2;
  if(active===c)return;
  movie.pause();active=c;previous=-1;el('notice').hidden=true;
  startAt=Math.max(0,Math.min(at,c.duration-.06));
  const after=versions.has(c.movie);
  if(after)updated.set(c.id,c);
  print('version',after?'Updated · '+c.revision:'Original recording · Before fixes');
  el('version').classList.toggle('updated',after);
  el('compare').hidden=!updated.has(c.id);
  print('compare',after?'Compare original':'Compare updated drive');
  el('file').href=c.movie;el('data').href=c.telemetry;
  const name=[c.location,c.hour,c.car,c.camera+' camera'].join('  ·  ');
  print('description',name);movie.setAttribute('aria-label',name);
  for(const a of entries)a.setAttribute('aria-current',linked(a)===c?'true':'false');
  print('encoded',rate(c.encodedFps,' fps'));print('render',rate(c.renderFps,' fps'));
  print('p95',rate(c.frameP95,' ms'));print('worker',rate(c.workerHz,' Hz'));
  print('late',c.late??'—');print('loss',c.contactLoss+(c.contactLoss===1?' tick':' ticks'));
  print('peak','Peak '+c.peakKmh.toFixed(1)+' km/h ↗');el('stop').hidden=c.brakeAt==null;
  seek.max=c.duration;
  const d=c.samples.map(([ms,s],i)=>(i?'L':'M')+(ms*.3/c.duration).toFixed(2)+' '+(76-s*68/Math.max(1,c.peakKmh)).toFixed(2)).join('');
  el('line').setAttribute('d',d);el('area').setAttribute('d',d+'L300 76H0Z');
  movie.src=c.movie;movie.load();paint(startAt);
}
function choose(){
  const list=available(), local=list.filter(c=>c.route===route.value);
  const next=local.find(c=>c.hour===hour.value)||local[0]||list.find(c=>c.hour===hour.value)||list[0];
  select(next?.id===active?.id?active:next);
}
route.onchange=hour.onchange=car.onchange=choose;
function step(delta){const list=available();select(list[(list.indexOf(originals.get(active.id))+delta+list.length)%list.length])}
el('next').onclick=()=>step(1);el('prev').onclick=()=>step(-1);
el('compare').onclick=()=>{
  const after=updated.get(active.id);
  if(after)select(active===after?originals.get(active.id):after,movie.currentTime);
};
for(const link of entries)link.onclick=e=>{
  if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
  e.preventDefault();car.value='';select(linked(link));
  movie.focus({preventScroll:true});
  el('viewer').scrollIntoView({block:'start'});
};
function jump(seconds){movie.currentTime=seconds;paint(seconds)}
seek.oninput=()=>jump(Number(seek.value));el('peak').onclick=()=>jump(active.peakAt/1000);
el('stop').onclick=()=>jump(active.brakeAt/1000);
movie.addEventListener('error',()=>{
  print('notice','This MP4 could not be opened. Keep the '+active.movie.split('/')[0]+' folder next to review.html.');
  el('notice').hidden=false;
});
movie.addEventListener('loadedmetadata',()=>{if(movie.paused&&movie.currentTime===0)jump(startAt)});
for(const event of ['seeked','pause','ended','timeupdate'])movie.addEventListener(event,()=>paint(movie.currentTime));
if(movie.requestVideoFrameCallback){
  let callback;
  function sync(_,frame){
    if(movie.paused)return;
    paint(frame.mediaTime);callback=movie.requestVideoFrameCallback(sync);
  }
  movie.addEventListener('playing',()=>{
    if(callback!=null)movie.cancelVideoFrameCallback(callback);
    callback=movie.requestVideoFrameCallback(sync);
  });
}
select(updated.get(clips[0].id)||clips[0]);
</script></body></html>"""


def gallery(qa, report):
    clips = []
    for movie in sorted((qa / 'drives').glob('*.mp4')):
        if not movie.with_suffix('.json').exists():
            continue
        clips.append(collect(movie))
    if not clips:
        raise ValueError('No completed recording pairs under drives/')
    clips.sort(key=lambda c: (ROUTES.index(c['route']), HOURS.index(c['hour'])))
    slots = {(c['route'], c['hour']): c for c in clips}
    if len(slots) != len(clips):
        raise ValueError('More than one recording for the same location and time')
    rows = []
    for route in ROUTES:
        scene = next((c for c in clips if c['route'] == route), None)
        if not scene:
            continue
        cells = [f'<th scope="row">{html.escape(scene["location"])}</th>']
        for hour in HOURS:
            c = slots.get((route, hour))
            if not c:
                cells.append('<td class="muted" aria-label="Not recorded">—</td>')
            else:
                cells.append(f'<td><a href="{c["movie"]}" data-clip="{html.escape(c["id"])}">'
                             f'{c["car"]}<span>{c["camera"]} ↗</span></a></td>')
        rows.append('<tr>' + ''.join(cells) + '</tr>')

    def links(items):
        return ''.join(f'<a href="{quote(name)}">{label} ↗</a>' for name, label in items
                       if name and (qa / name).is_file())

    nav = links([('cuttack-phase2-showcase.mp4', 'Showcase'), ('coverage.png', 'Coverage map'),
                 (report, 'QA report')])
    footer = links([('drives/NOTICE.txt', 'Source notices'), ('drives/temporal.json', 'Frame analysis'),
                    ('drives/audio.json', 'Audio analysis'),
                    ('drive-metrics.json' if report != 'drive-metrics.json' else None, 'Performance report')])
    after, checks = followups(qa, clips)

    def payload(items):
        return json.dumps(items, ensure_ascii=False, separators=(',', ':'), allow_nan=False).replace('<', r'\u003c')

    hint = ' Switch between versions in the player to compare the same elapsed time.' if after else ''
    document = (PAGE.replace('__NAV__', nav).replace('__FOOTER__', footer)
                .replace('__MATRIX__', ''.join(rows)).replace('__COUNT__', str(len(clips)))
                .replace('__COMPARE_HINT__', hint)
                .replace('__CHECKS__', checks).replace('__FOLLOWUPS__', payload(after))
                .replace('__CLIPS__', payload(clips)))
    target = qa / 'review.html'
    target.write_text(document, encoding='utf8')
    print(target, len(clips), 'originals,', len(after), 'renderer follow-ups,',
          sum(len(c['samples']) for c in clips+after), 'telemetry samples')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa', type=Path)
    parser.add_argument('--report', default='phase2-report.json', help='Report path relative to QA directory')
    args = parser.parse_args()
    gallery(args.qa or Path(os.environ['INDOLIBRE_ASSETS_DIR']) / 'qa', args.report)

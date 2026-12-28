"""Collect Chromium screenshots and their measurements into a local viewer."""
import argparse
import hashlib
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]/'data/phase2'
GROUPS = [('stadium','Barabati Stadium'),('ring','Mahanadi Ring Road'),
          ('badambadi','Badambadi'),('park_approach','Jaya Prakash Park')]
TIMES = [('morning','Morning'),('noon','Noon'),('golden','Golden hour'),('night','Night')]


def collect():
    data = {}
    for key, label in GROUPS:
        report = json.loads((ROOT/f'{key}.json').read_bytes())
        if not report.get('previewPassed') or report['errors']:
            raise ValueError(f'Incomplete results in {key}.json')
        district = report['world'].replace('barabati_real','barabati')
        audit = json.loads((ROOT/f'{district}.audit.json').read_bytes())
        manifest = ROOT/'diagnostic/world'/report['world']/'world_manifest.json'
        if (hashlib.sha256(manifest.read_bytes()).hexdigest() != audit['manifestSha256']
                or report['sources'] != audit['sources'] or report['navigation'] != audit['navigation']):
            raise ValueError(f'Stale district data at {label}')
        if audit['scenery']['clearance']['intersections']:
            raise ValueError('Prop clearance failed')
        records = []
        for t,name in TIMES:
            shot = report['streetscape']['shots'][t]
            file = ROOT/'shots'/shot['file']
            raw = file.read_bytes()
            if struct.unpack('>II',raw[16:24]) != (1920,1080) or not raw.startswith(b'\x89PNG\r\n\x1a\n'):
                raise ValueError(f'Unexpected image dimensions {file}')
            if (shot['groundedWheels'] != 4 or shot['lostContactTicks'] or shot['nonRoadTicks'] or
                    not shot['pacing']['pacingPass'] or shot['lighting']['timeOfDay'] != t):
                raise ValueError(f'Failed contact, frame timing, or lighting in {file}')
            records.append(dict(name=name,path='shots/'+file.name,sha256=hashlib.sha256(raw).hexdigest(),
                                fps=shot['pacing']['fps'],p95=shot['pacing']['p95Ms'],
                                buildings=shot['geometry']['nearbyBuildings']))
        data[key] = dict(name=label,region=district,manifest=audit['manifestSha256'],shots=records)
    return data


def release_frames():
    proof = ROOT.parent/'verification'
    status = json.loads((proof/'status.json').read_bytes())
    report = json.loads((proof/'dist.json').read_bytes())
    audit = json.loads((ROOT.parent/'cuttack.tiles.json').read_bytes())
    manifest = ROOT.parents[1]/'dist/world/cuttack/world_manifest.json'
    if (not status['passed'] or not report.get('passed') or report['world'] != 'cuttack'
            or report['errors'] or report['sources'] != audit['sources'] or not audit['coverage']['passed']
            or report['navigation'] != audit['navigation'] or audit['scenery']['clearance']['intersections']
            or status['cuttack'] != audit['manifestSha256']
            or hashlib.sha256(manifest.read_bytes()).hexdigest() != status['cuttack']):
        raise ValueError('Incomplete or stale Cuttack verification')
    places = {'barabati_stadium':'Silver City Arena', 'mahanadi_ring_road':'Mahanadi Ring Road',
              'badambadi':'Badambadi', 'green_corridor':'Sector 6 · Park approach'}
    surveys = {**report['landmarks'], report['streetscape']['landmark']:report['streetscape']}
    data = {}
    for key, label in places.items():
        records = []
        for time, shot in surveys[key]['shots'].items():
            path = proof/'dist'/Path(shot['file']).name
            raw = path.read_bytes()
            if (hashlib.sha256(raw).hexdigest() != shot['pngSha256']
                    or raw[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', raw[16:24]) != (1920,1080)
                    or shot['groundedWheels'] != 4 or shot['lostContactTicks'] or shot['nonRoadTicks']
                    or shot['lighting']['timeOfDay'] != time):
                raise ValueError(f'Invalid image or measurements for {path}')
            records.append(dict(name=dict(TIMES)[time], path='dist/'+path.name,
                                fps=shot['pacing']['fps'], p95=shot['pacing']['p95Ms'],
                                buildings=shot['geometry']['nearbyBuildings']))
        if not records:
            raise ValueError(f'Missing street views for {key}')
        data[key] = dict(name=label, shots=records, audit='../cuttack.tiles.json', evidence='dist.json')
    return data, audit['coverage']


HTML = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>IndoLibre · Cuttack street views</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:3vw;max-width:1510px;background:#0c1519;color:#f6f5f0;font:16px/1.5 system-ui,sans-serif}
h1{font-size:clamp(28px,4vw,56px);letter-spacing:-.05em;margin:5px 0}small{color:#88dfc2;letter-spacing:.13em;font-weight:700}
p{color:#becbcf;margin:4px 0 20px;max-width:90ch}
nav,footer{display:flex;gap:.5em;flex-wrap:wrap;align-items:center;margin:12px 0}
button{font:inherit;font-size:14px;border:1px solid #42565d;border-radius:6px;padding:.45em 1em;background:#17272c;color:inherit;cursor:pointer}
button[aria-pressed=true]{background:#a4eed3;border-color:#a4eed3;color:#152f29}
a{color:#a4eed3;text-underline-offset:4px}img{width:100%;display:block;aspect-ratio:16/9;border-radius:8px}footer{font-size:14px;justify-content:space-between}
</style>
<small>INDOLIBRE &nbsp; / &nbsp; REPORT_KIND</small><h1>Cuttack street views</h1>
<p>REPORT_DESCRIPTION</p>
<nav aria-label="Location" id="areas"></nav><nav aria-label="Sun position" id="hours"></nav>
<a id="original"><img id="scene" width="1920" style="height:auto" alt=""></a>
<footer><span id="timing"></span><a id="audit">Geometry audit</a><a id="evidence">Browser measurements</a></footer>
<p>Frame timings apply to the test device. Select a view to open the full-resolution image.</p>
<script>
const data=DATA_JSON, get=id=>document.getElementById(id);
let district=Object.keys(data)[0],hour=0;
function group(id,items,set) {
  for (const [key,label] of items) {
    const button=document.createElement('button');
    button.textContent=label;button.value=key;button.onclick=()=>{set(key);show()};
    get(id).appendChild(button);
  }
}
function show() {
  const area=data[district],shot=area.shots[hour];
  for(const [id,val] of [['areas',district],['hours',hour]])
    for(const b of get(id).children)b.setAttribute('aria-pressed',String(b.value===String(val)));
  get('scene').src=get('original').href=shot.path;
  get('scene').alt=area.name+' · '+shot.name;
  get('timing').textContent=shot.fps+' fps  ·  '+shot.p95+' ms p95  ·  4 grounded wheels  ·  0 browser errors';
  get('audit').href=area.audit??area.region+'.audit.json';get('evidence').href=area.evidence??district+'.json';
}
function choose(key) {
  district=key;hour=Math.max(0,data[key].shots.findIndex(s=>s.name==='Noon'));
  get('hours').replaceChildren();
  group('hours',data[key].shots.map((s,i)=>[i,s.name]),v=>hour=v);
}
group('areas',Object.entries(data).map(([key,d])=>[key,d.name]),choose);
choose(district);show();
</script></html>"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release', action='store_true')
    if parser.parse_args().release:
        frames, coverage = release_frames()
        destination = ROOT.parent/'verification/Cuttack.html'
        expanded = 'google' in coverage.get('buildingsBySource', {})
        kind = 'PHASE 3' if expanded else 'PHASE 2'
        description = (f"{coverage['buildings']:,} building outlines and {coverage['roadKm']:,.2f} km of roads. "
                       "1080p Chromium captures using OpenStreetMap, Microsoft footprints and Skadi elevation data.")
        if expanded:
            description += " Additional footprints from Google Open Buildings. Vegetation uses ESA WorldCover. Shop names are fictional."
    else:
        frames = collect()
        destination = ROOT/'Cuttack-preview.html'
        (ROOT/'district-frames.json').write_text(json.dumps(frames,indent=2)+'\n',encoding='utf8')
        kind = 'DISTRICT PREVIEW'
        description = 'Earlier OSM-only district captures before adding Microsoft footprints.'
    html = HTML.replace('REPORT_KIND',kind).replace('REPORT_DESCRIPTION',description)
    destination.write_text(html.replace('DATA_JSON',json.dumps(frames).replace('<',r'\u003c')),encoding='utf8')
    print('Verified',sum(len(g['shots']) for g in frames.values()),'frames in',destination)

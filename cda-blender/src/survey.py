# SPDX-License-Identifier: AGPL-3.0-or-later
"""CDA frontages from the installed map, with road grade and landing corrections."""
from pathlib import Path
from collections import defaultdict,Counter
import json,math
from shapely import Point,Polygon,LineString,STRtree
P=Path(__file__).resolve().parents[1]
root=P.parent
def read(path):return json.loads(path.read_bytes())
plan=read(root/'src/lib/world/cda-plan.json')
tonpe=read(P.parent/'tonpe-km/sites.json')
assert plan['revision']==tonpe['revision']
graph=read(root/'public/world/cuttack/road_graph.json')
roads=[]
for e in graph['edges']:
    a,b=(graph['nodes'][e[k]] for k in ('a','b'))
    if e['bridge'] or not -10900<a['x']< -2750 or not -3700<a['z']< -390:continue
    l=LineString([(a['x'],a['z']),(b['x'],b['z'])])
    if l.length>.05: roads.append((l,a['y'],b['y'],e['width']*.5,e['way']))
index=STRtree([v[0] for v in roads])
def datum(r):
    x,y,z,nx,nz,w,seed,style,h,depth,*_=r
    loc=Point(x,z)
    def score(i):
        l,*_=roads[i]
        p=l.interpolate(l.project(loc))
        dx,dz=p.x-x,p.y-z
        d=math.hypot(dx,dz)
        return d+max(0,d-nx*dx-nz*dz)*2.4
    hits=index.query(loc,predicate='dwithin',distance=24)
    if not len(hits):return [y,depth,depth,0]
    i=min(hits,key=score)
    l,ya,yb,radius,way=roads[i]
    u=l.project(loc)
    q=l.interpolate(u)
    a,b=l.coords
    cosine=max(.01,(nx*(q.x-x)+nz*(q.y-z))/max(.01,loc.distance(q)))
    base=ya+(yb-ya)*u/l.length
    # Do not attach driveways to crossing streets or steep bridge approaches.
    if cosine<.78 or base-y>4.8:return [y,depth,depth,0]
    aim=base+.116
    floor=max(y,min(aim,y+3.7)) if loc.distance(q)<14 else y
    def edge(sign):
        t=sign*(w/2-.03)
        x1=x+t*nz
        z1=z-t*nx
        p=Point(x1,z1)
        d=depth+2.7
        for j in index.query(p,predicate='dwithin',distance=12):
            ln,_,_,rad,_=roads[j]
            d=min(d,ln.distance(p)-rad-.41)
        return round(max(depth,d),3)
    if floor<=y+.085:return [y,depth,depth,0]
    return [round(floor,4),edge(-1),edge(1),round(max(-.25,min(.085,base+.064-floor)),4)]
cells=defaultdict(list)
counts=defaultdict(Counter)
skip=set(tonpe['replaced']['homes']+tonpe['replaced']['fronts'])
for key,v in plan['tiles'].items():
    tile=json.loads(v)
    for kind in ('homes','fronts'):
        for r in tile.get(kind,[]):
            if r[6] in skip:continue
            cell=(math.floor(r[0]/100),math.floor(r[2]/100))
            cells[cell].append([r,datum(r)])
            counts[r[7]%20][kind]+=1
parts={};group=[]
for cell,bunch in sorted(cells.items(),reverse=True):
    if len(group)+len(bunch)>205:
        parts['CDA-%02d'%(len(parts)+1)]=group
        group=[]
    group.extend(bunch)
if group:parts['CDA-%02d'%(len(parts)+1)]=group
allrows=[r for v in parts.values() for r,_ in v]
assert len(allrows)==len(set(r[6] for r in allrows))==4083-len(skip)
doc=dict(revision=plan['revision'],counts=counts,parts=parts)
(P/'layout.json').write_text(json.dumps(doc,separators=(',',':')))
print(len(allrows),'anchors in',len(cells),'cells',len(parts),'Blender zones',sum(b[0]>r[1] for rows in parts.values() for r,b in rows),'grade corrections')
print([len(v) for v in parts.values()])

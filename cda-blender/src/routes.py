# SPDX-License-Identifier: AGPL-3.0-or-later
"""Select connected road centrelines near the actual Blender models for the garage."""
from collections import defaultdict
from math import hypot, atan2
from pathlib import Path
import json
from scipy.spatial import cKDTree

P = Path(__file__).resolve().parents[1]
read = lambda p: json.loads(p.read_bytes())
layout = read(P/'layout.json')
sites = read(P.parent/'tonpe-km/sites.json')
plan = read(P.parent/'src/lib/world/cda-plan.json')
graph = read(P.parent/'public/world/cuttack/road_graph.json')
assert layout['revision'] == read(P.parent/'public/world/cuttack/world_manifest.json')['roadGraphSha256'] == plan['revision'] == sites['revision']
nodes = graph['nodes']
anchors = [row for part in layout['parts'].values() for row, _ in part]
models = cKDTree([(r[0],r[2]) for r in anchors])
trees = cKDTree([(r[0],r[2]) for tile in plan['tiles'].values() for r in json.loads(tile).get('trees',[])])
adjs = defaultdict(list)
def edge(a,b,e):
    dx, dz = nodes[b]['x']-nodes[a]['x'], nodes[b]['z']-nodes[a]['z']
    d = hypot(dx,dz)
    if .05 < d <= 13:
        adjs[a].append((b,dx/d,dz/d,d,e['way'],e['width'],abs(nodes[b]['y']-nodes[a]['y'])/d))

for e in graph['edges']:
    n = nodes[e['a']]
    if e['bridge'] or e['surface']!='road' or e['width']<4: continue
    if not -10700<n['x']<-2800 or not -3750<n['z']<-500: continue
    edge(e['a'],e['b'],e)
    if not e['oneway']: edge(e['b'],e['a'],e)

def straight(start,link):
    # Follow legal directed edges only. Stay on the original way at ties.
    path, total, turn, grade, avg = [start],0,0,0,0
    _,ux,uz,_,_,width,_ = link
    while True:
        a,u,v,d,way,w,g = link
        path.append(a)
        total += d
        width = min(w,width)
        grade = max(grade,g)
        avg += d*g
        if total>=123: break
        best = .965
        link = None
        for candidate in adjs.get(a,()):
            b,s,t,_,other,_,_ = candidate
            dot = u*s+v*t
            if dot < .966 or ux*s+uz*t < .956: continue
            score = dot+.004*(way==other)
            if score>best:
                best=score
                link=candidate
        if not link: return
        turn += (1-u*link[1]-v*link[2])
    if grade>.15: return
    return path,total,turn,grade,avg/total,width

def candidates():
    for start,links in adjs.items():
        a = nodes[start]
        x,z = a['x'],a['z']
        for link in links:
            trip = straight(start,link)
            if not trip: continue
            path,d,turn,grade,avg,width = trip
            b = nodes[path[-1]]
            dx,dz = b['x']-x,b['z']-z
            ux,uz = dx/d,dz/d
            mid = (x+ux*66,z+uz*66)
            # Only credit shops facing this carriageway, balancing storefronts,
            # homes, street trees, both verges and the view at ~9 seconds.
            scores = defaultdict(lambda:[0.,0,0,0,0,0])
            for idx in models.query_ball_point(mid,78):
                row = anchors[idx]
                rx,_,rz,nx,nz,_,_,kind,*_ = row
                s = ux*(rx-x)+uz*(rz-z)
                h = uz*(rx-x)-ux*(rz-z)
                if not (3<s<133 and abs(h)<17): continue
                similarity = uz*nx-ux*nz
                if h*similarity>=0 or abs(similarity)<.74: continue
                stat = scores[kind%20]
                shop = kind>=20
                stat[0] += (.82+.62*shop)*(.62+.38*abs(similarity))*(1.23 if 65<s<100 else 1)
                stat[1+int(shop)] += 1
                stat[3+int(h<0)] += 1
                stat[5] += int(10<s<53)
            if not scores: continue
            canopy=0
            for idx in trees.query_ball_point(mid,70):
                rx,rz = trees.data[idx]
                if abs(uz*(rx-x)-ux*(rz-z))<17: canopy += 1
            for sector,(weight,homes,shops,left,right,early) in scores.items():
                score = (weight+.42*min(left,right)+.32*min(early,4)+.09*min(canopy,12))
                score *= (1-.65*grade-avg-5*turn)
                if sector in (2,7,11): score += min(homes,10)*1.45
                if sector==7: score += .28*min(canopy,12)
                yield sector, score, path, (homes,shops,canopy,link[4],width,round(grade,3))

# Additional hand-placed amenities along the quieter edges of the plan.
# Each target is a point upstream of an amenity, snapped to a legal link.
approaches={
    1:('991850042',-3158,-777,-1,0),
    12:('459719060',-7215,-2259,0,-1),
    13:('459565831',-8057,-2536,-1,0),
    14:('459719033',-9746,-2867,-1,0),
    15:('459719033',-10308,-2580,-1,0)}
labels={1:'PMCA approach',2:'Neighbourhood road',6:'Shopfronts',7:'Garden lane',
        8:'Courtyard homes',9:'Market approach',10:'Shop row',11:'Mixed-use blocks',
        12:'Biju Patnaik Park shelter',13:'Tower approach',14:'Boundary walls',15:'Campus approach'}
best={}
for sec,value,path,stats in candidates():
    if sec not in best or value>best[sec][0]:
        best[sec]=(value,path,stats)
for sec,(way,x,z,fx,fz) in approaches.items():
    choices=[]
    for k,links in adjs.items():
        dist=hypot(nodes[k]['x']-x,nodes[k]['z']-z)
        if dist>35: continue
        for link in links:
            if link[4]!=way or link[1]*fx+link[2]*fz<.7: continue
            trip=straight(k,link)
            if trip: choices.append((dist,trip[0],(way,trip[5],round(trip[3],3))))
    assert choices,sec
    best[sec]=min(choices)
rows=[]
for sec,label in labels.items():
    _,path,stats = best[sec]
    points = [[nodes[k]['x'],nodes[k]['z']] for k in path]
    a = nodes[path[0]]
    spawn = dict(x=a['x'],y=a['y'],z=a['z'],heading=atan2(points[1][0]-a['x'],a['z']-points[1][1]))
    rows.append(dict(key='cda%02d'%sec,name='CDA %d · %s'%(sec,label),points=points,speedKmh=26,
                     spawn=spawn,sector=sec))
    print(sec,points[0],points[-1],stats)
spawn = sites['pins'][0][1]
points = [[spawn['x'],spawn['z']]]
station=0
for a,b in zip(sites['path'],sites['path'][1:]):
    station+=hypot(b[0]-a[0],b[2]-a[2])
    if station>65+1e-5: points.append([b[0],b[2]])
def length(points):
    return sum(hypot(a[0]-b[0],a[1]-b[1]) for a,b in zip(points,points[1:]))
assert length(points)>1000 and abs(length(points)+65-station)<.001
rows.append(dict(key='cda18',name='CDA 18 · Dr Tonpe Road plantation',points=points,speedKmh=60,
                 spawn=spawn,sector=18))
assert len(rows)==13 and all(length(r['points'])>=110 for r in rows)
(P/'routes.json').write_text(json.dumps(rows,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf8')
print('Tonpe',length(points))

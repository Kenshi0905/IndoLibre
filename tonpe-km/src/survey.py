import math,json,sys
from pathlib import Path
from collections import defaultdict,Counter
from shapely import LineString,Point,Polygon,STRtree
root=Path(__file__).resolve().parents[1]
src=root.parent
g=json.loads((src/'public/world/cuttack/road_graph.json').read_bytes())
cda=json.loads((src/'src/lib/world/cda-plan.json').read_bytes())
edges=[e for e in g['edges'] if e['way']=='90613690']
nodes=[g['nodes'][r] for r in [e['a'] for e in edges]+[edges[-1]['b']]]
coords=[(p['x'],p['z']) for p in nodes]
line=LineString(coords)
def at(s,reverse=False):
    x,z=line.interpolate(s).coords[0]
    i=next(i for i in range(1,len(nodes)) if line.project(Point(coords[i]))>=s)
    a,b=nodes[i-1:i+1]
    t=math.hypot(x-a['x'],z-a['z'])/math.dist(coords[i-1],coords[i])
    return dict(x=x,z=z,y=(1-t)*a['y']+t*b['y'],heading=math.atan2(b['x']-a['x'],a['z']-b['z'])+(math.pi if reverse else 0))
def coord(x,z):
    p=Point(x,z)
    return line.project(p),line.distance(p)
sites=defaultdict(list)
for k,v in cda['tiles'].items():
    for kind,rows in json.loads(v).items():
        for r in rows:
            x,y,z=r[:3]
            s,d=coord(x,z)
            if not 42<s<1090:continue
            if d> (24 if kind in ('homes','fronts') else 12 if kind=='props' else 32):continue
            if kind in ('fronts','homes') and d>15 and abs(.931*r[3]+.366*r[4])>.85:continue
            sites[kind].append(r)
for k,rows in sites.items():
    rows.sort(key=lambda r:coord(r[0],r[2])[0])
    print(k,len(rows),Counter(int(coord(r[0],r[2])[0]/100) for r in rows))
print('shops',Counter(r[11] for r in sites['fronts']),'stalls',sum(r[10] for r in sites['fronts']))
# Retain physical pads and surveyed normals. The frontage generator put
# continuous shops on both sides, including the residential middle section.
sites['replaced']={k:[a[6] for a in sites[k]] for k in ['fronts','homes','fences']}
legacy=sites['fronts']
sites['fronts']=[]
converted=[]
for row in legacy:
    s,_=coord(row[0],row[2])
    if row[10]:
        if row[6] in (11806942,15189237,15955837,7845911,13119028,418735,3756210,14526119):
            sites['fronts'].append(row)
        continue
    if (s<503 and (row[6]%5<3 or 435<s<445)) or (s>827 and row[6]%5!=1) or row[6] in (2300022,2388281,703911,6132852,2312225,16429731):
        if row[6]==3376633:row[11]=0
        sites['fronts'].append(row)
        continue
    last=converted[-1] if converted else None
    if last and last[3:5]==row[3:5] and last[1]==row[1] and abs(math.hypot(last[0]-row[0],last[2]-row[2])-(last[5]+row[5])*.5)<.12:
        for k in (0,2):last[k]=(last[k]+row[k])*.5
        last[5]+=row[5]+.045
    else:converted.append(row[:10])
for r in converted:
    if r[6]==5158429:
        r[6],r[8]=130071,10.18
sites['homes']+=converted
# A shop conversion on the mapped corner and two separate bays in the
# 10.3 metre gap at the end of the northern block (ms:123311030:115458).
names=json.loads((root/'src/frontages.json').read_bytes())
optical=next(r for r in sites['homes'] if r[6]==11252985)
sites['homes'].remove(optical)
sites['fronts'].append(optical+[0,1])
for seed,offset,width in [(44071001,3.55,5.87),(44071002,8.53,3.94)]:
    x,z=-6083.51+.97655*offset,-1777.113+.2153*offset
    d=line.distance(Point(x,z))
    assert d>5.62, (seed,d)
    sites['fronts'].append([x,-11.1872,z,-.2153,.97655,width,seed,28,6.6232,min(1.62,d-5.12),0,0])
for row in sites['fronts']:
    if str(row[6]) in names:row[11]=names[str(row[6])]['kind']
assert {str(r[6]) for r in sites['fronts']}>=set(names)
print('Final',len(sites['fronts']),'shops',len(sites['homes']),'houses')
sites['path']=[[p[k] for k in ['x','y','z','lat','lon']] for p in nodes]
sites['pins']=[[k,at(s,r)] for k,s,r in [('Plantation · East gate',65,False),('Under the canopy',180,False),('Forest edge',292,False),('Residential blocks',420,False),('Market approach',695,False),('Sector 9 · West gate',1065,True)]]
sites['revision']=cda['revision']
sites['pins']+=[[k,at(s,r)] for k,s,r in [('Arched gate',615,False),('Junction',823,False),('Shophouses',995,True),('Plantation · Westbound',230,False)]]
(root/'sites.json').write_text(json.dumps(sites,separators=(',',':')))
for s in [65,180,290,440,610,730,840,960,1065]:
    x=at(s)['x'];n=min(nodes,key=lambda n:abs(n['x']-x));print(s,n['lat'],n['lon'])

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Generate CDA street details against the installed 500 m meshes.

Coordinates are east/south metres in the existing road graph. The perimeter
follows the riverside roads, campus approaches and the north side of the
sector grid. It is a scenery envelope, not an administrative boundary.
"""
from collections import Counter, defaultdict
import hashlib
import json
import math
import random

import numpy as np
import shapely as shp
from shapely import LineString, Point, Polygon, STRtree
from shapely.ops import nearest_points

if __package__:
    from . import cda_plantation
    from .market_layout import ROOT, WORLD, meshes, rect, stable, tile, centre
else:
    import cda_plantation
    from market_layout import ROOT, WORLD, meshes, rect, stable, tile, centre

DEST = ROOT/'src/lib/world/cda-plan.json'
AREA = Polygon([(-10730,-2440),(-10260,-2990),(-9480,-3240),(-8100,-3490),
    (-7540,-3520),(-6860,-2700),(-6090,-2490),(-6000,-2360),(-5720,-2160),
    (-5450,-2220),(-4820,-2170),(-4160,-1820),(-3830,-1630),(-3390,-1540),
    (-3210,-1280),(-2910,-570),(-3720,-740),(-4200,-920),(-4800,-930),
    (-5720,-1190),(-6440,-1410),(-7400,-1960),(-8700,-2200),(-9380,-2410)])
# Styling anchors, not surveyed sectors. Use both parts of the western grid
# where the sector 12 and 13 labels differ between address sources.
CENTRES = {1:(-3251,-807),2:(-3787,-1492),6:(-4456,-1560),7:(-4741,-1203),
           8:(-5820,-1517),9:(-5663,-1869),10:(-6642,-2331),11:(-6712,-1916),
           12:(-7354,-2348),13:(-8220,-2560),14:(-9580,-2730),15:(-10440,-2640)}
WEST_HOUSING = Polygon([(-8950,-2420),(-8800,-2880),(-8610,-2980),(-8100,-2850),
                        (-7600,-2940),(-7750,-2130),(-8830,-2270)])
# These roads carry a mixture of food kiosks, clinics, shops and homes.
BUSY = {'90613699','90613704','459722431','462049948','90613707','90613710',
        '1204817196','90613693','90613698','459724598','90613690','90613700',
        '459730376','462049745','459736608','459736609','90613708','459720440'}
PROTECTED = {'school','college','university','courthouse','place_of_worship',
             'police','hospital','parking','fuel','crematorium','bus_station'}
TRADES = [0,1,3,4,5,6,7,8,9,10,11]

def district(x,z):
    return min(CENTRES, key=lambda k: math.dist(CENTRES[k],(x,z)))

def load_meshes(manifest, obstacles):
    """Query the actual ground, including the higher surface on a footpath."""
    nearby = AREA.buffer(35)
    floors, denied, plants = [], [], []
    for name,x,z,info,v,ix in meshes(manifest,nearby.intersects):
        for row in info.get('vegetation',[]):
            u,w=x+row[0],z+row[2]
            plants.append((u,w))
            obstacles.append(Point(u,w).buffer(.42,quad_segs=2))
        for study in info.get('streetStudies',[]):
            obstacles.append(LineString(study['edge']).buffer(2))
        for item in info.get('mappedPois',[]):
            u,_,w=item['anchor']
            obstacles.append(Point(u,w).buffer(max(2,item['width']*.65)))
        for u,_,w,_,_,width,*_ in info.get('shopSigns',[]):
            obstacles.append(Point(u,w).buffer(width*.52+.48))
        if not ix:continue
        if name.startswith('Prop_'):
            obstacles.extend(Point(u,w).buffer(.27,quad_segs=2)
                for u,w in set((round(px,1),round(pz,1)) for px,_,pz in v))
            continue
        tri=np.asarray(v)[np.asarray(ix).reshape(-1,3)]
        if name in ('Water','Track_Surface_Road_100','Track_Surface_Kerb'):
            denied.append(tri[:,:,[0,2]])
        else:
            floors.append(tri)
    def index(points):
        shapes=shp.polygons(points)
        use=shp.area(shapes)>1e-7
        return STRtree(shapes[use]),use
    forbidden,_=index(np.concatenate(denied))
    heights=np.concatenate(floors)
    surfaces,keep=index(heights[:,:,[0,2]])
    heights=heights[keep].tolist()
    def ground(x,z):
        ys=[]
        for i in surfaces.query(Point(x,z)):
            (a,h,b),(c,k,d),(e,l,f)=heights[i]
            det=(c-a)*(f-b)-(e-a)*(d-b)
            u=((x-a)*(f-b)-(z-b)*(e-a))/det
            v=((z-b)*(c-a)-(x-a)*(d-b))/det
            if min(u,v,1-u-v)>-1e-6:ys.append(h+u*(k-h)+v*(l-h))
        return max(ys) if ys else None
    return forbidden,ground,STRtree(shp.points(plants))

def compile_plan():
    manifest=json.loads((WORLD/'world_manifest.json').read_bytes())
    raw=(WORLD/'road_graph.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==manifest['roadGraphSha256']
    graph=json.loads(raw)
    del raw
    shp.prepare(AREA)
    roads=[]
    divided=set()
    for e in graph['edges']:
        a,b=centre(graph['nodes'][e['a']]),centre(graph['nodes'][e['b']])
        if e['bridge'] or not -10800<a[0]<-2800 or not -3580<a[1]<-490:continue
        line=LineString([a,b])
        if line.length<.05 or not AREA.intersects(line):continue
        commercial=e['way'] in BUSY or e['highway']=='tertiary'
        if e['oneway'] and e['highway'] in ('primary','secondary','tertiary'):
            divided.add(e['way'])
        roads.append((line,e['width']/2,e['way'],commercial,e['highway']))
    nearby=AREA.buffer(40)
    road=STRtree([r[0] for r in roads])
    def median(line,way,nx,nz):
        if way not in divided:return False
        p=line.centroid
        sight=LineString([(p.x-nx*2,p.y-nz*2),(p.x-nx*19,p.y-nz*19)])
        for i in road.query(sight,'intersects'):
            other,_,ref,*_=roads[i]
            if ref==way or ref not in divided:continue
            a,b=other.coords
            if abs(nx*(b[0]-a[0])+nz*(b[1]-a[1]))<.45*other.length:return True
        return False
    protected=[]; obstacles=[]; buildings=[]; woods=[]
    for p in graph['mappedPois']:
        x,_,z=p['point']
        if p['tags'].get('amenity') in PROTECTED:
            protected.append(Point(x,z).buffer(24))
    for f in graph['features']:
        if f['kind'] not in ('building','water','park') or len(f['points'])<3:continue
        x,_,z=f['points'][0]
        if f['kind']=='building' and not nearby.intersects(Point(x,z)):continue
        shape=Polygon([(x,z) for x,_,z in f['points']]).buffer(0)
        if shape.is_empty or not nearby.intersects(shape):continue
        if f['kind']=='park' and f.get('greenType')=='wood' and f['id'] in cda_plantation.WOODS:
            woods.append(shape)
            continue
        obstacles.append(shape)
        if f['kind']!='building' or shape.geom_type!='Polygon' or not AREA.intersects(shape):continue
        if f.get('buildingType') in PROTECTED or f.get('tags',{}).get('amenity') in PROTECTED:continue
        if not 15<shape.area<1150:continue
        buildings.append((shape,f))
    print('Evaluating',len(roads),'segments on',len(set(r[2] for r in roads)),'ways and',len(buildings),'buildings',flush=True)
    denied,ground,existing=load_meshes(manifest,obstacles)
    fixed=STRtree(obstacles)
    protected=STRtree(protected)
    print('Indexed ground and',len(obstacles),'fixed obstacles',flush=True)
    sites=defaultdict(lambda: defaultdict(list))
    occupied=defaultdict(list)
    choices=defaultdict(list)
    counters=defaultdict(Counter)
    def cells(g):
        a,b,c,d=g.bounds
        for i in range(math.floor(a/16),math.floor(c/16)+1):
            for j in range(math.floor(b/16),math.floor(d/16)+1):yield (i,j)
    def clear(g):
        if len(fixed.query(g,'intersects')) or len(denied.query(g,'intersects')):return False
        return not any(g.intersects(p) for k in cells(g) for p in occupied[k])
    def occupy(g):
        for cell in cells(g):occupied[cell].append(g)
    def add(kind,x,y,z,*args):
        key=tile(x,z)
        assert key in manifest['tiles']
        row=[round(v,4) if isinstance(v,float) else v for v in (x,y,z,*args)]
        sites[key][kind].append(row)
        counters[district(x,z)][kind]+=1
    mask,plantation=cda_plantation.plant(graph['landCover'],woods,roads,existing,clear,occupy,ground,add)
    print('Dr Tonpe plantation',len(plantation),'trees and',sum(len(t['fences']) for t in sites.values()),'fence spans',flush=True)
    fixed=STRtree(obstacles+[mask])
    protected=STRtree(list(protected.geometries)+[cda_plantation.VERGE])
    def business(x,z,seed):
        k=math.floor(x/20),math.floor(z/20)
        used={t for i in range(k[0]-1,k[0]+2) for j in range(k[1]-1,k[1]+2)
              for u,w,t in choices[i,j] if (x-u)**2+(z-w)**2<16**2}
        kinds=[t for t in TRADES if t not in used] or TRADES
        t=kinds[seed%len(kinds)]
        choices[k].append((x,z,t))
        return t
    # At most one primary entrance per original footprint. Prefer a frontage
    # with an unobstructed path towards a street, not a courtyard/back wall.
    for shape,f in buildings:
        if len(protected.query(shape.centroid,'intersects')):continue
        candidates=[]
        coords=list(shape.exterior.coords)
        for i,(a,b) in enumerate(zip(coords,coords[1:])):
            length=math.dist(a,b)
            if length<3:continue
            x,z=(a[0]+b[0])/2,(a[1]+b[1])/2
            pt=Point(x,z)
            if not AREA.covers(pt):continue
            nx,nz=(b[1]-a[1])/length,(a[0]-b[0])/length
            if not shape.exterior.is_ccw:nx,nz=-nx,-nz
            line,r,way,mixed,kind=roads[road.nearest(pt)]
            near=nearest_points(pt,line)[1]
            dx,dz=near.x-x,near.y-z
            dist=math.hypot(dx,dz)
            if not .72<dist-r<15 or nx*dx+nz*dz<dist*.76:continue
            if len(fixed.query(LineString([(x+nx*.14,z+nz*.14),(near.x,near.y)]),'intersects')):continue
            candidates.append((dist-r-(3 if mixed else 0),i,length,x,z,nx,nz,mixed,kind,dist-r))
        for _,i,length,x,z,nx,nz,mixed,kind,gap in sorted(candidates):
            h=ground(x+nx*.34,z+nz*.34)
            if h is None:continue
            roof=min(p[1] for p in f['points'])+f['height']-h
            if roof<2.85:continue
            seed=stable('cda',f['id'],i)
            sector=district(x,z)
            shop=seed%100<(76 if mixed else 14 if kind in ('secondary','unclassified') else 3)
            if sector in (1,2) and kind=='primary':shop=False
            wanted=min(1.62 if shop else 3.65,gap-.35)
            width=min(10.,length-.21)
            for depth in sorted(set([wanted,min(1.48,wanted),min(.89,wanted),.66]),reverse=True):
                if depth<.65:continue
                strip=rect(x,z,nx,nz,width+.04,.024,depth+.09)
                if not clear(strip):continue
                y=ground(x+nx*depth,z+nz*depth)
                if y is None or abs(y-h)>.32:continue
                occupy(strip)
                if shop:
                    n=2 if width>7.5 and seed%4 else 1
                    for j in range(n):
                        u=(j+.5)*width/n-width/2
                        a,b=x+u*nz,z-u*nx
                        s=stable(seed,j)
                        add('fronts',a,h,b,nx,nz,width/n-.045,s,sector+20,roof,depth,0,business(a,b,s))
                else:
                    add('homes',x,max(h,y)-.035,z,nx,nz,width,seed,sector,roof,depth)
                break
            else:continue
            break
    print('Wall edges fitted',sum(len(t['homes'])+len(t['fronts']) for t in sites.values()),flush=True)
    # The sparse western grid has long gaps in both footprint layers. Put
    # estimated, explicitly separate blocks only on residential lots here.
    # Leave much of each block open for later development and vegetation.
    for line,r,way,mixed,kind in roads:
        if kind!='residential' or line.length<4 or not WEST_HOUSING.contains(line):continue
        mid=line.centroid
        (x,z),(u,w)=line.coords
        for side in [-1,1]:
            seed=stable('lot',x,z,side); rng=random.Random(seed)
            if rng.random()>.34:continue
            nx,nz=(w-z)*side/line.length,(x-u)*side/line.length
            a,b=mid.x-nx*(r+3.55),mid.y-nz*(r+3.55)
            width=rng.uniform(6.3,10.2); depth=rng.uniform(7.1,11.4)
            area=rect(a,b,nx,nz,width+.9,-depth-.4,2.96)
            if not clear(area) or len(protected.query(area,'intersects')):continue
            y=ground(a,b)
            if y is None:continue
            levels=[ground(i,j) for i,j in list(area.exterior.coords)[:4]]
            if any(q is None or abs(q-y)>.43 for q in levels):continue
            occupy(area)
            sector=13
            roof=rng.choice([6.4,9.6,9.6,12.8])
            add('blocks',a,y,b,nx,nz,width,seed,sector,roof,depth)
            add('homes',a,y,b,nx,nz,width,seed,sector,roof,2.67)
    # Retain real open areas. Put the most street trade around the main
    # shopping and bakery roads. Smaller lanes receive parked scooters.
    for line,r,way,mixed,kind in roads:
        if not mixed or line.length<3.8 or kind=='primary':continue
        (x,z),(u,w)=line.coords
        for side in [1,-1]:
            seed=stable('kiosk',x,z,side)
            if seed%100>(46 if way in BUSY else 20):continue
            nx,nz=(w-z)*side/line.length,(x-u)*side/line.length
            if median(line,way,nx,nz):continue
            a,b=(x+u)/2-nx*(r+2.72),(z+w)/2-nz*(r+2.72)
            width=3.35+(seed%10)*.13
            area=rect(a,b,nx,nz,width+.07,-1.8,1.26)
            if not clear(area) or len(protected.query(area,'intersects')):continue
            h=ground(a,b)
            if h is None:continue
            occupy(area)
            add('fronts',a,h,b,nx,nz,width,seed,20+district(a,b),3.4,1.12,1,business(a,b,seed))
    trees=defaultdict(list)
    for x,z in plantation:trees[math.floor(x/12),math.floor(z/12)].append((x,z))
    for line,r,way,mixed,kind in roads:
        if line.length<3:continue
        (x,z),(u,w)=line.coords
        for side in [1,-1]:
            seed=stable('shade',x,z,side)
            if seed%100> (58 if mixed or kind in ('primary','secondary') else 27):continue
            nx,nz=(w-z)*side/line.length,(x-u)*side/line.length
            rng=random.Random(seed)
            for offset in [rng.uniform(1.4,2.75),4.6,8.3]:
                a,b=(x+u)/2-nx*(r+offset),(z+w)/2-nz*(r+offset)
                pt=Point(a,b)
                key=math.floor(a/12),math.floor(b/12)
                if len(existing.query(pt,'dwithin',5)):continue
                if any((a-p)**2+(b-q)**2<92 for i in range(key[0]-1,key[0]+2)
                       for j in range(key[1]-1,key[1]+2) for p,q in trees[i,j]):continue
                palm=seed%8==0 and offset>3
                radius=rng.uniform(2.4,3.35) if palm else rng.uniform(3.05,5.55)
                if len(fixed.query(pt,'dwithin',radius*.64)):continue
                trunk=pt.buffer(1.08,quad_segs=3)
                if not clear(trunk):continue
                y=ground(a,b)
                if y is None:continue
                occupy(trunk)
                add('trees',a,y,b,rng.uniform(10.4,15.9),radius,'palm' if palm else 'canopy',seed)
                trees[key].append((a,b));break
    print('Trees placed',sum(len(t['trees']) for t in sites.values()),flush=True)
    for line,r,way,mixed,kind in roads:
        if line.length<3.2 or kind in ('primary','primary_link','track'):continue
        (x,z),(u,w)=line.coords
        for side in [-1,1]:
            seed=stable('street',x,z,side)
            if seed%100 >= (65 if mixed else 11):continue
            nx,nz=(w-z)*side/line.length,(x-u)*side/line.length
            if median(line,way,nx,nz):continue
            for offset in [1.38,2.32,3.4]:
                a,b=(x+u)/2-nx*(r+offset),(z+w)/2-nz*(r+offset)
                if cda_plantation.VERGE.contains(Point(a,b)):continue
                area=rect(a,b,nx,nz,2.65,-.87,.87)
                if not clear(area):continue
                y=ground(a,b)
                if y is None:continue
                samples=[ground(a+s*nz,b-s*nx) for s in [.76,-.76]]
                if any(q is None or abs(q-y)>.08 for q in samples):continue
                occupy(area)
                add('props',a,y,b,nx,nz,2.48,seed,2 if mixed else 3)
                break
    # Span adjacent buildings with short cable bundles. Never terminate
    # cables in mid-air, or run them across the carriageway below 5 m.
    walls=[row for part in sites.values() for k in ['fronts','homes'] for row in part[k] if row[8]>7.4]
    links=STRtree(shp.points([(r[0],r[2]) for r in walls]))
    connected=set()
    for i,row in enumerate(walls):
        if i in connected or row[6]%4:continue
        x,y,z,nx,nz=row[:5]
        for j in sorted(links.query(Point(x,z),'dwithin',22)):
            if j in connected or j==i:continue
            u,h,v,ex,ez=walls[j][:5]
            dx,dz=u-x,v-z
            d=math.hypot(dx,dz)
            if d<7 or dx*nx+dz*nz<.84*d or dx*ex+dz*ez>-.84*d or abs(y-h)>.55:continue
            if not len(road.query(LineString([(x,z),(u,v)]),'intersects')):continue
            add('wires',x,max(y,h)+6.7,z,u,v,3*int(row[6]))
            connected.update([i,j]);break
    counts=Counter()
    for sector,c in sorted(counters.items()):
        print(sector,dict(c));counts.update(c)
    print(len(sites),'tiles',dict(counts))
    # Per-tile strings keep the worker from allocating the whole district on
    # each launch. Decode only the requested tile alongside its existing GLB.
    payload={key:json.dumps(dict(fronts=v['fronts'],**{k:rows for k,rows in v.items() if k!='fronts' and rows}),
                             separators=(',',':')) for key,v in sorted(sites.items())}
    # Each visual belongs to one tile, but physics needs the portions of
    # its real perimeter in every intersected tile. No wall along a seam.
    crossings=defaultdict(list)
    for owner,part in sites.items():
        for row in part.get('blocks',[]):
            x,_,z,nx,nz,width,_,_,_,depth=row
            norm=math.hypot(nx,nz)
            a,b,c,d=rect(x,z,nx/norm,nz/norm,width,-depth,0).bounds
            for i in range(math.floor(a/500),math.floor(c/500)+1):
                for j in range(math.floor(b/500),math.floor(d/500)+1):
                    key=f'tile_{i}_{j}'
                    assert key in manifest['tiles']
                    if key!=owner:crossings[key].append(row)
    # Sample the same world-space 20 m ground lattice on both sides of tile
    # seams. Four-by-four subsamples soften the edge of the forest floor.
    floor={}
    for key in sites:
        _,i,j=key.split('_')
        x,z=int(i)*500,int(j)*500
        if not mask.intersects(shp.box(x-10,z-10,x+510,z+510)):continue
        a=np.arange(104)*5-7.5
        grid=shp.intersects_xy(mask,x+a[None,:],z+a[:,None]).reshape(26,4,26,4)
        floor[key]=''.join('0123456789abcdefg'[n] for n in grid.sum(axis=(1,3)).flat)
    DEST.write_text(json.dumps(dict(revision=manifest['roadGraphSha256'],counts=counts,tiles=payload,crossings=crossings,floor=floor),
                              separators=(',',':'))+'\n',encoding='utf8')

if __name__=='__main__':
    compile_plan()

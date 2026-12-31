"""Bake storefront anchors from real wall edges, sidewalks and clear lots.

Run after completing the Cuttack GLBs. The small generated index is imported
by the tile worker. No Street View imagery or store directory is embedded.
"""
from collections import Counter,defaultdict
from pathlib import Path
import hashlib,json,math,random,struct,subprocess,tempfile,zlib
from shapely import Point,Polygon,LineString,STRtree,box
from shapely.ops import nearest_points

ROOT = Path(__file__).resolve().parents[2]
WORLD = ROOT/'public/world/cuttack'
OUTPUT = ROOT/'src/lib/world/bazaar-plan.json'
# Retail stretches plus their quieter approaches. Coordinates are in the
# existing east/south Cuttack frame. District 0 Buxi, 1 Choudhury.
CORRIDORS = [
    (0,749341538,-620,-1510,297),(0,322964358,-675,-1556,104),
    (0,1360590554,-963,-1260,112),(0,77355403,-1045,-1083,144),
    (0,461836379,-945,-1132,92),(0,322964343,-665,-1435,68),
    (1,408905341,-1546,-196,148),(1,322964370,-1420,-226,235),
    (1,408905339,-1640,-243,70),(1,77355403,-1718,-217,185),
    (1,322964342,-1555,-290,82),(1,408905343,-1352,-114,90),
    (1,322964367,-1268,-11,85),(1,1282092228,-1226,-634,158)]
ZONES = [Point(x,z).buffer(r+40) for _,_,x,z,r in CORRIDORS]
def relevant(p):
    return any(z.intersects(p) for z in ZONES)
def centre(p):return p['x'],p['z']
def rect(x,z,nx,nz,w,lo,hi):
    return Polygon([(x+nz*a+nx*b,z-nx*a+nz*b) for a,b in
                    [(-w/2,lo),(w/2,lo),(w/2,hi),(-w/2,hi)]])
def stable(*args):
    return zlib.crc32(str(args).encode()) & 0xffffff
def tile(x,z):
    return f'tile_{math.floor(x/500)}_{math.floor(z/500)}'

def meshes(m,include=relevant):
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        work=[(WORLD/v['lod0'], Path(tmp)/(k+'.glb'),v['x']*500,v['z']*500)
              for k,v in m['tiles'].items() if include(box(v['x']*500,v['z']*500,v['x']*500+500,v['z']*500+500))]
        subprocess.run(['node',ROOT/'scripts/world/decode_tiles.mjs'],
                       input=json.dumps([[str(f),str(o)] for f,o,_,_ in work]),text=True,check=True)
        for _,out,x,z in work:
            data=out.read_bytes()
            end=20+struct.unpack_from('<I',data,12)[0]
            doc=json.loads(data[20:end])
            def read(i):
                a=doc['accessors'][i]
                start=end+8+doc['bufferViews'][a['bufferView']]['byteOffset']+a.get('byteOffset',0)
                n=a['count']*(3 if a['type']=='VEC3' else 1)
                return struct.unpack_from('<'+str(n)+{5123:'H',5125:'I',5126:'f'}[a['componentType']],data,start)
            yield 'tile',x,z,doc['scenes'][0].get('extras',{}),[],[]
            for node in doc['nodes']:
                name=node['name']
                if 'mesh' not in node:continue
                info=node.get('extras',{})
                yield name,x,z,info,[],[]
                if name not in ['Terrain','Sidewalk','Road_Shoulder','Track_Surface_Road_100','Track_Surface_Kerb',
                                'Water','Prop_PowerPole','Prop_Bollard'] and not name.endswith('_Steel'):continue
                for part in doc['meshes'][node['mesh']]['primitives']:
                    p=read(part['attributes']['POSITION'])
                    pts=[(u+x,y,v+z) for u,y,v in zip(p[::3],p[1::3],p[2::3])]
                    yield name,x,z,{},pts,read(part['indices'])

def compile_plan():
    m=json.loads((WORLD/'world_manifest.json').read_bytes())
    raw=(WORLD/'road_graph.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==m['roadGraphSha256']
    g=json.loads(raw)
    edges=[]
    by_way=defaultdict(list)
    for d,num,x,z,r in CORRIDORS:by_way[str(num)].append((d,x,z,r))
    for e in g['edges']:
        for d,x,z,r in by_way[e['way']]:
            a,b=centre(g['nodes'][e['a']]),centre(g['nodes'][e['b']])
            if math.dist(a,(x,z))<r and not e['bridge']:
                edges.append((LineString([a,b]),e['width']/2,d,e['way']))
    road=STRtree([a for a,*_ in edges])
    buildings=[]; obstacles=[]; trees=[]; heights=[]; blocked=[]; avoid=[]; faces=[]
    for f in g['features']:
        if f['kind']!='building':continue
        x,_,z=f['points'][0]
        if not -2100<x<60 or not -2040<z<340:continue
        p=Polygon([(x,z) for x,_,z in f['points']]).buffer(0)
        obstacles.append(p)
        if not p.is_empty and p.geom_type=='Polygon' and p.distance(road.geometries[road.nearest(p)])<18:
            buildings.append((p,f))
    for name,x,z,info,v,ix in meshes(m):
        for row in info.get('vegetation',[]):
            pt=Point(x+row[0],z+row[2])
            obstacles.append(pt.buffer(.4));trees.append(pt)
        for item in info.get('streetStudies',[]):
            avoid.append(LineString(item['edge']).buffer(2))
        for item in info.get('mappedPois',[]):
            u,_,w=item['anchor'];avoid.append(Point(u,w).buffer(max(2,item['width']*.65)))
        for u,_,w,_,_,width,*_ in info.get('shopSigns',[]):
            avoid.append(Point(u,w).buffer(width*.52+.48))
        if name.startswith('Prop_'):
            obstacles.extend(Point(u,w).buffer(.23) for u,w in set((round(px,1),round(pz,1)) for px,_,pz in v))
            continue
        for a,b,c in zip(ix[::3],ix[1::3],ix[2::3]):
            tri=v[a],v[b],v[c]
            p=Polygon([(u,w) for u,_,w in tri])
            if p.area<1e-7:continue
            if name in ('Water','Track_Surface_Road_100','Track_Surface_Kerb'):
                blocked.append(p)
            else:
                faces.append(p);heights.append(tri)
    asphalt=STRtree(blocked)
    surfaces=STRtree(faces)
    fixed=STRtree(obstacles+avoid)
    sites=defaultdict(lambda:defaultdict(list)); occupants=defaultdict(list)
    def ground(x,z):
        ys=[]
        for i in surfaces.query(Point(x,z)):
            (a,h,b),(c,k,d),(e,l,f)=heights[i]
            det=(c-a)*(f-b)-(e-a)*(d-b)
            u=((x-a)*(f-b)-(z-b)*(e-a))/det
            v=((z-b)*(c-a)-(x-a)*(d-b))/det
            if min(u,v,1-u-v)>-1e-6:ys.append(h+u*(k-h)+v*(l-h))
        return max(ys) if ys else None
    def cells(area):
        x,z,u,v=area.bounds
        for i in range(math.floor(x/12),math.floor(u/12)+1):
            for j in range(math.floor(z/12),math.floor(v/12)+1):yield (i,j)
    def reserve(area):
        if len(fixed.query(area,'intersects')) or len(asphalt.query(area,'intersects')):return False
        if any(area.intersects(p) for key in cells(area) for p in occupants[key]):return False
        for key in cells(area):occupants[key].append(area)
        return True
    def emit(x,z,kind,*row):
        sites[tile(x,z)][kind].append([round(v,5) if isinstance(v,float) else v for v in row])
    # Fit contiguous shops along measured footprint edges. Avoid duplicate
    # overlays on existing shop studies and all mapped businesses.
    for p,f in buildings:
        if f.get('buildingType') in ('hospital','school','church','mosque','temple','roof','government'):continue
        cs=list(p.exterior.coords)
        for j,(a,b) in enumerate(zip(cs,cs[1:])):
            length=math.dist(a,b)
            if length<2.6:continue
            nx,nz=(b[1]-a[1])/length,(a[0]-b[0])/length
            if p.exterior.is_ccw is False:nx,nz=-nx,-nz
            bays=min(6,max(1,round(length/5.6)))
            width=length/bays-.14
            if width>11:continue
            for k in range(bays):
                u=(k+.5)/bays;x,z=a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u
                pt=Point(x,z)
                line,r,d,way=edges[road.nearest(pt)]
                target=nearest_points(pt,line)[1]
                dx,dz=target.x-x,target.y-z
                dist=math.hypot(dx,dz)
                if dist-r>12 or nx*dx+nz*dz<.71*dist:continue
                if len(fixed.query(LineString([(x+nx*.2,z+nz*.2),(target.x,target.y)]),'intersects')):continue
                h=ground(x+.3*nx,z+.3*nz)
                if h is None:continue
                roof=min(q[1] for q in f['points'])+f['height']-h
                if roof<2.82:continue
                seed=stable(f['id'],j,k)
                for depth in [1.48,.96,.55]:
                    if reserve(rect(x,z,nx,nz,width+.04,.025,depth+.06)):
                        emit(x,z,'fronts',x,h,z,nx,nz,width,seed,d,roof,depth,0)
                        break
    # Supplemental stalls are removable furnishings in vacant roadside
    # gaps. Never change an OSM building, road or physics footprint.
    for line,r,d,way in edges:
        (x,z),(u,w)=line.coords
        n=math.floor(line.length/3.55)
        for side in [-1,1]:
            nx,nz=side*(w-z)/line.length,side*(x-u)/line.length
            for i in range(n):
                seed=stable(x,z,side,i)
                if seed%10>6:continue
                t=(i+.5)/n
                a=x+(u-x)*t-nx*(r+2.38);b=z+(w-z)*t-nz*(r+2.38)
                width=min(4.7,line.length/n-.14)
                h=ground(a,b)
                if h is None:continue
                if reserve(rect(a,b,nx,nz,width+.02,-1.74,1.21)):
                    emit(a,b,'fronts',a,h,b,nx,nz,width,seed,d,3.4,1.1,1)
    # Shade at breaks between buildings. Sparse on the two crowded market
    # streets, more frequent on their approaches. Reserve clear trunks.
    tree_centres=STRtree(trees)
    planted=[]
    for line,r,d,way in edges:
        (x,z),(u,w)=line.coords
        if line.length<3:continue
        seed=stable('tree',x,z)
        rng=random.Random(seed)
        for side in [1,-1]:
            if rng.random()<(.26 if way in ('749341538','408905341','322964370') else .08):continue
            nx,nz=side*(w-z)/line.length,side*(x-u)/line.length
            for offset in [rng.uniform(1.4,2.6),4.8,8.5,13.,16.5]:
                a=(x+u)/2+nx*(r+offset);b=(z+w)/2+nz*(r+offset)
                pt=Point(a,b)
                if len(tree_centres.query(pt,'dwithin',5.6)) or any(math.hypot(a-i,b-j)<10 for i,j in planted):continue
                h=ground(a,b)
                if h is None:continue
                palm=offset>4 and seed%3==0
                height=rng.uniform(10.9,16.8) if palm else rng.uniform(11.6,15.4)
                radius=rng.uniform(2.6,3.65) if palm else rng.uniform(4.05,5.95)
                # A crown can extend over the lane, but never across a wall.
                if len(fixed.query(pt,'dwithin',radius*.79)) or any(pt.distance(g)<radius*.75 for cell in cells(pt.buffer(radius)) for g in occupants[cell]):
                    continue
                if not reserve(pt.buffer(1.1 if not palm else radius)):continue
                emit(a,b,'trees',a,h,b,height,radius,'palm' if palm else 'canopy',stable(a,b))
                planted.append((a,b));break
    for line,r,d,way in edges:
        if line.length<3.4:continue
        (x,z),(u,w)=line.coords
        for side in [-1,1]:
            nx,nz=side*(w-z)/line.length,side*(x-u)/line.length
            for j in range(max(1,int(line.length/3.15))):
                seed=stable('prop',x,z,j,side)
                if seed%10<3:continue
                t=(j+.5)/max(1,int(line.length/3.15))
                for offset in [1.27,1.75,2.7,3.6]:
                    a=x+(u-x)*t-nx*(r+offset);b=z+(w-z)*t-nz*(r+offset)
                    h=ground(a,b)
                    if h is None:continue
                    width=1.96+.8*(seed%31)/31
                    if reserve(rect(a,b,nx,nz,width+.1,-.835,.835)):
                        emit(a,b,'props',a,h,b,nx,nz,width,seed,d)
                        break
    # Paired cable drops and festival pennants hang between opposing
    # rooflines. Only use facing multi-storey walls, never a loose end.
    high=[r for p in sites.values() for r in p['fronts'] if r[8]>6.8]
    links=[]
    for a in high:
        x,h,z,nx,nz=a[:5]
        if any(math.dist((x,z),m)<27 for m in links): continue
        for b in sorted(high,key=lambda q:math.hypot(q[0]-x,q[2]-z)):
            u,j,w,v,t=b[:5]
            dx,dz=u-x,w-z
            gap=math.hypot(dx,dz)
            if not 7<gap<24 or dx*nx+dz*nz<gap*.92 or dx*v+dz*t>-gap*.9 or abs(h-j)>.85: continue
            if not len(asphalt.query(LineString([(x,z),(u,w)]),'intersects')):continue
            links.extend([(x,z),(u,w)])
            y=max(h,j)+6.8
            emit(x,z,'wires',x,y,z,u,w,a[6]);break
    # Keep neighbouring shops distinct, including neighbours in a different
    # tile. Assign a trade once for the block, independent of load order.
    trades=[[0,1,2,3,6,7,8,9,10,11],[2,3,4,5,6,7,8,9,2,4]]
    assigned=[]
    for row in sorted((r for p in sites.values() for r in p['fronts']),key=lambda r:r[6]):
        x,_,z,_,_,_,seed,d=row[:8]
        near={t for a,b,t in assigned if (a-x)**2+(b-z)**2<14**2}
        choices=[t for t in trades[d] if t not in near] or trades[d]
        kind=choices[seed%len(choices)]
        row.append(kind)
        assigned.append((x,z,kind))
    counts=Counter()
    for key,part in sorted(sites.items()):
        assert key in m['tiles']
        count={k:len(rows) for k,rows in part.items()}
        counts.update(count)
        print(key,count)
    print(counts,'stalls',sum(r[10] for p in sites.values() for r in p['fronts']))
    OUTPUT.write_text(json.dumps(dict(revision=m['roadGraphSha256'],tiles=sites),separators=(',',':'))+'\n',encoding='utf8')
if __name__=='__main__':
    compile_plan()

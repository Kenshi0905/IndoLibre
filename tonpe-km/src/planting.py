# SPDX-License-Identifier: AGPL-3.0-or-later
"""Snap verge trees and understory to the same triangles that get rendered."""
import numpy as np,json,math,random
from shapely import Polygon,LineString,STRtree,Point
from pathlib import Path
from collections import defaultdict,Counter
from PIL import Image
A=Path(__file__).resolve().parents[1]/'assets'
spec=json.loads((A/'context.json').read_bytes())
sites=json.loads((A.parent/'sites.json').read_bytes())
R=random.Random(227541)
blocks=[];path=LineString([(x,z) for x,y,z,*_ in sites['path']])
tri=defaultdict(list)
source=np.fromfile(A/'context.bin',dtype='<f4').reshape(-1,3,5)
for l in spec['layers']:
    part=source[:l['triangles'],:,:3].copy()
    source=source[len(part):]
    part[:,:,0]-=5700
    part[:,:,1]=-1600-part[:,:,1]
    k=l['name']
    if k in ['Sidewalk','Track_Surface_Road_100','Land_residential','Terrain']:
        tri[k].extend([(Polygon(t[:,:2]),t.tolist()) for t in part])
    if k.startswith(('Facade_','Building_Plinth','Prop_PowerPole')) or k.endswith('_Steel'):
        blocks.extend([LineString(t[:,:2]) for t in part])
for row in sites['fronts']+sites['homes']+sites['props']:
    x,y,z,nx,nz,w,*etc=row
    d=.65 if len(row)<10 else row[9]
    blocks.append(LineString([(x+nx*d+a*nz*w*.5,z+nz*d-a*nx*w*.5) for a in [-1,1]]))
block=STRtree(blocks)
indices={k:STRtree([v[0] for v in a]) for k,a in tri.items()}
def level(p,kind):
    heights=[]
    for i in indices[kind].query(p,predicate='intersects'):
        (x,z,y),(a,b,c),(d,e,f)=tri[kind][i][1]
        det=(a-x)*(e-z)-(b-z)*(d-x)
        if abs(det)<1e-6:continue
        heights.append(y+((p.x-x)*(e-z)-(p.y-z)*(d-x))*(c-y)/det+((p.y-z)*(a-x)-(p.x-x)*(b-z))*(f-y)/det)
    return max(heights,default=None)
rows=[]
trees=sites['trees']+spec['vegetation']
def plant(s,d,kind,r,h,space):
    p=path.interpolate(s)
    a=path.interpolate(s+.2)
    p=Point(p.x+(a.y-p.y)*5*d,p.y-(a.x-p.x)*5*d)
    if any((p.x-x)**2+(p.y-z)**2<space**2 for x,y,z,*_ in trees+rows):return
    if len(block.query(p,predicate='dwithin',distance=.85 if kind=='canopy' else .32)):return
    if level(p,'Track_Surface_Road_100')!=None:return
    y=level(p,'Sidewalk') if abs(d)<6 else level(p,'Land_residential')
    if y==None and abs(d)>6:y=level(p,'Terrain')
    if y==None:return
    rows.append([round(p.x,4),round(y,4),round(p.y,4),round(h,3),round(r,3),kind,340000+len(rows)])
for side in [-1,1]:
    s=325+R.uniform(0,5)
    while s<1080:
        s+=R.uniform(4,10)
        if side>0 and 818<s<945:continue
        if side<0 and 628<s<644:continue
        plant(s,side*R.uniform(4.17,4.89),'canopy',R.uniform(3.15,5.16),R.uniform(9.8,14.9),R.uniform(6.2,10.9))
    # Group in clumps. Keep gaps between thickets.
    for i in range(62):
        s=R.uniform(38,329)
        d=R.uniform(6.4,28)
        for j in range(R.randrange(2,6)):
            plant(s+R.uniform(-1.6,1.6),side*(d+R.uniform(-1,1)),'shrub',R.uniform(.42,1.22),R.uniform(.48,1.65),.68)
print('supplemental',Counter(row[5] for row in rows))
(A/'verge.json').write_text(json.dumps(rows,separators=(',',':')))
# Store baked contact and mid-distance canopy shade in metre-based coordinates.
# Fog and sunlight still respond at runtime. Soft contact is time independent.
H,W=4096,512
image=np.zeros((H,W,3),np.float32)
def stamp(s,d,rad,amount,ch):
    a,b=s*H/1152,(d/96+.5)*W
    u,v=rad*H/1152,rad*W/96
    i,j=max(0,int(a-u)),max(0,int(b-v))
    y,x=min(H,int(a+u)+1),min(W,int(b+v)+1)
    if i>=y or j>=x:return
    m,n=np.mgrid[i:y,j:x]
    q=np.maximum(0,1.-((m-a)/u)**2-((n-b)/v)**2)
    image[i:y,j:x,ch]+=q**2*amount
for x,y,z,h,r,k,_ in rows+trees:
    s=(-5195.793-x)*.93049+(-1421.473-z)*.36632
    d=(x+5195.793)*(-.36632)+(z+1421.473)*.93049
    stamp(s,d,max(1.1,r*.42),1.23,0)
    if k=='shrub':continue
    stamp(s,d,r*1.44,.45,1)
    for i in range(26):
        ang=R.random()*math.tau
        radius=r*R.random()
        stamp(s+radius*math.cos(ang),d+radius*math.sin(ang)-min(h*.37,5.1),R.uniform(.76,r*.56),R.uniform(.19,.94),2)
for x,y,z,nx,nz,w,seed,sector,h,depth,*_ in sites['fronts']+sites['homes']:
    for i in range(int(w)+1):
        a=i-w*.5
        u=x+a*nz+nx*depth
        v=z-a*nx+nz*depth
        s=(-5195.793-u)*.93049+(-1421.473-v)*.36632
        d=(u+5195.793)*(-.36632)+(v+1421.473)*.93049
        stamp(s,d,2.7,.31,0)
        stamp(s,d,5,.17,1)
Image.fromarray((np.clip(image,0,1)*255).astype('uint8')).save(A/'shade.webp',quality=92)

# Low lots next to a bridge-like road grade need a shoulder. Clip each
# terrace to the surveyed side streets before converting to Blender faces.
from shapely import union_all,constrained_delaunay_triangles
streets=union_all([p for p,t in tri['Track_Surface_Road_100']]).buffer(.18)
shoulders=[]
for s in range(338,1085,3):
    for d in [-1,1]:
        def pt(q,l):
            p=path.interpolate(q);a=path.interpolate(q+.2)
            return p.x+(a.y-p.y)*5*d*l,p.y-(a.x-p.x)*5*d*l
        def height(p):
            x,z=p
            k=path.project(Point(p));a=path.interpolate(k)
            road=level(a,'Track_Surface_Road_100')
            if road is None:road=min(sites['path'],key=lambda t:math.dist([t[0],t[2]],[a.x,a.y]))[1]
            w=math.dist(p,(a.x,a.y))
            return round(road+.046-max(0,w-5)*.016-max(0,w-13.5)*.89,4)
        for l,r in [(4.86,7.2),(7.2,10.5),(10.5,13.5),(13.5,17.9)]:
            section=Polygon([pt(s,l),pt(s+3,l),pt(s+3,r),pt(s,r)]).difference(streets)
            for face in constrained_delaunay_triangles(section).geoms:
                if face.area<.001:continue
                xyz=[(round(x,4),height((x,z)),round(z,4)) for x,z in list(face.exterior.coords)[:3]]
                shoulders.append([s,d,l,xyz])
(A/'shoulder.json').write_text(json.dumps(shoulders,separators=(',',':')))
print('setback fill',len(shoulders))

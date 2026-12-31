# SPDX-License-Identifier: AGPL-3.0-or-later
"""Woodland between the sector grid and the river road in Markat Nagar."""
import math
import random

import shapely as shp
from shapely import Point, LineString, Polygon, box

if __package__:
    from .market_layout import stable
else:
    from market_layout import stable

WOODS = {'466640805','466640806'}
TONPE = '90613690'
# The narrower band on the east side follows the two mapped woods. The
# southern stand is mostly absent from the OSM polygons. Use the same
# centre-sampled WorldCover lattice as placement.py for the missing parts.
BELT = Polygon([(-5940,-1630),(-5510,-1650),(-5190,-1640),(-5070,-1610),
                (-5000,-1770),(-4930,-1740),(-4950,-1540),(-4560,-1430),
                (-4660,-1280),(-5170,-1380),(-5260,-1100),(-5960,-1290)])
VERGE = box(-5479,-1550,-5209,-1400)

def plant(cover,woods,roads,existing,clear,occupy,ground,add):
    step=cover['step']
    cells=[]
    for j in range(math.floor((-1780-cover['z'])/step),math.ceil((-1090-cover['z'])/step)+1):
        for i in range(math.floor((-5950-cover['x'])/step),math.ceil((-4550-cover['x'])/step)+1):
            if cover['classes'][j*cover['cols']+i]!=10:continue
            x,z=cover['x']+i*step,cover['z']+j*step
            cells.append(box(x-step/2,z-step/2,x+step/2,z+step/2))
    mask=shp.union_all([shp.union_all(cells).intersection(BELT),*woods])
    shp.prepare(mask)
    # On the narrower eastern end of Dr Tonpe Road a fence sits behind
    # a row of spreading trees. Break the wire at intersections/entrances.
    rails=[]
    for line,r,way,*_ in roads:
        if way!=TONPE or not VERGE.intersects(line):continue
        (x,z),(u,w)=line.coords
        n=max(1,round(line.length/3.85))
        for side in [1,-1]:
            dx,dz=(w-z)*side/line.length,(x-u)*side/line.length
            for i in range(n):
                def pt(t,d):
                    return Point(x+(u-x)*t+dx*(r+d),z+(w-z)*t+dz*(r+d))
                if not mask.intersects(pt((i+.5)/n,9)):continue
                a,b=pt(i/n,2.5),pt((i+1)/n,2.5)
                strip=LineString([a,b]).buffer(.2,quad_segs=2)
                if not clear(strip):continue
                y,h=ground(a.x,a.y),ground(b.x,b.y)
                if y is None or h is None or abs(y-h)>.29:continue
                add('fences',a.x,y,a.y,b.x,h,b.y,stable('post',x,z,i,side))
                rails.append(strip)
    for strip in rails:occupy(strip)
    # Alternate roadside trees with the ones already in the GLBs. Only
    # these high crowns can reach above a lane. Clear the entire trunk.
    points=[]
    grid={}
    def place(x,z,h,r,kind,seed):
        p=Point(x,z)
        if len(existing.query(p,'dwithin',4.2 if kind=='canopy' else 5.3)):return
        i,j=math.floor(x/6),math.floor(z/6)
        if any((x-a)**2+(z-b)**2<5.6**2 for u in range(i-1,i+2)
               for v in range(j-1,j+2) for a,b in grid.get((u,v),())):return
        disk=p.buffer(.72 if kind=='canopy' else r+.15,quad_segs=5)
        if not clear(disk):return
        y=ground(x,z)
        if y is None:return
        add('trees',x,y,z,round(h,2),round(r,2),kind,seed)
        points.append((x,z))
        grid.setdefault((i,j),[]).append((x,z))
        occupy(p.buffer(.72,quad_segs=3))
    for line,r,way,*_ in roads:
        if way!=TONPE or not VERGE.contains(line.centroid) or line.length<5:continue
        (x,z),(u,w)=line.coords
        for side in [1,-1]:
            dx,dz=(w-z)*side/line.length,(x-u)*side/line.length
            a,b=(x+u)/2+dx*(r+1.24),(z+w)/2+dz*(r+1.24)
            if not mask.dwithin(Point(a,b),6):continue
            seed=stable('arch',x,z,side)
            rng=random.Random(seed)
            place(a,b,rng.uniform(11.8,15.2),rng.uniform(5.55,7.12),'canopy',seed)
    # A staggered grid reproduces the planted rows. Jitter and different
    # height classes loosen the silhouette, especially at the river edge.
    spacing=7.32
    for j in range(110):
        for i in range(194):
            seed=stable('tonpe',i,j)
            rng=random.Random(seed)
            x=round(-5950+spacing*(i+.5*(j%2))+rng.uniform(-.76,.76),2)
            z=round(-1780+spacing*math.sqrt(.75)*j+rng.uniform(-.76,.76),2)
            if not mask.contains(Point(x,z)):continue
            h=rng.uniform(7.2,10.6) if seed%6==0 else rng.uniform(11.3,16.2)
            place(x,z,h,rng.uniform(4.1,4.92),'tree',seed)
    # The forest is reserved before any normal street activity is planned.
    return mask,points

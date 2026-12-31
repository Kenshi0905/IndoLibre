# SPDX-License-Identifier: AGPL-3.0-or-later
"""Relate static foundations to the road spline. Use the kerb as the datum."""
import math,bisect
def align(sites):
    path=sites['path']
    station=[0]
    for a,c in zip(path,path[1:]):
        station.append(station[-1]+math.hypot(a[0]-c[0],a[2]-c[2]))
    def project(x,z):
        s=(-5195.793-x)*.930489522+(-1421.473-z)*.366318509
        j=bisect.bisect(station,s)
        a,c=path[j-1],path[j]
        f=(s-station[j-1])/(station[j]-station[j-1])
        dx,dz=x-a[0],z-a[2]
        return a[1]+(c[1]-a[1])*f+.103,-.36632*dx+.93049*dz
    original={}
    for r in sites['homes']+sites['fronts']:
        height,d=project(r[0],r[2])
        original[r[6]]=r[1]
        # A gently raised sill leaves room for a monsoon drain.
        r[1]=max(r[1],height+.038)
    def apron(b):
        row=b.row
        x,y,z,nx,nz,width,seed,zone,roof,reach=row[:10]
        h=y-original[seed]
        kiosk=len(row)>10 and row[10]
        r=b.R
        w=width-.108
        if not kiosk and h>.09:
            # Close the exposed rooftop and both building returns after lifting
            # the facade. The original survey still supplies the back walls.
            l=min(4.5,w*.73)
            depth=roof+h+.11
            b.box(0,roof-.5*depth-.047,-l*.5,w-.08,depth,l,r.choice(('C7B4A3','D2CEB9','C6BDA6','E9DECF')))
            b.box(0,roof-.065,-l*.5,w-.035,.14,l,'DED6C7')
            if l>2.64 and roof>5.1:
                for j in range(1,int(roof/3.03)):
                    for k in (-1,1):
                        end=k*(w*.5-.033)
                        sill=j*3.07+.66
                        b.face([(end,sill,-2.58),(end,sill,-1.07),(end,sill+1.78,-1.07),(end,sill+1.78,-2.58)],'ABC1CE','glass')
                        b.box(end,sill+1.82,-1.825,.52,.089,1.76,'CDC0B4')
                        b.box(end,sill+.868,-1.825,.071,1.77,.044,'64594B')
            if h>1.3:
                for side in (-1,1):
                    b.box(side*(w*.5-.11),roof+.109,-l*.5,.116,.254,l,'CEBDA1')
        start=-1.67 if kiosk else .015
        b.box(0,-h*.5-.205,(reach+start)*.5,w,h+.395,reach-start,'988C78')
        n=nx*(-.36632)+nz*.93049
        if abs(n)<.76:return
        def edge(t):
            pp,d=project(x+t*nz,z-t*nx)
            return max(start+.16,(math.copysign(5.025,d)-d)/n)
        # Do not extend plinths into intersections. The sidewalk stays
        # unobstructed and existing physics, section slopes and lanes are retained.
        if min(edge(-w/2),edge(w/2))<reach+.1:return
        tile=r.choice(('tiles','stone','concrete','cream')) if seed!=130071 else 'tiles'
        tint=r.choice(('D4BFAA','E2DAC6','C6BFB3','CBBDAF','CDACA2'))
        def surface(t,f):
            length=edge(t)
            d=reach+(length-reach)*f
            target,_=project(x+t*nz+nx*length,z-t*nx+nz*length)
            return (t,-.012*(1-f)+(target-y+.004)*f,d)
        pieces=max(1,math.ceil(w/3.15))
        for i in range(pieces):
            a,c=w*(i/pieces-.5),w*((i+1)/pieces-.5)
            A,C,D,E=surface(a,0),surface(c,0),surface(a,1),surface(c,1)
            b.face([D,E,C,A],tint,tile)
            for q,t in ((A,D),(C,E),(D,E)):
                b.face([q,t,(t[0],-h-.54,t[2]),(q[0],-h-.54,q[2])],'837767','concrete')
        if seed%3 and min(edge(-w/2),edge(w/2))>reach+1.01:
            for side in [-1,1]:
                if r.random()<.45:continue
                t,dy,d=surface(side*(w/2-.42),.19)
                b.plant(t,dy,d,1.49)
        if seed==130071:
            for j in range(14):
                for i in range(6):
                    a,c=(j/14-.5)*w,((j+1)/14-.5)*w
                    def raised(t,l):
                        xx,yy,zz=surface(t,l/6)
                        return xx,yy+.021,zz
                    b.face([raised(a,i+1),raised(c,i+1),raised(c,i),raised(a,i)],'F9E5BF' if (i+j)%2 else 'CA8477','concrete')
    return apron
def verges(B,path):
    # Each triangle is clipped against actual road polygons upstream.
    from pathlib import Path
    import json,random
    data=json.loads((Path(__file__).resolve().parents[1]/'assets/shoulder.json').read_bytes())
    batches={}
    for s,d,l,xyz in data:
        i=int(s//85)
        if i not in batches:
            x,y,z=xyz[0]
            batches[i]=B([x,-30,z-100,0,1,0,3517900+i])
        b=batches[i]
        pts=[(x-b.X,y-b.Y,z-b.Z) for x,y,z in xyz]
        a,c,e=pts
        if (c[0]-a[0])*(e[2]-a[2])>(c[2]-a[2])*(e[0]-a[0]):pts.reverse()
        rng=random.Random(int(s//12)*d)
        col=rng.choice(('BAAB91','C4B79F','B9A98C','B6A489','AA9478'))
        # UVs follow the common strip basis on both triangles.
        b.face(pts,col,gain=.92)
        u,v,w,h=b.uv_of('concrete')
        for j,(x,yy,z) in enumerate(pts):
            x+=b.X;z+=b.Z
            t=((-5195.793-x)*.93049+(-1421.473-z)*.36632-s)/3
            side=(abs((x+5195.793)*(-.36632)+(z+1421.473)*.93049-.001405*max(0,s-813))-l)/4.95
            b.U[-6+2*j]=u+w*min(1,max(0,t))
            b.U[-5+2*j]=v+h*min(1,max(0,side))
    for i,b in batches.items():b.finish('Sandy verge '+str(i))

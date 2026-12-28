"""Near-LOD civic details. Preserve the mapped roof, walls and collider."""
from collections import defaultdict
import math
if __package__:
    from . import placement, projection
else:
    import placement, projection


def prepare(graph,prepared,site):
    x,_,z = projection.project(20.4698917,85.866539)
    out=defaultdict(list)
    for f in prepared:
        if f["kind"]!="building":
            continue
        host=str(f["id"])
        if host=="489714138":
            name,source="Chandi","way/489714138"
        elif host=="749341557":
            name,source="Badambadi","way/335855183"
        elif host=="ms:123311030:84656" and placement.disk_relation(f["points"],x,z,3)>=0:
            name,source="Netaji","20.4698917,85.866539"
        else:
            continue
        pts=f["points"]
        base=min(p[1] for p in pts)
        item=dict(name=name,host=host,source=source,base=base,height=f["height"],walls=[])
        f["_civic"]=name
        for i,(u,_,v) in enumerate(pts):
            a,_,b=pts[i-1]
            length=math.hypot(u-a,v-b)
            nx,nz=(b-v)/length,(u-a)/length
            if length<12 or (name=="Chandi" and nx<.85):
                continue
            count=max(1,int(length/(5.8 if name=="Badambadi" else 3.8)))
            step=length/count
            for j in range(count):
                px,pz=a+nz*step*(j+.5),b-nx*step*(j+.5)
                r=math.hypot(step/8,.3)+.03
                pads=[(px+.28*nx+nz*k*step/8,pz+.28*nz-nx*k*step/8,r) for k in (-3,-1,1,3)]
                if all(site.clear_disk(*p) and site.clear_zones(*p,ignore=f) and site.vacant(*p) for p in pads):
                    item["walls"].append((px,pz,nx,nz,step*.49))
        if name=="Chandi":
            if placement.contains_disk(f,-2122,-1655,6) and site.clear_disk(-2122,-1655,6):
                item["spire"]=(-2122,-1655)
        a,b,c,d=placement.bounds(pts)
        for i in range(math.floor((a-1)/500),math.floor((c+1)/500)+1):
            for j in range(math.floor((b-1)/500),math.floor((d+1)/500)+1):
                out[i,j].append(item)
    return out


def emit(batch,items,lod):
    if lod or batch.physics:
        return
    for item in items:
        name=item["name"]
        base,H=item["base"],item["height"]
        palette={"Netaji":((.87,.82,.68),(.065,.15,.112),(.55,.36,.17)),
                 "Chandi":((.49,.16,.074),(.19,.046,.025),(.97,.57,.08)),
                 "Badambadi":((.72,.73,.70),(.046,.094,.14),(.025,.29,.42))}[name]
        def face(c,poly):
            batch.face("Landmark_"+name+"_"+str(c),poly,palette[c])
        for x,z,nx,nz,w in item["walls"]:
            def p(s,y,d):
                return x+nz*s+nx*d,base+y,z-nx*s+nz*d
            def panel(c,l,r,y,h,d):
                face(c,[p(l,y,d),p(r,y,d),p(r,h,d),p(l,h,d)])
            panel(0,-w,w,.32,H+.38,.038)
            panel(2,-w,w,H-.16,H+.16,.085)
            if name=="Badambadi":
                panel(1,-.91*w,.91*w,.4,H*.68,.064)
                panel(2,-w,w,H*.67,H*.79,.091)
                for a in (-.45,0,.45):
                    panel(0,w*a-.05,w*a+.05,.4,H*.68,.09)
                face(0,[p(-w,H*.68,.08),p(w,H*.68,.08),p(w,H*.65,.55),p(-w,H*.65,.55)])
                panel(2,-w,w,H*.65-.16,H*.65,.55)
                continue
            floors=2 if name=="Netaji" else 1
            for floor in range(floors):
                low=H*floor/floors
                high=low+H/floors
                radius=.73*w
                spring=high-radius-.62
                panel(1,-radius,radius,low+.54,spring,.071)
                for j in range(10):
                    def arc(k,r):
                        return p(r*math.cos(k*math.pi/10),spring+r*math.sin(k*math.pi/10),.071)
                    face(1,[p(0,spring,.071),arc(j,radius),arc(j+1,radius)])
                    face(2,[arc(j,radius),arc(j+1,radius),arc(j+1,radius+.14),arc(j,radius+.14)])
                panel(2,-w,w,low+.33,low+.54,.15)
                for s in (-.84,.84):
                    panel(0,w*s-.12,w*s+.12,low+.54,spring,.21)
                    panel(2,w*s-.18,w*s+.18,spring-.17,spring,.24)
                if floor:
                    panel(0,-w,w,low+1.4,low+1.5,.22)
                    for k in range(-5,6):
                        s=k*radius/6
                        panel(0,s-.037,s+.037,low+.54,low+1.4,.16)
        if "spire" in item:
            x,z=item["spire"]
            prev=None
            for r,h,c in ((5.4,0,0),(5.4,1,0),(4.6,1.35,2),(4,4,0),(3.5,6,0),
                          (2.6,8,0),(1.45,9,0),(2,9.42,2),(1.85,9.85,2),(.65,10,0),
                          (.87,10.68,2),(.08,12,2)):
                ring=[(x+r*math.sin(i*math.pi/10),base+H+h,z+r*math.cos(i*math.pi/10)) for i in range(20)]
                if prev:
                    for i,q in enumerate(ring):
                        face(c,[prev[i-1],prev[i],q,ring[i-1]])
                prev=ring
            face(2,prev)

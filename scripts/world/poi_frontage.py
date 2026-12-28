"""Physical POI displays in the near tile. Keep source and display positions separate."""
from collections import defaultdict
import math

if __package__:
    from . import placement
else:
    import placement


TILE = 500
MESH = "Mapped_POI"
KEYS = ("shop", "amenity", "office", "craft", "tourism", "historic")


def _identity(tags):
    key = next(k for k in KEYS if tags.get(k))
    value = tags[key]
    category = "ATM" if value=="atm" else (key if value in ("yes","no") else value).replace("_"," ").title()
    label = next((tags[k].strip() for k in ("name","name:en","brand","operator")
                  if tags.get(k,"").strip()), category)
    retail = key in ("shop","craft","office") or value in (
        "bank","bar","cafe","cinema","clinic","dentist","doctors","fast_food",
        "ice_cream","pharmacy","pub","restaurant","veterinary","post_office")
    return label,category,retail


def _street(site,x,z,facing=None):
    """Direction, distance and approach elevation of a nearby public street."""
    for radius in (32,100,240):
        best = None
        for s,_,_ in site.ribbons.query(placement.square(x,z,radius)):
            if not hasattr(s,"edge") or any(s.edge.get(k) for k in ("tunnel","bridge","layer")):
                continue
            nx,nz = s.norm
            t = min(1,max(0,((x-s.a[0])*nz-(z-s.a[2])*nx)/s.length))
            u,y,v = s.point(t,0)
            d = math.hypot(u-x,v-z)
            if d < .01 or (facing and facing[0]*(u-x)+facing[1]*(v-z)<.52*d):
                continue
            if best is None or d-s.r < best[0]:
                best = (d-s.r,(u-x)/d,(v-z)/d,y)
        if best:
            return best
    return (300.,0.,1.,None)


def _host(poi,by_id,site):
    # A way may be concave with its centroid outside the actual building.
    f = by_id.get(poi["id"])
    if f:
        return f
    x,_,z = poi["point"]
    for f in site.zones.query((x,z,x,z)):
        if (f["kind"]=="building" and f.get("buildingType")!="roof"
                and placement.contains_disk(f,x,z,0)):
            return f


def _inside(x,z,nx,nz,half,back,front):
    # Keep the entire display, including lettering, in one tile. An owner
    # on the seam could otherwise lose the outward face to GLB clipping.
    for t in (-half,half):
        for d in (back,front):
            if ((x+t*nz+d*nx)//TILE != x//TILE or (z-t*nx+d*nz)//TILE != z//TILE):
                return False
    return True


def _wall(f,poi,site):
    # The general architecture pass may already own a checked frontage.
    # Prefer it and use its reservation rather than covering a second doorway.
    if "_front" in f:
        x,z,nx,nz,half,_,_,entry = f["_front"]
        if _inside(x,z,nx,nz,half,0,.9):
            yield x,z,nx,nz,half,.9,entry
    px,_,pz = poi["point"]
    choices = []
    for i,(x,_,z) in enumerate(f["points"]):
        u,_,v = f["points"][i-1]
        length = math.hypot(x-u,z-v)
        if length < 1.65:
            continue
        nx,nz = (v-z)/length,(x-u)/length
        half = min(2.35,length/2-.095)
        # Long blocks can carry multiple businesses, including identical
        # POI coordinates. Give each its own non-overlapping wall section.
        nearest = max(half+.08,min(length-half-.08,(px-u)*nz-(pz-v)*nx))
        for offset in dict.fromkeys((nearest,length/2,half+.08,length-half-.08)):
            a,b = u+nz*offset,v-nx*offset
            gap,_,_,road = _street(site,a,b,(nx,nz))
            score = gap+.34*math.hypot(a-px,b-pz)
            choices.append((score,a,b,nx,nz,half,road))
    for _,x,z,nx,nz,half,road in sorted(choices,key=lambda r:r[0]):
        for width,depth in ((half,.86),(min(half,1.35),.39),(min(half,.86),.21)):
            if not _inside(x,z,nx,nz,width,0,depth):
                continue
            # Four disks cover every corner of the awning and its sign.
            radius = math.hypot(width/4,depth/2)+.02
            pads = [(x+nx*depth/2+nz*t,z+nz*depth/2-nx*t,radius)
                    for t in (width*k/4 for k in (-3,-1,1,3))]
            if all(site.clear_disk(*p) and site.vacant(*p) and
                   site.clear_zones(*p,ignore=f) for p in pads):
                for pad in pads:
                    site.reserve(*pad)
                yield x,z,nx,nz,width,depth,None if road is None else road+.12
                return


def _open_site(site,px,pz,retail):
    """Try the exact node first, then progressively smaller nearby displays.

    In the middle of a lane, a river or a co-located cluster, preserve the
    surveyed point and put the physical marker on the closest clear ground.
    """
    for distance in (*range(0,13),*range(14,42,2),*range(45,161,5)):
        n = 1 if not distance else min(64,math.ceil(5*distance))
        sizes = [(1.44,.98),(.92,.74)] if retail else [(1.29,.12)]
        if retail and distance>=5:
            sizes.append((.72,.55))
        if not retail:
            sizes.append((.79,.105))
        for half,depth in sizes:
            radius = math.hypot(half,depth)+.03
            for i in range(n):
                angle = math.tau*i/n
                x,z = px+distance*math.sin(angle),pz+distance*math.cos(angle)
                if not (site.clear_disk(x,z,radius) and site.vacant(x,z,radius)
                        and site.clear_zones(x,z,radius,exclude_pitch=True)):
                    continue
                _,nx,nz,_ = _street(site,x,z)
                if not _inside(x,z,nx,nz,half,-depth,depth):
                    continue
                site.reserve(x,z,radius)
                return x,z,nx,nz,half,depth
    raise ValueError(f"No safe POI location near {px}, {pz}")


def prepare(graph,site,prepared,stats=None):
    """One source record per entity, independent of GLB mesh group order."""
    bins = defaultdict(list)
    if not graph.get("mappedPois"):
        return bins
    by_id = {}
    for f in prepared:
        if f["kind"]!="building" or f.get("buildingType")=="roof":
            continue
        key = str(f["id"])
        if key.isdigit():
            key = "way/"+key
        by_id[key] = f
    seen = set()
    for poi in sorted(graph["mappedPois"],key=lambda p:p["id"]):
        key,tags = poi["id"],poi["tags"]
        if key in seen:
            raise ValueError(f"Duplicated mapped POI {key}")
        seen.add(key)
        px,py,pz = poi["point"]
        label,category,retail = _identity(tags)
        item = dict(poi,label=label,category=category,retail=retail)
        f = _host(poi,by_id,site)
        wall = next(_wall(f,poi,site),None) if f else None
        if f:
            # Retain all source data. Suppress the generic display on the
            # prepared copy only when the building hosts a real POI.
            old = f.pop("_front",None)
            f.pop("_sign",None)
            f.pop("streetStudy",None)
            if stats is not None and old:
                stats["shopfronts"] -= int(old[5])
                stats["fictionalSigns"] -= int(old[5])
                stats["entrances"] -= int(not old[5])
                stats["balconies"] -= int(old[6])
        if wall:
            x,z,nx,nz,half,depth,entry = wall
            base = min(v[1] for v in f["points"])
            item.update(mode="frontage",host=str(f["id"]),roof=base+f["height"],entry=entry)
        else:
            x,z,nx,nz,half,depth = _open_site(site,px,pz,retail)
            base = py
            item["mode"] = "kiosk" if depth>.2 else "sign"
        item.update(anchor=[x,base,z],normal=[nx,nz],width=2*half,depth=depth,
                    offsetM=round(math.hypot(x-px,z-pz),3))
        bins[math.floor(x/TILE),math.floor(z/TILE)].append(item)
    return bins


def _geometry(batch,item,index,cols,rows):
    """A single atlas per tile contains the sign and eight paint swatches
    per POI. See paintPoiAtlas in storefronts.ts for the matching layout.
    """
    x,y,z = item["anchor"]
    nx,nz = item["normal"]
    half,depth = item["width"]/2,item["depth"]
    kiosk = item["mode"]=="kiosk"
    # Sample the graded terrain triangle under the actual prop, not its
    # original geocoding point or an undraped endpoint on another tile.
    ground = getattr(batch,"ground_height",lambda a,b:y)
    level = ground(x,z)
    samples = [ground(x+nz*t,z-nx*t) for t in (-half,half)]
    if item["mode"]=="frontage":
        if item["entry"] is not None and abs(level-item["entry"])<3.5:
            level = max(level,item["entry"])
        level = max(level,min(y,item["roof"]-2.85))
    item["anchor"]=[x,level,z]
    low = min(0,min(samples)-level)-.17
    dark,stone,glass,accent,cream,steel,timber,highlight = range(8)

    def face(points,paint):
        uv = ((4,76),(380,76),(380,4),(4,4)) if paint is None else [(paint*48+24,96)]*4
        poly = [(x+nz*t+nx*d,level+h,z-nx*t+nz*d,
                 (index%cols+u/384)/cols,(index//cols+v/112)/rows)
                for (t,h,d),(u,v) in zip(points,uv)]
        batch.face(MESH,poly,(1.,1.,1.),roughness=.73)

    def panel(a,b,bottom,top,d,paint):
        face(((a,bottom,d),(b,bottom,d),(b,top,d),(a,top,d)),paint)

    def box(a,b,bottom,top,back,front,paint):
        panel(a,b,bottom,top,front,paint)
        panel(b,a,bottom,top,back,paint)
        for s in (a,b):
            face(((s,bottom,back),(s,bottom,front),(s,top,front),(s,top,back)),paint)
        face(((a,top,front),(b,top,front),(b,top,back),(a,top,back)),paint)

    if item["mode"]=="sign":
        # A two-sided wayfinding board for a campus, monument or service.
        panel(-half,half,1.41,2.24,depth,None)
        panel(half,-half,1.41,2.24,-depth,None)
        box(-half,half,1.36,2.29,-depth+.015,depth-.015,dark)
        for t in (-half*.68,half*.68):
            box(t-.045,t+.045,low,1.36,-.047,.047,steel)
        return

    top = 2.96 if kiosk else max(1.68,min(3.12,item["roof"]-level-.04))
    trim = top-min(.72,top*.25)
    jamb = .075 if not kiosk else depth*.46
    board = jamb+.075
    panel(-half+.04,half-.04,trim,top,board,None)
    box(-half,half,trim-.045,top+.025,jamb-.02,board-.014,dark)
    if kiosk:
        box(-half,half,low,top+.04,-depth+.012,jamb-.05,stone)
        box(-half,half,top+.04,top+.14,-depth,depth,accent)
        panel(half-.04,-half+.04,trim,top,-depth,None)
    panel(-half,half,low,trim,jamb-.01,glass)
    panel(-half,half,low,.17,jamb,stone)
    for a in (-half,half-.076):
        panel(a,a+.076,.17,trim,jamb+.014,cream)
    if not item["retail"] and not kiosk:
        # Public offices and civic facilities have no shop shutter.
        for t in (-.42,0,.42):
            panel(t-.03,t+.03,.17,trim,jamb+.02,steel)
        panel(-half+.1,half-.1,.93,1.03,jamb+.034,highlight)
        return
    # A partly raised rolling shutter, two glass bays, cash counter and
    # striped shade. Shallow wall returns keep clear of narrow lanes.
    for i in range(4):
        h = trim-.046-i*.066
        panel(-half+.08,half-.08,h-.064,h,jamb+.021,steel if i%2 else dark)
    for t in (-half*.36,half*.36):
        panel(t-.025,t+.025,.17,trim-.31,jamb+.017,stone)
    for a,b in ((-half+.08,-half*.36-.025),(half*.36+.025,half-.08)):
        panel(a,b,.17,.86,jamb+.02,timber)
        panel(a,b,.86,.95,jamb+.04,cream)
        for i in range(3):
            s = a+(b-a)*i/3
            panel(s+.015,s+(b-a)*.29,.95,1.09+.048*i,jamb+.025,(accent,highlight,cream)[i])
    for i in range(7):
        a,b = -half+2*half*i/7,-half+2*half*(i+1)/7
        tint = cream if i%2 else accent
        face(((a,trim-.28,depth),(b,trim-.28,depth),
              (b,trim-.055,jamb+.032),(a,trim-.055,jamb+.032)),tint)
        panel(a,b,trim-.39,trim-.28,depth,tint)


def emit(batch,items,lod):
    if batch.physics or lod or not items:
        return
    cols = min(8,math.ceil(math.sqrt(len(items)/4)))
    rows = math.ceil(len(items)/cols)
    records = []
    for i,source in enumerate(items):
        item = dict(source)
        first = len(batch.groups[MESH][1])//3 if MESH in batch.groups else 0
        _geometry(batch,item,i,cols,rows)
        count = len(batch.groups[MESH][1])//3-first
        if count<2:
            raise ValueError(f"Missing sign geometry for {item['id']}")
        item.update(firstTriangle=first,triangleCount=count)
        records.append(item)
    batch.groups[MESH][4]["extras"] = dict(mappedPois=records,atlas=[cols,rows])

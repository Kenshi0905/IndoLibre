"""Render-only Cuttack detail, anchored to mapped geometry in world metres."""
from collections import Counter
import math
import zlib

if __package__:
    from . import placement, street_utilities
else:
    import placement, street_utilities


# Layer below the park and water skins (+35 mm), above the DEM. Different
# levels keep a smaller commercial lot visible inside a residential district.
LAND = {
    "residential": (.009, (.38, .34, .275)),
    "retail": (.014, (.41, .40, .365)),
    "industrial": (.016, (.29, .285, .27)),
    "commercial": (.018, (.405, .385, .32)),
    "urban": (.006, (.345,.314,.265)),
    "crop": (.006, (.22,.26,.082)),
    "barren": (.006, (.40,.30,.18)),
    "sand": (.022, (.58, .45, .25)),
    "beach": (.022, (.60, .49, .30)),
    "wetland": (.024, (.12, .19, .085)),
    "works": (.027, (.46,.325,.18)),
    "path": (.027, (.42, .35, .265)),
    "service": (.028, (.245, .236, .212)),
}


def mapped_land(graph):
    for group in ("urbanParcels", "exclusionZones"):
        for polygon in graph.get(group, ()):
            tags = polygon.get("tags", {})
            surface = tags.get("natural") or tags.get("landuse")
            if surface in LAND:
                yield dict(polygon, kind="land", cover=surface)


def local_paths(graph, site):
    """Show restricted access lanes and footpaths without enabling car routing."""
    for way in graph.get("nonDrivableWays", ()):
        tags = way["tags"]
        kind = tags.get("highway")
        elevated = way.get("bridge") or way.get("layer", 0) > 0
        radius = max(.25, way["width"] / 2)
        cover = "path" if kind in ("path","footway","cycleway","steps","pedestrian","track") else "service"
        if kind in ("construction","proposed"):
            cover = "works"
        pts = way["points"]
        if tags.get("area") == "yes":
            if len(pts) >= 3:
                patch = dict(way, kind="land", cover=cover, elevated=elevated)
                site.add_zone(patch)
                yield patch
            continue
        for i, (a, b) in enumerate(zip(pts, pts[1:])):
            dx, dz = b[0]-a[0], b[2]-a[2]
            length = math.hypot(dx, dz)
            if length < .02:
                continue
            def strip(r):
                u, v = r*dz/length, -r*dx/length
                return [(x+sign*u, y, z+sign*v) for (x,y,z),sign in ((a,-1),(a,1),(b,1),(b,-1))]
            patch = dict(id=f"access:{way['id']}:{i}", points=strip(radius), kind="land", cover=cover, way=way["way"], elevated=elevated)
            # Clearance applies on both sides of these background paths too.
            site.add_zone(dict(patch, points=strip(radius+1.5)))
            yield patch


def _use(f):
    tags = f.get("tags", {})
    if tags.get("shop") not in (None, "no", "vacant"):
        return "commercial"
    for value in (tags.get("amenity"), f.get("buildingType"), f.get("class"),
                  f.get("subtype"), tags.get("landuse")):
        if value in ("retail","commercial","restaurant","bank","cafe","pharmacy","marketplace",
                     "fast_food","supermarket","shop","mall"):
            return "commercial"
        if value in ("residential","house","apartments","detached","terrace","dwelling"):
            return "residential"
        if value in ("industrial","warehouse","shed","garage","service"):
            return "industrial"
        if value in ("hospital","clinic","healthcare","medical"):
            return "medical"
        if value in ("school","college","university","courthouse","government","public",
                     "public_building","office","education","civic","cinema","bus_station"):
            return "civic"
        if value in ("place_of_worship","mosque","church","temple","religious"):
            return "religious"
        if value in ("stadium","roof"):
            return value


def _street_face(f, site):
    """Find the outward-looking facade facing the closest at-grade public way.

    The tiler normalises the exterior to clockwise XZ winding. Check a disk
    enclosing the balcony, or a tighter row of disks on narrow verges.
    """
    pts = f["points"]
    choices = []
    for i, (x, _, z) in enumerate(pts):
        u, _, w = pts[i-1]
        length = math.hypot(x-u,z-w)
        if length < 3.1:
            continue
        nx, nz = (w-z)/length, (x-u)/length
        mx, mz = (x+u)/2, (z+w)/2
        for s, _, _ in site.ribbons.query(placement.square(mx,mz,22)):
            if not hasattr(s, "edge") or s.edge.get("layer",0) or s.edge.get("bridge") or s.edge.get("tunnel"):
                continue
            # Closest point on a finite segment, including the two endpoints.
            a, b = s.norm
            d = max(0., min(s.length, (mx-s.a[0])*b - (mz-s.a[2])*a))
            dx, dz = s.a[0]+b*d-mx, s.a[2]-a*d-mz
            distance = math.hypot(dx,dz)
            if distance > 22 or distance <= s.r or nx*dx+nz*dz < .72*distance:
                continue
            choices.append((distance-s.r, i, mx, mz, nx, nz, min(2., length/2-.23), s))
    if not choices:
        return None, None
    gap, _, x, z, nx, nz, half, seg = min(choices, key=lambda row: row[:2])
    if 2.7 < gap <= 17:
        for n in (1, 4):
            r = math.hypot(half/n,.56)+.025
            pads = [(x+.55*nx+s*nz,z+.55*nz-s*nx,r)
                    for s in (half*((2*i+1)/n-1) for i in range(n))]
            if all(site.clear_disk(*q) and site.clear_zones(*q,ignore=f)
                   and site.vacant(*q) for q in pads):
                return seg, (x,z,nx,nz,half,pads)
    return seg, None


_PREFIX = ("Aru", "Bela", "Chira", "Dha", "Eko", "Giri", "Hima", "Ira",
           "Kavi", "Luma", "Megh", "Nila", "Piba", "Ritu", "Suna", "Tara")
_ENDING = ("bani", "dipa", "giri", "jora", "kala", "laya", "mani", "navi",
           "pura", "rasa", "sara", "tara", "vani", "yana", "mira", "tala")
_TRADES = ("Textiles", "Footwear", "Electronics", "Stationery", "Books",
           "Jewellery", "Watches", "Sweets", "Tea House", "Garments")
_CATEGORIES = {
    "supermarket":"Mart", "mall":"Plaza", "books":"Books", "pharmacy":"Pharmacy",
    "laundry":"Laundry", "butcher":"Meats", "beauty":"Salon", "mobile_phone":"Mobiles",
    "convenience":"Stores", "jewelry":"Jewellery", "flour_mill":"Flour Mill",
    "diary_&_bakery":"Bakery", "tea":"Tea House", "money_lender":"Finance", "car":"Motors",
    "fashion_accessories":"Fashion", "musical_instrument":"Music", "restaurant":"Restaurant",
    "bank":"Bank", "cafe":"Cafe", "fast_food":"Snacks", "marketplace":"Market",
}


def fictional_sign(seed, tags, excluded):
    """Generate from a closed vocabulary. Never interpolate free-form OSM text."""
    category = tags.get("shop") or tags.get("amenity")
    trade = _CATEGORIES.get(category, "Stores" if category else _TRADES[(seed>>12)%len(_TRADES)])
    for i in range(256):
        key = (seed+i)%256
        label = _PREFIX[key//16]+_ENDING[key%16]+" "+trade
        if label.casefold() not in excluded:
            return label
    raise ValueError("Fictional retail name vocabulary exhausted")


class Architecture:
    """Visual classifications and fictional signs only. Preserve source features."""
    def __init__(self, graph, site):
        self.site = site
        self.areas, self.pois = placement.Spatial(128), placement.Spatial()
        self.stats = dict(appearance=Counter(), classificationBasis=Counter(), shopfronts=0,
                          balconies=0, fictionalSigns=0, entrances=0, colourTags=0)
        self.excluded = set()
        for group in ("features", "pointsOfInterest", "urbanParcels", "exclusionZones"):
            for f in graph.get(group, ()):
                tags = f.get("tags", {})
                for value in (f.get("name"),tags.get("name"),tags.get("name:en"),tags.get("brand")):
                    if value:
                        self.excluded.add(" ".join(value.casefold().split()))
        for group in ("features","exclusionZones","urbanParcels"):
            for f in graph.get(group, ()):
                if f["kind"] not in ("park","exclusion","parcel"):
                    continue
                name = f.get("name","").casefold()
                hero, use = None, _use(f)
                if name == "barabati stadium" and f.get("tags",{}).get("leisure") == "stadium":
                    hero, use = "Stadium", "stadium"
                elif name.startswith("ravenshaw university"):
                    hero, use = "Ravenshaw", "civic"
                elif name in ("orissa high court","odisha high court"):
                    hero, use = "HighCourt", "civic"
                elif name.startswith(("srirama chandra bhanja medical","scb medical","s.c.b. medical")):
                    hero, use = "SCB", "medical"
                if use:
                    a,b,c,d = box = placement.bounds(f["points"])
                    self.areas.add(box, (hero,use,(c-a)*(d-b),f))
        for poi in graph.get("pointsOfInterest", ()):
            # The centre of a campus polygon is not a surveyed storefront.
            if poi.get("locationType","node" if str(poi["id"]).startswith("n") else "") != "node":
                continue
            if use := _use(poi):
                x, _, z = poi["point"]
                self.pois.add((x,z,x,z), (use,x,z,poi))
        # Commercial strips are inferred from a mapped market street or
        # public launch corridor, never recorded as actual business POIs.
        self.bazaar = graph.get("landmarks",{}).get("buxi_bazaar")

    def style(self, f):
        a,b,c,d = box = placement.bounds(f["points"])
        x,z = (a+c)/2,(b+d)/2
        area = sum(abs((q[0]-p[0])*(r[2]-p[2]) - (q[2]-p[2])*(r[0]-p[0]))*.5
                   for p,q,r in f["_triangles"])
        if not placement.contains_disk(f,x,z,0):
            # Courtyards and concave outlines often contain no geometry at
            # the box centre. Use an interior point for the parcel join.
            tri = f["_triangles"][0]
            x,z = (sum(p[i] for p in tri)/3 for i in (0,2))
        parcels = sorted(self.areas.query((x,z,x,z)), key=lambda row: (not row[0], row[2]))
        parcel = None
        for hero, use, _, zone in parcels:
            if placement.contains_disk(zone,x,z,0):
                if hero:
                    f["_hero"] = hero
                parcel = use
                break
        name = f.get("name","").casefold()
        if "high court" in name and "museum" not in name and "association" not in name:
            f["_hero"], parcel = "HighCourt", "civic"
        use, why = _use(f), "buildingTags"
        if f.get("_hero") and use != "roof":
            use, why = parcel, "landmark"
        tenant = f
        if use in (None,"commercial","residential") and not f.get("_hero"):
            # Only a contained POI can supply a specific business category.
            candidates = sorted(self.pois.query(box),
                key=lambda a: (a[0] != "commercial", str(a[3]["id"])))
            for candidate, px, pz, poi in candidates:
                if use and candidate != "commercial":
                    continue
                if placement.contains_disk(f,px,pz,0):
                    use, why, tenant = candidate, "containedPoi", poi
                    break
        if not use and parcel and parcel != "residential":
            use, why = parcel, "landUse"
        front = seg = None
        if use in (None,"commercial","residential") and area >= 20 and f["height"] >= 3.2:
            seg, front = _street_face(f,self.site)
        if not use and seg:
            road = seg.edge.get("name","").casefold()
            near = math.hypot(x-self.bazaar["x"],z-self.bazaar["z"]) if self.bazaar else math.inf
            if (any(s in road for s in ("bazaar","bazar","link road","ranihat road",
                                        "bajrakabati road","kitab mahal road","dolamundai square"))
                    or (near < 320 and seg.edge.get("highway") in ("primary","secondary","tertiary"))
                    or (near < 140 and seg.edge.get("highway") == "residential")):
                use, why = "commercial", "streetContext"
            elif (parcel == "residential" and seg.edge.get("highway") in ("primary","secondary","tertiary")
                  and any(k=="commercial" and math.hypot(px-x,pz-z)<115
                          for k,px,pz,_ in self.pois.query(placement.square(x,z,115)))):
                # A mixed-use arterial within walking distance of a mapped
                # shop can have other shopfronts without moving that POI.
                use, why = "commercial", "retailCorridor"
        if not use and parcel:
            use, why = parcel, "landUse"
        if not use:
            use, why = ("residential" if 20 <= area <= 550 and f["height"] >= 3 else "generic"), "dimensions"
        seed = zlib.crc32(str(f["id"]).encode())
        styles = {"Ravenshaw":2, "SCB":1, "HighCourt":2, "Stadium":1}
        palette = {"commercial":(0,1,4), "residential":(0,1,2,3,4), "industrial":(4,),
                   "medical":(1,), "civic":(0,1,2), "stadium":(1,)}.get(use)
        colour = f.get("tags",{}).get("building:colour","").casefold()
        painted = {"cream":0,"beige":0,"yellow":0,"white":1,"ivory":1,"pink":2,
                   "orange":2,"red":2,"green":3,"blue":3,"grey":4,"gray":4}.get(colour)
        if painted is not None:
            f["_style"] = painted
            self.stats["colourTags"] += 1
        elif f.get("_hero"):
            f["_style"] = styles[f["_hero"]]
        elif palette:
            f["_style"] = palette[seed%len(palette)]
        self.stats["appearance"][use] += 1
        self.stats["classificationBasis"][why] += 1
        shop = use == "commercial"
        balcony = f["height"] >= 5.7 and (seed%3 != 0 or shop)
        if front and (shop or use=="residential" or balcony) and f.get("roofShape","flat") == "flat":
            x,z,nx,nz,half,pads = front
            for pad in pads:
                self.site.reserve(*pad)
            t = ((x-seg.a[0])*seg.norm[1]-(z-seg.a[2])*seg.norm[0])/seg.length
            entry = seg.point(max(0.,min(1.,t)),0)[1]+.12
            f["_front"] = (x,z,nx,nz,half,shop,balcony,entry)
            if shop:
                f["_sign"] = fictional_sign(seed,tenant.get("tags",{}),self.excluded)
                self.stats["fictionalSigns"] += 1
            else:
                self.stats["entrances"] += 1
            self.stats["shopfronts"] += int(shop)
            self.stats["balconies"] += int(balcony)


def frontage(batch, f, base, seed):
    x,z,nx,nz,half,shop,balcony,entry = f["_front"]
    # Follow raised pavements without projecting through the actual roof.
    base += min(max(0.,entry-base),max(0.,f["height"]-(5.1 if balcony else 3.16)))
    def p(side, depth, y):
        return x+nz*side+nx*depth, base+y, z-nx*side+nz*depth
    def panel(group, low, high, tint, left=-half, right=half, **opts):
        batch.face("Building_"+group, (p(left,*low),p(right,*low),p(right,*high),p(left,*high)), tint, **opts)
    stone,steel = (.68,.63,.51),(.115,.125,.14)
    def trim(a,b,y,h,d):
        panel("Balcony_Rail",(d,y),(d,h),steel,a,b,metallic=.4)
    if shop:
        # Rolling grille, inset display, transom, and two-tone fabric valance.
        roll = (.08,1.84,2.19,2.29)[(seed>>3)%4]
        panel("Shutter", (.035,roll),(.035,2.52),(.24,.27,.29),metallic=.42,roughness=.53)
        if roll > .1:
            panel("Shutter_Glass",(.04,.1),(.04,roll),(.025,.091,.115),roughness=.25,
                  emissive=(.35,.21,.083),material_extras={"nightEmissive":{"day":0,"night":1.2}})
            for j in range(1,4):
                s = (j-2)*half/2
                trim(s-.028,s+.028,.1,roll,.065)
            for y in (.32,1.5):
                trim(-half,half,y,y+.058,.066)
            trim(-half*.49,-half*.49+.06,.94,1.26,.09)
        for a in (-half,half-.09):
            panel("Balcony",(.09,.09),(.09,2.52),stone,a,a+.09)
        tint = ((.55,.052,.035),(.025,.235,.22),(.73,.34,.025),(.04,.12,.42))[seed%4]
        name = "Awning_"+str(seed%4)
        panel(name, (.01,2.53),(1.08,2.27),tint)
        panel(name, (1.08,2.12),(1.08,2.27),tint)
        if seed & 4:
            for i in range(1,8,2):
                a = -half+i*half/4
                panel("Sign_Trim",(.01,2.545),(1.08,2.285),(.87,.76,.52),a,a+half/4)
        panel("Sign_Trim",(.09,2.54),(.09,3.13),(.87,.76,.52))
        cx,cy,cz = p(0,.13,2.835)
        bx,_,bz = p(0,.09,2.835)
        if not batch.bounds or (batch.bounds[0]<=bx<batch.bounds[2] and batch.bounds[1]<=bz<batch.bounds[3]):
            # The backing panel owns the sign. At a seam its lettering can
            # project into a neighbouring tile with no backing mesh at all.
            extras = batch.groups["Building_Sign_Trim"][4].setdefault("extras",{})
            extras.setdefault("shopSigns",[]).append([cx,cy,cz,nx,nz,2*half-.12,f["_sign"]])
    else:
        # A setback door, short lintel and a projecting concrete rain hood.
        s = ((seed>>7)%3-1)*(half-.8)
        trim(s-.61,s+.61,.09,2.29,.04)
        panel("Balcony",(.07,2.26),(.07,2.42),stone,s-.72,s+.72)
        panel("Balcony",(.04,2.42),(.76,2.36),stone,s-.72,s+.72)
        if seed & 4:
            panel("Balcony",(.08,.1),(.08,2.26),stone,s-.032,s+.032)
    if balcony:
        panel("Balcony", (0,3.16),(1.04,3.16),stone)
        rail = 3.36 if seed & 8 else 3.72
        panel("Balcony", (1.04,3.16),(1.04,rail),stone)
        trim(-half,half,4.01,4.09,1.04)
        for j in (-1,0,1):
            s = j*half*.5
            trim(s-.027,s+.027,rail,4.01,1.04)
        if seed & 8:
            trim(-half,half,3.67,3.73,1.055)
        for side in (-half,half):
            batch.face("Building_Balcony", [p(side,d,h) for d,h in
                       ((0,3.16),(1.04,3.16),(1.04,4.09),(0,4.09))], stone)


def rooftop(batch, f, top, seed):
    """A shallow parapet, venue bands and occasional inset rooftop water tanks.

    They are visual detailing only. The sampled footprint, including its
    courtyards, still defines the complete roof and collision perimeter.
    """
    hero = f.get("_hero")
    if f["height"] < 3.1 or (not hero and seed % 5 > 2):
        return
    points = f["points"]
    low, high = top, top+.24+((seed>>5)%5)*.09
    if hero:
        key = "Landmark_"+hero
        tint = {"Ravenshaw": (.94,.78,.56), "Stadium": (.08,.30,.68),
                "HighCourt": (.94,.83,.66), "SCB": (.03,.38,.36)}[hero]
        high = top+.75
    else:
        key, tint = "Building_Parapet", (.62,.55,.43)
    for i, (x, _, z) in enumerate(points):
        u, _, w = points[i-1]
        batch.face(key, ((u,low,w),(x,low,z),(x,high,z),(u,high,w)), tint)
        if hero in ("Ravenshaw","HighCourt"):
            baseline = top - f["height"]
            for a in range(0, math.floor(math.hypot(x-u,z-w)), 4):
                t = a / math.hypot(x-u,z-w)
                px, pz = u+(x-u)*t, w+(z-w)*t
                q = min(1., (a+.38)/math.hypot(x-u,z-w))
                qx, qz = u+(x-u)*q, w+(z-w)*q
                batch.face("Landmark_Pilaster", ((px,baseline,pz),(qx,baseline,qz),
                           (qx,top,qz),(px,top,pz)), tint, material_extras={"depthOffset": -4})
        elif hero == "SCB" and f["height"] > 5:
            for y in range(3, int(f["height"]), 3):
                batch.face("Landmark_SCB", ((u,top-y,w),(x,top-y,z),(x,top-y+.32,z),
                           (u,top-y+.32,w)), tint, material_extras={"depthOffset": -4})
    if hero or seed % 5 == 2:
        return
    cx = sum(p[0] for p in points)/len(points)
    cz = sum(p[2] for p in points)/len(points)
    if not placement.contains_disk(f, cx, cz, 1.2):
        return
    if not batch.clearance or not batch.clearance.clear_disk(cx, cz, .85):
        return
    if seed % 5 == 1:
        # A small stair head aligned to the longest wall. Its entire roof,
        # including the rain cap, must fit inside the mapped building.
        if not placement.contains_disk(f,cx,cz,2.1) or not batch.clearance.clear_disk(cx,cz,2.1):
            return
        edges = [(x-points[i-1][0],z-points[i-1][2]) for i,(x,_,z) in enumerate(points)]
        dx,dz = max(edges,key=lambda e: math.hypot(*e))
        length = math.hypot(dx,dz)
        dx,dz = dx/length,dz/length
        def room(a,b,h):
            return cx+a*dx-b*dz,top+h,cz+a*dz+b*dx
        ring = ((1,1),(-1,1),(-1,-1),(1,-1))
        for i,(s,t) in enumerate(ring):
            a,b = ring[i-1]
            batch.face(key,(room(a*1.42,b,0),room(s*1.42,t,0),
                           room(s*1.42,t,2.26),room(a*1.42,b,2.26)),tint)
        batch.face("Building_Balcony",[room(a*1.58,b*1.14,2.26) for a,b in ring],(.68,.63,.51))
        batch.face("Building_Balcony_Rail",[room(a,1.03,h) for a,h in
                   ((-.46,0),(.46,0),(.46,1.94),(-.46,1.94))],(.115,.125,.14),metallic=.4)
        return
    tank = (.047, .065, .076)
    radius = (.59,.72,.81)[(seed>>4)%3]
    base = [(cx+math.cos(i*math.pi/4)*radius,top,cz+math.sin(i*math.pi/4)*radius) for i in range(8)]
    lid = [(x,y+radius*1.94,z) for x,y,z in base]
    for i, a in enumerate(base):
        batch.face("Building_Tank", (a,lid[i],lid[i-1],base[i-1]), tank)
    batch.face("Building_Tank", lid[::-1], tank)


def monuments(graph, site):
    """The historic fort area also contains other, separately named venues.
    Use its mapped monument, leaving the road through the gate unobstructed.
    """
    for f in graph.get("pointsOfInterest", ()):
        if f.get("name") != "Barabati Fort" or f.get("tags",{}).get("historic") != "monument":
            continue
        x, y, z = f["point"]
        r = 4.
        if site.clear_disk(x,z,r) and site.clear_zones(x,z,r) and site.vacant(x,z,r):
            site.reserve(x,z,r)
            yield dict(kind="monument", id=f["id"], point=f["point"],
                       points=[(x-r,y,z-r),(x+r,y,z+r)])


def fort_monument(batch, f):
    """A stylised stepped laterite plinth, separate from building inventory."""
    x, y, z = f["point"]
    for size, low, high, color in (
            (2.8, -2., .3, (.29,.14,.082)),
            (2.4, .3, .66, (.47,.28,.15)),
            (1.98, .66, 1.14, (.29,.14,.082)),
            (.74, 1.14, 3.25, (.47,.28,.15)),
            (.85, 3.25, 3.52, (.36,.18,.092))):
        def corners(h):
            return [(x+a*size,y+h,z+b*size) for a,b in ((-1,-1),(-1,1),(1,1),(1,-1))]
        bottom, top = corners(low), corners(high)
        name = "Landmark_Fort" if color[0] < .4 else "Landmark_Fort_Trim"
        for i,p in enumerate(top):
            batch.face(name, [bottom[i-1],bottom[i],p,top[i-1]], color)
        batch.face(name, top, color)


def venue_details(graph, site, prepared):
    """Decorative elements anchored to surveyed gate and stadium geometry.

    A gate on a driveable way must never produce a solid wall across the way.
    Use paired stone pylons with a completely open driving corridor.
    """
    for f in graph.get("pointsOfInterest", ()):
        if f.get("name","").casefold() != "barabati fort gate" or f.get("tags",{}).get("historic") != "fort":
            continue
        x, _, z = f["point"]
        for s, ribbon, _ in site.ribbons.query((x,z,x,z)):
            if not hasattr(s,"edge") or placement.disk_relation(ribbon,x,z,0) < 0:
                continue
            nx,nz = s.norm
            t = ((x-s.a[0])*nz-(z-s.a[2])*nx)/s.length
            if not 0 <= t <= 1:
                continue
            u,y,v = s.point(t,0)
            r = 1.44
            pair = [(u+side*nx*(s.r+3.25),y,v+side*nz*(s.r+3.25)) for side in (-1,1)]
            # The mapped moat's northern bank is only 3.24 m from the way
            # centre, inside the 3.5 m asphalt half-width. As with bridge
            # piers, the masonry foot can extend into the water, never the road.
            if all(site.clear_disk(a,b,r) and site.clear_zones(a,b,r,allow_water=True) and site.vacant(a,b,r)
                   for a,_,b in pair):
                for a,h,b in pair:
                    site.reserve(a,b,r)
                    yield dict(kind="gate",id=f["id"],point=(a,h,b),normal=s.norm,
                               points=[(a-r,h,b-r),(a+r,h,b+r)])
                break

    pitch = next((f for f in prepared if f.get("greenType") == "pitch" and
                  f.get("name","").casefold() == "barabati stadium"), None)
    if not pitch:
        return
    a,b,c,d = placement.bounds(pitch["points"])
    cx,cz = (a+c)/2, (b+d)/2
    stands = []
    for f in prepared:
        if f.get("buildingType") != "stadium":
            continue
        a,b,c,d = placement.bounds(f["points"])
        if math.hypot((a+c)/2-cx,(b+d)/2-cz) <= 155:
            f["_pitch"] = (cx,cz)
            stands.append(f)
    # A lighting mast belongs to an existing covered stand. The roof socket,
    # mast and projector array fit inside a 3.5 m radius of the same point.
    r = 3.5
    for quadrant in range(4):
        for offset in (0,8,-8,16,-16,24,-24,32,-32):
            angle = math.radians(45+90*quadrant+offset)
            nx,nz = math.cos(angle), math.sin(angle)
            for distance in range(110,86,-2):
                x,z = cx+nx*distance,cz+nz*distance
                stand = next((f for f in stands if placement.contains_disk(f,x,z,r)),None)
                if not stand or not site.clear_disk(x,z,r) or not site.vacant(x,z,r):
                    continue
                y = min(p[1] for p in stand["points"]) + stand["height"]
                site.reserve(x,z,r)
                yield dict(kind="floodlight", id=stand["id"], point=(x,y,z), normal=(nx,nz),
                           points=[(x-r,y,z-r),(x+r,y,z+r)])
                break
            else:
                continue
            break


def venue_mesh(batch, f, lod):
    x,y,z = f["point"]
    nx,nz = f["normal"]
    def p(a,b,h):
        return x+a*nz+b*nx, y+h, z-a*nx+b*nz
    def pillar(name, low, high, r, s, color):
        base = [p(a*r,b*r,low) for a,b in ((-1,-1),(-1,1),(1,1),(1,-1))]
        cap = [p(a*s,b*s,high) for a,b in ((-1,-1),(-1,1),(1,1),(1,-1))]
        for i in range(4):
            batch.face(name,(base[i-1],base[i],cap[i],cap[i-1]),color)
        batch.face(name,cap,color)
    if f["kind"] == "gate":
        stone, trim = (.38,.16,.077), (.62,.35,.17)
        pillar("Landmark_Fort_Gate",-4,1,1.,1.,stone)
        pillar("Landmark_Fort_Gate",1,5.8,.9,.72,stone)
        pillar("Landmark_Fort_Cap",5.8,6.2,1.,1.,trim)
        pillar("Landmark_Fort_Gate",6.2,6.9,.84,.6,stone)
        return
    steel = (.29,.31,.34)
    pillar("Landmark_Stadium_Mast",0,26,.56,.225,steel)
    batch.face("Landmark_Stadium_Mast",[p(a,b,h) for a,b,h in
               ((-3.3,0,25),(3.3,0,25),(3.3,.65,28.5),(-3.3,.65,28.5))],steel)
    columns,rows = (1,1) if lod else (8,4)
    for i in range(columns):
        for j in range(rows):
            a,b = -3.2+i*6.4/columns, -3.3+(i+1)*6.4/columns
            c,d = 25.09+j*3.3/rows, 25.+(j+1)*3.3/rows
            batch.face("Landmark_Stadium_Flood",[p(u,(h-25)*.65/3.5-.04,h)
                       for u,h in ((a,c),(b,c),(b,d),(a,d))],(.86,.9,.93),emissive=(.88,.95,1.),
                       material_extras={"nightEmissive":{"day":0,"night":3.8}})


def stand_rows(batch, f, top, cut):
    """Clip stepped seating bands to triangulated stadium stands only."""
    cx,cz = f["_pitch"]
    for tri in f["_triangles"]:
        pts = [(x,y,z,math.hypot(x-cx,z-cz)) for x,y,z in tri]
        for level in range(13):
            radius = 80+3*level
            patch = cut(cut(pts,3,radius,1),3,radius+3,-1)
            if len(patch) < 3:
                continue
            h = top+.085+level*.39
            tint = (.045,.215,.52) if level%4 else (.65,.66,.55)
            name = "Landmark_Stadium_Seats" if level%4 else "Landmark_Stadium_Aisle"
            batch.face(name,[(x,h,z) for x,_,z,_ in patch],tint)
            for i,(x,_,z,r) in enumerate(patch):
                u,_,v,q = patch[i-1]
                if q == r == radius or placement.disk_relation(f["points"],(x+u)/2,(z+v)/2,.001) == 0:
                    batch.face("Landmark_Stadium_Riser",[(x,h,z),(x,top,z),(u,top,v),(u,h,v)],(.32,.35,.39))


def barrier_pieces(graph,site,stats):
    """Use exact source alignments. Keep gates, openings and road shoulders free."""
    for f in graph.get("barriers", ()):
        kind, pts = f["tags"].get("barrier"), f["points"]
        stats["sources"] += 1
        if kind not in ("wall","retaining_wall","fence","guard_rail","jersey_barrier","bollard"):
            stats["unsupported"] += 1
            continue
        if len(pts)==1:
            x,y,z = pts[0]
            if kind=="bollard" and site.clear_disk(x,z,.17) and site.clear_zones(x,z,.17):
                site.reserve(x,z,.17)
                stats["bollards"] += 1
                yield dict(kind="bollard",id=f["id"],point=pts[0],points=[(x-.13,y,z-.13),(x+.13,y,z+.13)])
            else:
                stats["omitted"] += 1
            continue
        for a,b in zip(pts,pts[1:]):
            span = math.hypot(a[0]-b[0],a[2]-b[2])
            if span < .02:
                continue
            n = math.ceil(span/2.5)
            prev = a
            for i in range(1,n+1):
                nxt = tuple(u+(v-u)*i/n for u,v in zip(a,b))
                x,z = (prev[0]+nxt[0])/2, (prev[2]+nxt[2])/2
                r = .08+span/(2*n)
                if site.clear_disk(x,z,r) and site.clear_zones(x,z,r):
                    site.reserve(x,z,r)
                    stats["spans"] += 1
                    yield dict(kind="barrier",id=f["id"],points=(prev,nxt),barrier=kind)
                else:
                    stats["omitted"] += 1
                prev = nxt
    yield from street_utilities.spans(graph,site)


def barrier_mesh(batch, f):
    if "utility" in f:
        street_utilities.draw(batch,f)
    elif f["kind"] == "bollard":
        x,_,z = f["point"]
        y = batch.ground_height(x,z)
        ring = [(x+a*.1,z+b*.1) for a,b in ((-1,-1),(-1,1),(1,1),(1,-1))]
        for i,(a,b) in enumerate(ring):
            c,d = ring[i-1]
            batch.face("Prop_Bollard",[(a,y-.15,b),(c,y-.15,d),(c,y+.82,d),(a,y+.82,b)],(.59,.38,.085))
    else:
        (a,_,b),(c,_,d) = f["points"]
        u,v = batch.ground_height(a,b),batch.ground_height(c,d)
        rail = f["barrier"] in ("guard_rail","jersey_barrier")
        low,high = (.36,.84) if rail else (-.18,1.65)
        batch.face("Prop_MappedBarrier",[(a,u+low,b),(c,v+low,d),(c,v+high,d),(a,u+high,b)],(.52,.49,.43))


def graded_shoulder(batch, seg, side, outer, start, end):
    """Fill a visible step beyond a pavement with a short earthen slope.

    Match the near DEM mesh and keep the entire apron off passing roadways.
    """
    p, ground = seg.point, batch.ground_height
    a, b = p(start,outer,-.04), p(end,outer,-.04)
    gaps = [y-ground(x,z) for x,y,z in (a,b)]
    if max(gaps) < .15 or not batch.clearance:
        return
    def toe(u,gap):
        width = min(2.5,max(.75,2*gap))
        x, y, z = p(u,outer+width*side)
        return x, min(y-.08, ground(x,z)-.015), z
    c,d = toe(end,gaps[1]), toe(start,gaps[0])
    poly = (a,b,c,d)
    if not batch.clearance.clear_road(poly, ignore=seg):
        return
    tint = (.307,.269,.207)
    batch.face("Road_Shoulder", poly, tint)
    for u,v in ((a,d),(b,c)):
        batch.face("Road_Shoulder", (u,v,(u[0],min(u[1],v[1])-.6,u[2])), tint)


def bridge(batch, seg):
    """Raised beams, rail caps and modelled supports at regular deck stations.

    Supports below a deck must clear *other* roads, including at flyovers.
    Never resolve occupied locations by moving a column into a live lane.
    """
    r, p = seg.r, seg.point
    for side in (-1,1):
        inner = side*(r-.07)
        outer = side*(r+.11)
        batch.face("Bridge_Railing", (p(0,inner,1.),p(1,inner,1.),p(1,outer,1.),p(0,outer,1.)),
                   (.68,.61,.485), metallic=.22, roughness=.38)
        batch.face("Bridge_Beam", (p(0,inner,-.64),p(1,inner,-.64),p(1,inner,-1.14),p(0,inner,-1.14)),
                   (.235,.258,.267))
    if not batch.clearance or r < 2.2:
        return
    for station in range(math.ceil((seg.start_m-15)/30)*30+15, math.ceil(seg.start_m+seg.length), 30):
        u = (station-seg.start_m)/seg.length
        x,y,z = p(u,0)
        # Use exactly the deck tangent for structural orientation.
        nx,nz = seg.norm
        def support(d,lateral,h):
            return x+d*nz+lateral*nx, y+h, z-d*nx+lateral*nz
        # Blue steel gate hoists and maintenance crossbeams on the
        # downstream rim of the Jobra barrage. Stations follow the deck.
        if seg.edge.get("way") == "489208006":
            def beam(name, d0, d1, a, b, h0, h1, color):
                ring = [(d0,a),(d0,b),(d1,b),(d1,a)]
                for i,k in enumerate(ring):
                    prev=ring[i-1]
                    batch.face(name,(support(*prev,h0),support(*k,h0),support(*k,h1),support(*prev,h1)),color)
                batch.face(name,[support(*k,h1) for k in ring],color)
            steel=(.054,.21,.32)
            for side in (-2.35,2.35):
                beam("Barrage_Gantry",side-.18,side+.18,r+.34,r+1.02,-2.9,4.65,steel)
            beam("Barrage_Motor",-1.25,1.25,r+.21,r+1.28,4.5,5.32,(.58,.36,.088))
            beam("Barrage_Gantry",-2.7,2.7,r+.12,r+1.4,4.32,4.62,steel)
            beam("Barrage_Cap",-2.95,2.95,r-.04,r+1.66,5.32,5.52,(.18,.25,.33))
            beam("Barrage_Gate",-5.9,5.9,r+.15,r+.46,-10,-.48,(.16,.21,.23))
        pad = 2.25
        if any(other is not seg and
               (not hasattr(other,"edge") or
                (not other.edge.get("bridge") and other.edge.get("layer",0) <= 0) or
                min(other.a[1],other.b[1]) < y-1.5) and
               placement.disk_relation(strip,x,z,pad) >= 0
               for other, _, strip in batch.clearance.ribbons.query(placement.square(x,z,pad))):
            continue
        if any((x-a)**2 + (z-b)**2 <= (radius+pad)**2
               for a,b,radius in batch.clearance.junctions.query(placement.square(x,z,pad))):
            continue
        ring = [(.8,-1.5),(.8,1.5),(-.8,1.5),(-.8,-1.5)]
        for i,(a,b) in enumerate(ring):
            c,d = ring[i-1]
            batch.face("Bridge_Pier", (support(a,b,-.65), support(c,d,-.65),
                       support(c,d,-18), support(a,b,-18)), (.43,.41,.365))


def zebra(batch, seg):
    """Draw stripes only at mapped crossings, perpendicular to pedestrian flow."""
    if seg.r < 1.5:
        return
    for t, tags in seg.crossings:
        if tags.get("crossing") in ("no", "unmarked") or tags.get("crossing:markings") == "no":
            continue
        length = min(1.65/seg.length, 1.)
        start, end = max(0, t-length), min(t+length, 1.)
        for i in range(-int(seg.r/.84), int(seg.r/.84)+1):
            a,b = i*.84-.225, i*.84+.225
            if max(abs(a),abs(b)) > seg.r-.18:
                continue
            p = seg.point
            batch.face("Zebra_Crossing", (p(start,a,.019),p(start,b,.019),
                       p(end,b,.019),p(end,a,.019)), (.93,.91,.81), material_extras={"depthOffset": -3})

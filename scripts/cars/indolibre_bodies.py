"""Original CC0 placeholder meshes. Axles lie along X, +Z is forward, +X left.

Lengths are metres. Keep every wheel's vertices relative to its own hub pivot:
the upstream renderer moves, steers and spins those pivots independently.
"""
from __future__ import annotations

import sys
from collections import defaultdict
from dataclasses import dataclass
from math import cos, sin, tau, sqrt
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "world"))
from glb import GLB


@dataclass(frozen=True)
class Car:
    id: str
    wheelbase: float
    track: tuple[float, float]
    tyre_radius: tuple[float, float]
    tyre_width: tuple[float, float]
    rim: float
    idle: int
    limiter: int

    @property
    def gt(self):
        return self.id == "lc-gt3"

    def extras(self):
        radius, half_width, centres = {}, {}, {}
        for corner in ("RF", "LF", "RR", "LR"):
            axle = int(corner[1] == "R")
            radius[corner] = self.tyre_radius[axle]
            half_width[corner] = self.tyre_width[axle] / 2
            x = self.track[axle] * (-.5 if corner[0] == "R" else .5)
            centres["WHEEL_" + corner] = [x, radius[corner], self.wheelbase * (.5 - axle)]
        eye = .998 if self.gt else 1.239

        def cam(x, y, z, pitch, fov):
            return {"pos": [x, y, z], "pitchDeg": pitch, "fov": fov}

        cameras = {
            "cockpit": cam(-.35, eye, -.28, -3, 72),
            "dash": cam(-.35, eye-.01, .15, -4, 68),
            "bumper": cam(0, .63, 2.25, -2, 70),
            "tcam": cam(0, eye+.55, -.22, -8, 68),
            "nearChase": cam(0, 2.29, -5.1, -13, 68),
            "farChase": cam(0, 3.06, -7.4, -14, 60),
        }
        return {"wheelCentres": centres, "tyreRadius": radius, "tyreHalfWidth": half_width,
                "wheelbaseM": self.wheelbase, "cameras": cameras, "license": "CC0-1.0"}


# Match LibreCorsa's existing SuzukiLianaConfig and LcGt3Config / AmgGt3Config.
CARS = (
    Car("liana", 2.46, (1.428, 1.432), (.288, .288), (.185, .185), .1908, 850, 7000),
    Car("lc-gt3", 2.7, (1.70, 1.69), (.34, .3525), (.315, .325), .2413, 1900, 8000),
)


def cross(a, b, c):
    x, y, z = (v-u for u, v in zip(a, b))
    i, j, k = (v-u for u, v in zip(a, c))
    return y*k-z*j, z*i-x*k, x*j-y*i


class Part:
    """Flat shaded triangle group for a single draw call per material."""
    def __init__(self):
        self.vertices = []
        self.faces = []

    def face(self, outward, *points):
        for b, c in zip(points[1:], points[2:]):
            a = points[0]
            normal = cross(a, b, c)
            if sum(t*t for t in normal) < 1e-16:
                continue
            if sum(t*s for t, s in zip(normal, outward)) < 0:
                b, c = c, b
            i = len(self.vertices)
            self.vertices.extend((a, b, c))
            self.faces.append((i, i+1, i+2))

    def box(self, centre, size, spin=0.):
        x, y, z = centre
        w, h, d = (a/2 for a in size)
        def point(i, j, k):
            return (x+i*w, y+j*h*cos(spin)-k*d*sin(spin), z+j*h*sin(spin)+k*d*cos(spin))
        for n in (-1, 1):
            self.face((n, 0, 0), point(n,-1,-1), point(n,-1,1), point(n,1,1), point(n,1,-1))
            self.face((0, n*cos(spin), n*sin(spin)), point(-1,n,-1), point(-1,n,1), point(1,n,1), point(1,n,-1))
            self.face((0, -n*sin(spin), n*cos(spin)), point(-1,-1,n), point(-1,1,n), point(1,1,n), point(1,-1,n))

    def lathe(self, section, axis=0, steps=32):
        """Closed cross-section (axial position, radius), swept around X or Z."""
        def pt(x, r, angle):
            return (x, r*cos(angle), r*sin(angle)) if axis == 0 else (r*cos(angle), r*sin(angle), x)
        for (x, r), (u, s) in zip(section, section[1:] + section[:1]):
            for i in range(steps):
                a, b = tau*i/steps, tau*(i+1)/steps
                self.face(pt(s-r, x-u, (a+b)/2), pt(x,r,a), pt(u,s,a), pt(u,s,b), pt(x,r,b))

    def emit(self, glb, parent, name, material, color, metallic=0., roughness=.52, glow=None):
        glb.mesh(name, self.vertices, self.faces, parent=parent, material_name=material,
                 color=color, metallic=metallic, roughness=roughness, emissive=glow)


def wheels(glb, root, car, extras):
    for name, (x, r, z) in extras["wheelCentres"].items():
        width = extras["tyreHalfWidth"][name[-2:]]
        node = glb.node(name, parent=root, translation=(x, r, z))
        rim_r = car.rim
        tyre = Part()
        tyre.lathe([(-width, rim_r-.005), (-width, r-.026), (-width+.008,r-.006),
                    (-width+.026,r), (width-.026,r), (width-.008,r-.006), (width,r-.026), (width,rim_r-.005)][::-1])
        tyre.emit(glb, node, name+"_TYRE", "Tyre_Rubber", (.011,.012,.015), roughness=.88)
        rim = Part()
        rim.lathe([(-width,rim_r-.016), (width,rim_r-.016), (width,rim_r), (-width,rim_r)])
        side = -1 if x < 0 else 1
        rim.box((side*(width-.018),0,0), (.042,.078,.078))
        for k in range(10 if car.gt else 6):
            a = tau*k/(10 if car.gt else 6)
            rim.box((side*(width-.019), .5*rim_r*cos(a), .5*rim_r*sin(a)),
                    (.028, rim_r*.94, .022 if car.gt else .042), a)
        rim.emit(glb, node, name+"_RIM", "Rim_Alloy", (.27,.29,.33), .85, .26)
        disc = Part()
        disc.lathe([(-.018,0), (.018,0), (.018,rim_r*.78), (-.018,rim_r*.78)])
        disc.emit(glb, node, name+"_DISC", "Brake_Disc", (.064,.074,.084), .64)


def rear_fascia(parts, gt, width, tail, belt, bottom, hem, inner):
    """A central valance with open returns behind the two rear tyres."""
    trim, paint = parts["Carbon_trim"], parts["Carpaint"]
    alloy, lens = parts["Rim_Alloy"], parts["Taillight"]
    lamp = belt-.18
    # The diffuser and number plate sit between the tyres. Keep the outside
    # corners clear so the contact patches are visible from the chase camera.
    shoulder = hem - (.083 if gt else .072)
    trim.box((0,(bottom+shoulder)*.5,tail+.017), (2*inner,shoulder-bottom,.056))
    for side in (-1,1):
        end = width-(.146 if gt else .175)
        corner = (side*(end-.05),hem-.041,tail-.01)
        edge = (side*inner,shoulder,tail-.017)
        lip = (side*inner,bottom,tail-.011)
        paint.face((0,0,-1), (0,hem,tail), (side*end,hem,tail), corner, edge, (0,shoulder,tail-.017))
        trim.face((0,0,-1), corner, edge, lip)
        trim.face((side,-1,0), (side*end,hem,tail), corner, lip, (side*inner,hem,tail))
        # A stepped smoked lens with two separate light guides. Their optical
        # centres stay aligned with the existing runtime brake-light haloes.
        def lens_band(part, points, dz):
            part.face((0,0,-1), *((side*width*u,lamp+v,tail-dz) for u,v in points))
        if gt:
            lens_band(trim, ((.273,.064),(.812,.064),(.766,-.081),(.352,-.081)),.012)
            lens_band(lens, ((.311,.039),(.781,.039),(.771,.011),(.331,.011)),.024)
            lens_band(lens, ((.738,.011),(.771,.011),(.746,-.058),(.712,-.058)),.024)
            lens_band(lens, ((.388,-.019),(.69,-.019),(.679,-.046),(.403,-.046)),.024)
            parts["Livery"].box((side*.356,1.359,-2.044),(.705,.016,.006))
        else:
            lens_band(trim, ((.327,.078),(.769,.078),(.789,-.097),(.361,-.097)),.012)
            lens_band(lens, ((.35,.057),(.749,.057),(.754,.012),(.361,.012)),.024)
            lens_band(lens, ((.371,-.021),(.606,-.021),(.608,-.071),(.38,-.071)),.024)
            lens_band(alloy, ((.63,-.021),(.757,-.021),(.762,-.071),(.632,-.071)),.024)

        # Metallic exhaust sleeves with a recessed, dark bore.
        x, y = side*(.433 if gt else .36), bottom+(.093 if gt else .05)
        radius = .058 if gt else .041
        def rim(i, scale, z):
            angle = tau*i/16
            return x+radius*scale*cos(angle), y+radius*scale*sin(angle), z
        for i in range(16):
            z = tail-.0825
            outward = (cos(tau*(i+.5)/16),sin(tau*(i+.5)/16),0)
            parts["Exhaust"].face(outward, rim(i,1,z),rim(i+1,1,z),rim(i+1,1,tail),rim(i,1,tail))
            parts["Exhaust"].face((-outward[0],-outward[1],0),rim(i,.78,z),rim(i+1,.78,z),
                                  rim(i+1,.78,z+.012),rim(i,.78,z+.012))
            alloy.face((0,0,-1),rim(i,1,z),rim(i+1,1,z),rim(i+1,.78,z),rim(i,.78,z))
            trim.face((0,0,-1),(x,y,z+.012),rim(i,.78,z+.012),rim(i+1,.78,z+.012))
    if gt:
        # The fins follow the ramp up from the original 64 mm skid clearance.
        pitch = -.245
        fin_y = .064 + .067*cos(pitch) - .31*sin(pitch)
        for i in range(-2,3):
            trim.box((i*.148,fin_y,tail+.266),(.022,.134,.62),pitch)
        lens.box((0,shoulder-.048,tail-.03),(.115,.037,.018))
        trim.box((0,lamp-.017,tail-.008),(.626,.045,.022))
        alloy.box((0,lamp-.017,tail-.022),(.126,.028,.009))
        parts["Livery"].box((0,shoulder+.017,tail-.02),(2*inner,.017,.012))
    else:
        trim.box((0,lamp-.047,tail-.007),(.529,.16,.022))
        alloy.box((0,lamp+.038,tail-.024),(.447,.018,.015))
        paint.box((0,shoulder-.014,tail-.016),(2*inner,.028,.056))
        parts["Plate"].box((0,lamp-.05,tail-.022),(.417,.105,.008))


def body(parts, car):
    gt = car.gt
    half = car.wheelbase/2
    width, floor = (1.024,.079) if gt else (.851,.156)
    nose, tail = (2.17,-2.07) if gt else (2.10,-2.22)
    belt, roof = (.784,1.231) if gt else (.925,1.51)
    hem, tail_inner = (.473,.56) if gt else (.588,.456)
    tail_floor = .208 if gt else .366
    tub_inner = width-(.37 if gt else .24)
    def sill(z):
        f = max(0., (-half-z)/(-half-tail))
        return tub_inner+(tail_inner-tub_inner)*f, floor+(tail_floor-floor)*f
    # Hood, boot and lower corners, including real openings above all four tyres.
    paint, trim, glass = parts["Carpaint"], parts["Carbon_trim"], parts["Window_Glass"]
    radii = car.tyre_radius
    stations = [tail, tail+.085, tail+.19, -.80, 0., .66, nose-.19, nose-.08, nose]
    for axle, r in enumerate(radii):
        centre = (1-2*axle)*half
        stations.extend(centre + (r+.044)*cos(k*tau/24) for k in range(13))
        stations.extend([centre-r-.061,centre+r+.061])

    def section(z):
        r = radii[int(z<0)]
        dz, gap = abs(abs(z)-half), r+.044
        arch = r+sqrt(max(0, gap*gap-dz*dz)) if dz < gap+1e-5 else floor
        if z < -half-gap:
            arch = max(arch, hem-.46*(z-tail))
        tip = max(0., (z-nose+.43)/.43, (tail+.37-z)/.37)
        w = width - tip*tip*(.146 if gt else .175)
        h = belt - max(0.,z-1.63)*(.43 if gt else .36) - max(0.,-1.68-z)*.12
        return w, h, arch

    def outline(z, side):
        w,h,a = section(z)
        return [(side*w,a,z), (side*w,h-.035,z), (side*w*.89,h,z),
                (side*w*.72,h+.013,z), (side*w*.56,h+.008,z),(0,h+.022,z)]

    stations = sorted(set(stations))
    for side in (-1,1):
        for za,zb in zip(stations,stations[1:]):
            first, second = outline(za,side), outline(zb,side)
            for k, v in enumerate(((side,0,0),(side,1,0),(0,1,0),(0,1,0),(0,1,0))):
                paint.face(v, first[k],first[k+1],second[k+1],second[k])
            # Black wheel tubs, with an inset floor to leave room for tyre travel.
            a,b = first[0],second[0]
            wa, fa = sill(za)
            wb, fb = sill(zb)
            ia, ib = side*wa, side*wb
            trim.face((0,-1,0), a,b,(ib,b[1],zb),(ia,a[1],za))
            trim.face((side,0,0), (ib,b[1],zb),(ia,a[1],za),(ia,fa,za),(ib,fb,zb))
            if za < -half:
                trim.face((0,-1,0), (0,fa,za),(ia,fa,za),(ib,fb,zb),(0,fb,zb))
        for z,n in ((nose,1),(tail,-1)):
            paint.face((0,0,n), (0,floor if n==1 else hem,z), *outline(z,side))
        # Side skirts, mirror stalks and integrated light signatures.
        trim.box((side*width, floor+.026,0), (.035,.055,1.76))
        trim.box((side*(width-.086),belt+.087,.525), (.298,.036,.074))
        paint.box((side*(width+.086),belt+.125,.525), (.174,.095,.135))
        parts["Mirror"].box((side*(width+.086),belt+.125,.454), (.158,.071,.012))
        lamp_y = belt-(.312 if gt else .248)
        trim.box((side*width*.609,lamp_y,nose+.004), (width*.35,.106,.027))
        parts["Headlight"].box((side*width*.609,lamp_y+.018,nose+.021), (width*.31,.026,.012))
        parts["Headlight"].box((side*width*.748,lamp_y-.011,nose+.021), (.029,.058,.012))
        if gt:
            # Side flash, split racing stripes and endplates.
            for k in range(3):
                z = -.85+.26*k
                x = side*(width+.002)
                parts["Livery"].face((side,0,0),(x,floor+.06,z),(x,floor+.06,z+.155),
                                     (x,belt-.073,z+.69),(x,belt-.073,z+.535))
            trim.box((side*.45,1.059,-1.81),(.047,.67,.147),-.27)
            parts["Livery"].box((side*.931,1.363,-1.9),(.021,.215,.366),.08)
        else:
            for z in (-.69,.115):
                trim.box((side*(width+.009),belt-.153,z),(.024,.033,.16))
            trim.box((side*(width+.003),floor+.224,0),(.006,.014,1.754))
            trim.box((side*(width+.002),belt-.38,-.39),(.005,.666,.009))
    trim.box((0,floor+.036,(nose-half)/2), (2*tub_inner,.072,nose+half))
    trim.box((0,floor+.163,nose+.007), (width*1.19,.21,.052))
    rear_fascia(parts, gt, width, tail, belt, tail_floor, hem, tail_inner)
    if gt:
        trim.box((0,1.354,-1.899),(1.87,.05,.285),-.093)
        trim.box((0,floor+.012,nose-.104),(1.92,.035,.337))
        for i in range(4):
            trim.box((0,belt+.029,1.027+.094*i),(.62,.018,.045))
        for i in range(-2,3):
            parts["Livery"].box((i*.21,floor+.16,nose+.037),(.019,.19,.012))
        for side in (-1,1):
            trim.box((side*.795,floor+.153,nose+.008),(.139,.198,.03))
    else:
        trim.box((0,belt-.263,nose+.008),(.662,.104,.024))
        parts["Rim_Alloy"].box((0,belt-.249,nose+.023),(.624,.025,.014))
        for side in (-1,1):
            trim.box((side*.592,floor+.161,nose+.009),(.107,.093,.027))
            parts["Headlight"].box((side*.592,floor+.162,nose+.024),(.069,.045,.015))
    parts["Rim_Alloy"].box((0,floor+.161,nose+.048),(.374,.095,.018))
    # Cabin. Single-sided glazing faces outwards to preserve the cockpit view.
    top, bottom = width*.635, width*.89
    back, front = (-1.493,.894) if gt else (-1.59,.96)
    rear_top, front_top = (-.762,.055) if gt else (-1.078,.239)
    # A dark parcel shelf shields the painted deck under the rear glass.
    parts["Interior"].box((0,belt+.032,(back-.65)*.5),(bottom*1.86,.017,-back-.71))
    def pane(u, v):
        return (u*(bottom+(top-bottom)*v), belt+(roof-belt)*v, back+(rear_top-back)*v)
    for v0,v1 in ((0,.082),(.945,1)):
        trim.face((0,1,-1),pane(-1,v0),pane(1,v0),pane(1,v1),pane(-1,v1))
    for side in (-1,1):
        trim.face((0,1,-1),pane(side,.082),pane(side*.94,.082),
                  pane(side*.94,.945),pane(side,.945))
    glass.face((0,1,-1),pane(-.94,.082),pane(.94,.082),pane(.94,.945),pane(-.94,.945))
    glass.face((0,1,1),(-bottom,belt,front),(bottom,belt,front),(top,roof,front_top),(-top,roof,front_top))
    paint.face((0,1,0),(-top,roof,rear_top),(top,roof,rear_top),(top,roof,front_top),(-top,roof,front_top))
    for side in (-1,1):
        x, xt = side*bottom, side*top
        for z,zt,n,w in ((back,rear_top,1,.172),(front,front_top,-1,.062)):
            paint.face((side,0,0),(x,belt,z),(xt,roof,zt),(xt,roof,zt+n*w),(x,belt,z+n*w))
        glass.face((side,0,0),(x,belt,front-.062),(xt,roof,front_top-.062),
                   (xt,roof,rear_top+.172),(x,belt,back+.172))
        trim.face((side,0,0),(x+side*.004,belt,-.55),(xt+side*.004,roof,-.55),
                  (xt+side*.004,roof,-.47),(x+side*.004,belt,-.47))
        parts["Seat"].box((side*.35,belt+.072,-.566),(.395,.512,.093),-.096)
        parts["Seat"].box((side*.35,roof-.222,-.624),(.222,.173,.118))
    parts["Interior"].box((0,belt+.022,.483),(width*1.5,.081,.386))


def make_glb(car):
    g = GLB()
    g.doc["asset"]["copyright"] = "IndoLibre procedural placeholder, CC0-1.0"
    extras = car.extras()
    root = g.node("CAR", extras=extras)
    chassis = g.node("BODY", parent=root)
    parts = defaultdict(Part)
    body(parts, car)
    # Names follow ported-car-materials.ts paint / carbon / rubber / metal rules.
    palette = {
        "Carpaint": ((.82,.858,.90) if car.gt else (.382,.514,.734),.0,.29),
        "Livery": ((.0,.30,.298),.0,.31),
        "Window_Glass": ((.019,.041,.066,.90),.0,.14),
        "Plate": ((.68,.68,.63),.12,.48),
        "Carbon_trim": ((.016,.021,.029),.0,.49),
        "Rim_Alloy": ((.27,.29,.33),.85,.26),
        "Exhaust": ((.084,.088,.093),.8,.34),
        "Mirror": ((.33,.38,.46),.98,.13),
        "Seat": ((.029,.036,.05),.0,.91),
        "Interior": ((.023,.028,.034),.0,.78),
        "Headlight": ((.85,.91,1.),.0,.19,(.61,.69,.82)),
        "Taillight": ((.78,.009,.003),.0,.21,(.73,.006,.001)),
    }
    for name, part in parts.items():
        part.emit(g,chassis,"IL_"+name,name,*palette[name])
    wheel_height = .863 if car.gt else 1.038
    steer = g.node("STEER", parent=root, translation=(-.35,wheel_height,.15))
    grip = Part()
    grip.lathe([(-.014,.127),(.014,.127),(.014,.153),(-.014,.153)], axis=2)
    grip.box((0,0,0),(.275,.049,.027))
    grip.box((0,-.073,0),(.039,.12,.026))
    grip.emit(g,steer,"IL_Grip","Interior_Rubber",(.037,.049,.061),roughness=.84)
    wheels(g,root,car,extras)
    return g

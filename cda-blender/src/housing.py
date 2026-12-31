# SPDX-License-Identifier: AGPL-3.0-or-later
"""Street-facing residential elevations for the CDA Blender pass.

The builder places each local elevation against the surveyed street wall.
Coordinates are metres along the wall, up from its foot and out to the street.
"""
from math import ceil, cos, floor, pi, sin
from random import Random


# Exterior limewash, contrasting bands, stairwell cladding and gate enamel.
FINISHES = (
    ('FFF1D6', '9A5140', 'brick',    '41322D'),
    ('F7E1BC', '396E66', 'tiles',    '204542'),
    ('F7E6D6', '795953', 'stone',    '353437'),
    ('E0E7E6', '366883', 'marble',   '354558'),
    ('F3C1AD', '995046', 'cream',    '5F3E38'),
    ('F2DBA7', 'B06837', 'brick',    '533D2E'),
    ('D4E3C1', '517666', 'tiles',    '2C423F'),
    ('E7DFF1', '746588', 'stone',    '4B414E'),
    ('FFE6D2', '8E6149', 'timber',   '463A33'),
    ('FFF9ED', '65737C', 'concrete', '313D43'),
    ('C8E7E3', '367980', 'marble',   '435452'),
    ('ECE5DC', '59504E', 'brick',    '293838'),
    ('EEE7D9', '693B32', 'terracotta','313136'),
    ('CFC1DC', '785675', 'limewash', '4C384B'),
    ('D2E2F2', '4A728D', 'cream',    '314661'),
    ('F6F1E7', '383F40', 'timber',   '242D32'),
    ('F3D8C0', 'BE6E48', 'terracotta','573B32'),
    ('F9F9EF', '687986', 'marble',   '3A4752'),
    ('AFCBC5', '497164', 'limewash', '365351'),
    ('E6D6AF', '855D49', 'brick',    '413732'),
    ('FFF7DE', 'B1614C', 'brick',    '485662'),  # 20
    ('FCE48B', 'B36A4D', 'tiles',    '514147'),
    ('FFA791', 'FFF1CC', 'cream',    '6D5552'),
    ('FFEDC3', '589AD0', 'tiles',    '345772'),
    ('AAE3CF', 'F2BE66', 'grille',   '694627'),
    ('CEC9C0', 'A2463A', 'stone',    '636261'),  # 25
    ('E6E6E0', 'DE8894', 'terracotta','503947'),
    ('FFF3DA', '8F3937', 'brick',    '9F4131'),
    ('FFF798', 'A93D34', 'cream',    '6E483A'),
    ('F6F4E8', '929083', 'concrete', '6F6B61'),
    ('FDAA9C', 'FEF2DB', 'marble',   '543F47'),  # 30
    ('D7DBDE', 'F19F9C', 'terracotta','59433B'),
    ('D7E8EF', '4B99C1', 'cream',    '305575'),
    ('F6E0B0', 'B56E31', 'grille',   '7B4F25'),
)
# Local proportions of verandas, arches, older rendered walls, framed
# balconies, exposed brick, glass, screened stairs and terracotta fins.
# The second tuple gives each neighbourhood its own dominant paint colours.
PERIOD = {
    1:  ('0012445', (0,11,20,20)),
    2:  ('00112246',(4,5,17,21,21,22)),
    6:  ('001113556',(0,1,5,23,23,32)),
    7:  ('01112666',(10,21,24,24,33,33)),
    8:  ('01222467',(2,9,11,17,25,25)),
    9:  ('0112355567',(7,13,14,17,26,26,31,31)),
    10: ('0134556677',(0,11,12,17,27,27)),
    11: ('0123355667',(3,10,10,14,18,28,28)),
    12: ('0112234567',(0,2,4,6,7,10,13,14)),
    13: ('023344556',(9,15,17,29,29,29)),
    14: ('0023557',(9,17,17,22,30,30)),
    15: ('01224467',(0,5,6,10,12,18,19)),
}
LINEN = ('BC4342', 'C19545', '347C88', 'DEDCCC', '6B7397', 'D7647F')
TRIM, IVORY, SHADE, BRASS = 'F7F0DC', 'D2CAB6', '282C2B', 'DDB67F'


def _flat(b, x, y, z, width, height, colour):
    """Flush pieces of metalwork, moulding or paint, without hidden backs."""
    a, c = x - width / 2, x + width / 2
    lo, hi = y - height / 2, y + height / 2
    b.face([(a, lo, z), (c, lo, z), (c, hi, z), (a, hi, z)], colour)


def _arch(b, x, y, z, w, rise, colour):
    # A shallow elliptical arch over the opening, with a shaded reveal.
    for i in range(10):
        a, d = i*pi/10, (i+1)*pi/10
        u, v = x+w*.5*cos(a), x+w*.5*cos(d)
        p, q = y+rise*sin(a), y+rise*sin(d)
        b.face([(v,q,z),(u,p,z),(u,y+rise+.08,z),(v,y+rise+.08,z)], colour)
        b.face([(v,q,z-.095),(u,p,z-.095),(u,p,z),(v,q,z)], 'A3917E')


def _window(b, x, y, w, h, door, style, rng, glass, zone, low=False):
    """Deep frames, coloured curtains, glazing, transoms and sill."""
    frame = ('544038', '4A3932', '6B5947', 'C4BFAD', '3A4A50', 'ECDFCA',
             '474746', '50372F')[style]
    b.box(x,y+h/2,.146,w,h,.085,frame,back=False)
    clear = w-.11
    bays = 1 if door and w < 1.48 else (3 if w > 2.08 else 2)
    for j in range(bays):
        a = x+(j+.5-bays/2)*clear/bays
        if zone==13 and not door and rng.random()<.34:
            b.panel(a,y+h/2,.194,clear/bays-.032,h-.15,'shutter','F6B744')
        elif door and j == 0 and style in (0,1,2):
            b.panel(a,y+h/2,.194,clear/bays-.032,h-.15,'timber')
            b.box(a+.3*clear/bays,y+h*.48,.214,.035,.21,.04,BRASS)
        else:
            textile = rng.random() < (.1 if zone==1 else .31)
            b.panel(a,y+h/2,.194,clear/bays-.032,h-.15,
                    'curtain' if textile else glass,
                    '92C4F2' if zone==1 else rng.choice(('F4DFC7','E5F0ED','FFFFFF')))
    _flat(b,x,y+h*.8,.201,w,.048,frame)
    if not door:
        if zone==9 and w>1.03:
            _arch(b,x,y+h-.042,.362,w+.094,.19,'DE8991')
            b.box(x,y+h+.229,.24,w+.12,.068,.27,TRIM)
        b.box(x,y-.032,.24,w+.112,.073,.278,IVORY)
        if low or style in (0,1):
            for j in range(5):
                _flat(b,x,y+h*(j+1)/6,.217,w-.04,.024,SHADE)
            for j in (-.28,0,.28):
                _flat(b,x+j*w,y+h/2,.219,.019,h-.02,SHADE)


def _returns(b, x, y, w, h, start, end, colour):
    """Sides of a projected wall. Finish the front directly with atlas panels."""
    for k in (-1,1):
        a=x+k*w/2
        p,q=(start,end) if k<0 else (end,start)
        b.face([(a,y,p),(a,y,q),(a,y+h,q),(a,y+h,p)],colour)


def _bay(b, x, y, w, h, frame, glass):
    """Canted window with glazed cheeks, concrete corbels and a drip edge."""
    corners=[(x-w*.5,.127),(x-w*.34,.452),(x+w*.34,.452),(x+w*.5,.127)]
    for i,((a,p),(c,q)) in enumerate(zip(corners,corners[1:])):
        b.face([(a,y,p),(c,y,q),(c,y+h,q),(a,y+h,p)],'FAF6F2',glass)
        for t in (.0,.79,1.):
            v=y+h*t
            b.face([(a,v-.027,p+.012),(c,v-.027,q+.012),
                    (c,v+.027,q+.012),(a,v+.027,p+.012)],frame)
        if i==1:
            _flat(b,x,y+h/2,.472,.052,h,frame)
    for a,p in corners:
        b.box(a,y+h/2,p,.054,h,.046,frame,back=False)
    for a in (-.29,.29):
        c=x+w*a
        b.face([(c,y-.32,.13),(c,y-.024,.452),(c,y-.024,.13)],IVORY)
    b.box(x,y-.044,.307,w+.13,.089,.401,TRIM,back=False)
    b.box(x,y+h+.041,.307,w+.14,.078,.429,frame,back=False)


def _hood(b, x, y, width, depth, colour):
    # Sloped tiled chhajja. Keep the rain lip below the lintel.
    p,q=x-width/2,x+width/2
    z=min(.79,depth-.014)
    b.face([(p,y-.13,z),(q,y-.13,z),(q,y+.074,.127),(p,y+.074,.127)],
           'FDE0D2','terracotta')
    for k in (p,q):
        b.face([(k,y-.196,.127),(k,y-.13,z),(k,y+.074,.127)],colour)
    b.box(x,y-.157,z,width,.066,.044,colour)
    for k in (-1,1):
        u=x+k*width*.4
        b.pole((u,y-.45,.148),(u,y-.144,z-.069),.022,'514940',4)


def _screen(b,x,y,w,h,z,colour,accent):
    """Precast concrete screen with alternating rectangular voids."""
    cols=max(2,round(w/.34))
    rows=max(3,round(h/.36))
    for k in range(rows+1):
        _flat(b,x,y+k*h/rows,z,w,.064,colour)
        if k<rows:
            for j in range(cols+1):
                if j==cols and k%2:
                    break
                a=x+((j+.5*(k%2))/cols-.5)*w
                _flat(b,a,y+(k+.5)*h/rows,z+.006,.074,h/rows+.022,
                      accent if k%2 else colour)


def _terrace(b, x, w, roof, z, style, wall, accent, glass):
    """An offset stair headroom, roof pergola or decorated stepped parapet."""
    if style in (3,5,7):
        # Slatted pergola on the open side of the terrace.
        for k in (-1,1):
            b.box(x+k*(w*.5-.103),roof+.845,z-.102,.145,1.69,.148,wall)
        b.box(x,roof+1.68,z-.104,w,.157,.192,accent)
        for i in range(6):
            b.box(x+(i-2.5)*(w-.219)/5,roof+1.783,z/2,.094,.116,z,'855844')
    elif style in (0,1):
        for i in range(3):
            span=w*(1-.24*i)
            b.box(x,roof+.69+.171*i,z-.106,span,.172,.178,wall)
            b.box(x,roof+.782+.171*i,z-.103,span+.089,.043,.202,accent)
        if style==1:
            for k in (-.39,0,.39):
                top=roof+(1.42 if not k else 1.09)
                b.pole((x+k*w,top-.29,z-.091),(x+k*w,top,z-.091),.086,IVORY,6)
    else:
        height=1.83
        _returns(b,x,roof,w,height,.01,z-.061,wall)
        b.panel(x,roof+height*.5,z-.061,w,height,
                'brick' if style==4 else 'limewash', 'FFFFFF' if style==4 else wall)
        b.panel(x,roof+1.21,z-.049,w*.63,.58,glass)
        for k in (.99,1.21,1.43):
            _flat(b,x,roof+k,z-.036,w*.63,.037,accent)
        b.box(x,roof+height,z/2,w+.136,.117,z,accent)


def _narrow(b, w, depth, base, roof, shop, wall, accent, glass):
    """Keep slim plots represented without squeezing full balconies into alleys."""
    z=min(.17,depth*.29)
    levels=max(1,round((roof-base)/3.1))
    gap=(roof-base)/levels
    for i in range(levels):
        y=base+i*gap
        door=not (shop or i)
        b.panel(0,y+gap/2,z,w,gap,'limewash',wall)
        if gap>1.1:
            h=min(2.32,gap*.82) if door else min(1.54,gap*.56)
            c=y+.045+h/2 if door else y+gap*.52
            b.panel(0,c,z*1.4,w*.71,h,'gate' if door else glass)
            for k in (-1,1):
                _flat(b,k*w*.37,c,z*1.49,w*.042,h,accent)
            if not door:
                for k in range(5):
                    _flat(b,0,c+h*(k-2)/6,z*1.53,w*.71,.029,SHADE)
        b.box(0,y+gap-.067,depth*.47,w,min(.123,gap),depth*.94,accent)
    _returns(b,0,base,w,roof-base,0,z,wall)
    _flat(b,0,roof+.157,depth*.88,w,.314,wall)
    b.box(0,roof+.32,depth*.77,w,.059,depth*.4,accent)


def _forecourt(b, w, depth):
    # A recessed gate leaves the chequered apron visible from a moving car.
    # The cement bed follows the same taper as the inset paving.
    a = w/2
    def deck(x,z,dh=0):
        return x, .108-.092*z/depth+dh, z
    b.face([deck(-a,depth),deck(a,depth),deck(a,0),deck(-a,0)],'9D897A')
    for k in (-1,1):
        x = k*a
        p,q = (depth,0) if k==-1 else (0,depth)
        b.face([(x,-.16,p),(x,-.16,q),deck(x,q),deck(x,p)],'A39485')
    _flat(b,0,-.072,depth,w,.176,'B89A80')
    cols=max(6,round(w/.46))
    rows=max(2,round(depth/.46))
    for i in range(cols):
        for j in range(rows):
            x1,x2 = i*w/cols-a+.009,(i+1)*w/cols-a-.009
            z1,z2 = j*depth/rows+.009,(j+1)*depth/rows-.009
            b.face([deck(x1,z2,.01),deck(x2,z2,.01),deck(x2,z1,.01),deck(x1,z1,.01)],
                   'D98991' if (i+j)%2 else 'FFEDC4')


def _iron_gates(b, gate, z, top):
    """Two wrought-iron leaves with a continuous arched crest and gold lotuses."""
    gold,iron = 'F5BC50','22262D'
    a = gate*.5
    def crest(x):
        return top-.14+.46*(1-(x/a)**2)
    for sign in (-1,1):
        x = sign*a*.5
        b.box(x,.395,z-.065,a-.022,.582,.082,iron)
        for h in (.18,.566,1.275):
            _flat(b,x,h,z-.012,a-.04,.04,gold)
        for h in (.702,1.313):
            b.box(x,h,z-.049,a-.01,.056,.068,iron)
        for i in range(8):
            u,v = sign*i*a/8,sign*(i+1)*a/8
            p,q = sorted((u,v))
            for offset,width,col in [(0,.089,iron),(-.12,.028,gold)]:
                lo,hi = crest(p)+offset,crest(q)+offset
                b.face([(p,lo,z-.021),(q,hi,z-.021),(q,hi+width,z-.021),(p,lo+width,z-.021)],col)
            mid=(p+q)/2
            h=crest(mid)
            _flat(b,mid,(.65+h)/2,z-.044,.036,h-.65,iron)
            b.face([(mid-.054,h+.075,z-.014),(mid+.054,h+.075,z-.014),
                    (mid,h+.208,z-.014)],gold)
        # The centre stiles meet just below the highest point of the arch.
        for s in (.037,a-.039):
            h=crest(s)
            b.box(sign*s,h/2+.061,z-.046,.053,h-.047,.084,iron)
        b.box(sign*.105,1.08,z+.037,.044,.247,.054,gold)
        for n in range(8):
            theta = n*pi/4
            def tip(r,angle):
                return x+r*cos(angle),1.006+r*sin(angle),z+.014
            b.face([tip(.048,theta),tip(.168,theta-.32),tip(.287,theta),
                    tip(.168,theta+.32)],gold)
        b.pole((x,1.006,z-.05),(x,1.006,z+.037),.074,gold,8)
        for j in range(4):
            u=x+(j-1.5)*a/5
            b.face([(u,.242,z-.009),(u+.103,.375,z-.009),
                    (u,.509,z-.009),(u-.103,.375,z-.009)],gold)


def _scallops(b, x, y, z, span, colour, trim):
    count=max(1,round(span/2.21))
    for j in range(count):
        for i in range(6):
            p=x+(j+i/6)*span/count
            q=x+(j+(i+1)/6)*span/count
            lo=y+.09+.22*sin(pi*i/6)
            hi=y+.09+.22*sin(pi*(i+1)/6)
            b.face([(p,y,z),(q,y,z),(q,hi,z),(p,lo,z)],colour)
            b.face([(p,lo,z),(q,hi,z),(q,hi+.053,z),(p,lo+.053,z)],trim)
            b.face([(p,lo+.053,z),(q,hi+.053,z),(q,hi+.053,z-.134),(p,lo+.053,z-.134)],trim)


def _compound(b, w, depth, rng, handed, style, wall, accent, enamel, zone, signature=False):
    """Driveway, sliding or paired gates, low compound walls and entry lamps."""
    a = w/2
    z = depth-.13 if not signature else max(.48,depth-min(.94,depth*.33))
    gate = min(w-.57,rng.uniform(2.56,3.45))
    centre = handed*(a-gate/2-.28)*(0 if style==1 else rng.choice((.54,.91,.98)))
    top = rng.uniform(1.46,1.91)
    masonry = top*rng.uniform(.45,.71)
    post=wall
    if zone==7:
        top, masonry, enamel = 2.04,1.31,'865124'
    elif zone==8:
        post,wall,enamel,masonry='B24B3B','F8F4DF','5D6367',.74
    elif zone==10:
        enamel='8F3937'
    elif zone==12:
        masonry=.69
    elif zone==14:
        wall='F2A595'
    elif zone==1:
        post=TRIM
    tiled=signature or (zone==10 and w>3.97) or (style==7 and w>5.6 and depth>1.3)
    # The ramp runs under both gate leaves and meets the front edge at grade.
    if signature:
        gate, centre, top, masonry = min(w-.59,3.76),0,1.82,1.21
        _forecourt(b,w,depth)
    elif tiled:
        gate,centre=min(w-.61,4.09),0
        _forecourt(b,w,depth)
    else:
        b.box(0,-.071,z/2,w,.27,z,'968579')
    l, r = centre-gate/2, centre+gate/2
    for j in range(0 if tiled else 6):
        x1 = l+j*gate/6+.011
        x2 = x1+gate/6-.022
        b.face([(x1,.012,depth),(x2,.012,depth),(x2,.076,z-.19),(x1,.076,z-.19)],
               'BE9678' if j%2 else 'CDBEA6')
    for side, x in [(-1,l-.112),(1,r+.112)]:
        # Entry pillar with a contrasting stone inset and a frosted lantern.
        b.box(x,top/2,z-.041,.223,top+.19,.237,post)
        if zone not in (1,8):
            b.panel(x,top/2,z+.084,.155,top-.14,'terracotta' if style in (0,7) else 'stone')
        b.box(x,top+.125,z-.041,.294,.069,.29,accent)
        b.box(x,top+.238,z-.041,.147,.16,.15,'FDE5A4')
        b.box(x,top+.325,z-.041,.192,.035,.19,enamel)
        u, v = (-a,l-.224) if side<0 else (r+.224,a)
        if v-u < .095:
            continue
        m, span = (u+v)/2, v-u
        _returns(b,m,-.13,span,masonry+.13,z-.113,z+.033,wall)
        _flat(b,m,masonry/2-.065,z-.113,span,masonry+.13,wall)
        if signature:
            b.panel(m,masonry/2,z+.04,span,masonry,'marble','E8F1FE')
        elif zone in (1,2,8,10,12,13,14):
            finish={1:'brick',2:'tiles',8:'limewash',10:'brick',12:'stone',
                    13:'concrete',14:'plaster'}[zone]
            b.panel(m,masonry/2,z+.04,span,masonry,finish,
                    wall if zone in (2,8,14) else 'FFFFFF')
        elif style in (1,2,3,5,6):
            b.panel(m,masonry/2,z+.04,span,masonry,'limewash' if style in (1,2) else 'plaster',
                    rng.choice((wall,wall,'CEC1DD','A7CBE1')))
        else:
            b.panel(m,masonry/2,z+.04,span,masonry,'terracotta' if style==7 else 'stone')
        b.box(m,masonry,z-.04,span,.081,.205,TRIM)
        _flat(b,m,.052,z+.045,span,.358,accent)
        if zone in (8,14):
            _scallops(b,u,masonry,z+.038,span,wall,post if zone==8 else TRIM)
        elif (style==6 or zone==7) and span>1.18:
            _screen(b,m,masonry,span-.08,.66,z-.022,TRIM,wall)
            b.box(m,masonry+.68,z-.028,span,.082,.181,accent)
        else:
            for i in range(2):
                _flat(b,m,masonry+.19+i*.19,z-.03,span,.038,enamel)
            for i in range(ceil(span/.39)):
                _flat(b,u+(i+.5)*span/ceil(span/.39),masonry+.19,z-.022,.03,.38,enamel)
        if span>.54:
            # Post slot or an electric meter box with a bent utility conduit.
            if style in (0,2,4,7) and span>.82:
                b.box(m,masonry*.64,z+.075,.304,.389,.07,'A6967D',back=False)
                b.panel(m,masonry*.68,z+.115,.21,.154,'glass3')
                for k in (-.063,.063):
                    b.pole((m+k,.128,z+.067),(m+k,masonry*.59,z+.067),.018,'5C5348',5)
            else:
                b.box(m,masonry*.79,z+.075,.32,.17,.061,enamel,back=False)
                _flat(b,m,masonry*.79,z+.111,.21,.026,BRASS)
        # Perpendicular return keeps the boundary continuous beside the porch.
        b.box(side*(a-.061),masonry*.46,(z+.12)/2,.117,masonry*.98,z-.12,wall)
    if signature or (zone==7 and gate>2.3) or (style==1 and w>5.1 and rng.random()<.46):
        _iron_gates(b,gate,z,top)
        return centre
    for side in (-1,1):
        x = centre+side*gate/4
        leaf = gate/2-.024
        if zone==10:
            for j in range(10):
                _flat(b,x,.104+(j+.5)*(top-.11)/10,z-.026,leaf,
                      .84*(top-.11)/10,TRIM if j in (2,3,7) else enamel)
            _flat(b,x+side*(leaf/2-.048),top/2,z,.079,top,enamel)
        elif style in (1,4) or zone==8:
            b.panel(x,(top+.09)/2,z-.026,leaf,top-.11,'gate')
        elif style in (6,7):
            b.panel(x,(top+.09)/2,z-.026,leaf,top-.11,'timber' if style==7 else 'metal')
            for k in (-1,1):
                _flat(b,x+k*(leaf/2-.054),(top+.09)/2,z+.02,.044,top-.09,enamel)
            for k in (.27,.39,top-.45,top-.33):
                _flat(b,x,k,z+.018,leaf,.05,enamel)
            _flat(b,x,top*.56,z+.019,leaf,.18,enamel)
            for k in (-1,0,1):
                u=x+k*leaf*.213
                y=top*.56
                b.face([(u-.071,y,z+.029),(u,y-.072,z+.029),
                        (u+.071,y,z+.029),(u,y+.072,z+.029)],BRASS)
        else:
            _flat(b,x,.27,z-.026,leaf,.35,enamel)
            n = 7 if style!=2 else 9
            for j in range(n):
                if style==2:
                    _flat(b,x+leaf*((j+.5)/n-.5),(top+.42)/2,z-.024,
                          .64*leaf/n,top-.42,enamel)
                else:
                    _flat(b,x,.43+(j+.5)*(top-.43)/n,z-.024,leaf,
                          (top-.43)*(.68 if style==0 else .87)/n,
                          '80543C' if style==5 else enamel)
        for y in (.135,top-.037):
            b.box(x,y,z,leaf,.074,.069,enamel)
        b.box(centre+side*.04,(top+.1)/2,z,.055,top-.1,.071,enamel)
        b.box(centre+side*.114,.91,z+.043,.026,.256,.047,BRASS)
    return centre


def _rail(b, x, w, y, z, style, accent, enamel, light, signature=False):
    # Return rails and two main uprights support the handrail at each end.
    for side in (-1,1):
        p = x+side*(w/2-.052)
        b.box(p,y+.48,z,.088,.96,.093,enamel)
        b.box(p,y+.96,(z+.13)/2,.057,.055,z-.13,enamel)
    b.box(x,y+.96,z,w,.053,.068,enamel)
    if style in (0,3):
        b.box(x,y+.27,z,w,.54,.088,accent)
        b.panel(x,y+.29,z+.051,w-.115,.395,'tiles' if style==0 else 'stone')
        _flat(b,x,y+.744,z,w,.033,enamel)
    elif style==5:
        # Blue-green shaded laminated panels and brushed metal clamps.
        n = max(1,round(w/1.31))
        for j in range(n):
            u = x+(j+.5-n/2)*w/n
            b.panel(u,y+.486,z-.011,w/n-.029,.817,'glass','64C6FF' if signature else '9EBFC1')
            _flat(b,u,y+.092,z,.099,.15,IVORY)
    else:
        for h in (.132,.5,.795):
            _flat(b,x,y+h,z,w,.025,enamel)
    space = .25 if style==1 and not light else 1.01
    count = ceil(w/space)
    for j in range(1,count):
        _flat(b,x+(j/count-.5)*w,y+.492,z+.009,.029,.94,enamel)


def _tank(b, x, top, z, r, rng):
    # A ribbed polyethylene cylinder with domed shoulders, a short filler cap
    # and a cast plinth. The plinth sits over the roof slab, behind its coping.
    colour = rng.choice(('2F3538','3D403F','384248','2A414C','A6AD9F'))
    rim = '525958' if colour!='A6AD9F' else 'C3C5B5'
    b.box(x,top+.095,z,2*r+.09,.19,2*r+.09,'9B9082')
    b.pole((x,top+.19,z),(x,top+1.17,z),r,colour,12)
    for y in (.34,.68,1.025):
        b.pole((x,top+y,z),(x,top+y+.042,z),r+.018,rim,10)
    for j in range(12):
        a,c = j*pi/6,(j+1)*pi/6
        def p(theta,radius,h):
            return x+radius*sin(theta),top+h,z+radius*cos(theta)
        b.face([p(a,r,1.17),p(c,r,1.17),p(c,.17,1.29),p(a,.17,1.29)],colour)
    b.pole((x,top+1.29,z),(x,top+1.36,z),.17,rim,8)


def make(b, row, shop=False):
    """Build one home, or just the upper elevation of a shop-house."""
    if shop and row[10]:
        return
    width, seed, sector, roof, depth = row[5:10]
    base = 3.38 if shop else 0
    if width<=.14 or depth<.025 or roof<=base+.06:
        return
    rng = Random(int(seed))
    signature = not shop and seed==130071
    # A long shop-house may have two separately named units. Both rows
    # inherit the same wall orientation, base and roof. Use those values for
    # shared paint and slab depth, but vary curtains, laundry and fittings.
    facade = Random(tuple_key(row)) if shop else rng
    zone=sector%20
    styles, colours = PERIOD.get(zone,PERIOD[6])
    style = int(facade.choice(styles))
    finish = facade.choice(colours) if facade.random()<.82 else facade.randrange(len(FINISHES))
    wall, accent, cladding, enamel = FINISHES[finish]
    glass = facade.choice(('glass','glass2','glass3','glass4'))
    skin = ('plaster','limewash','limewash','plaster','limewash','cream','plaster','cream')[style]
    if style==7:
        cladding='terracotta'
    elif style==4:
        cladding='brick'
    if zone==1:
        skin, glass, accent = 'brick','glass',TRIM
        wall='FFFFFF'
    elif zone==2:
        skin='limewash'
        cladding='tiles'
    elif zone==6:
        cladding='tiles'
    elif zone==9:
        cladding='terracotta'
    elif zone==10:
        cladding='brick'
    elif zone==13 and roof>6 and style in (0,2,4,6):
        skin=cladding='concrete'
        wall,accent='F9F5EE','938C84'
    side = facade.choice((-1,1))
    if signature:
        style=5
        wall, accent, cladding, enamel = 'FFFFFF','D0DFEA','marble','263744'
        skin, glass = 'marble','glass'
    if shop and width<5.05:
        station = row[0]*row[4]-row[2]*row[3]
        if floor(station/(width+.045))%2:
            side = -side
    w, d = width-.126, depth-.053
    if width<2.38 or depth<.63 or (not shop and roof<2.48):
        return _narrow(b,w,depth,base,roof,shop,wall,accent,glass)
    a = w/2
    # Deep balcony slabs are reserved for the first two floors. A secondary
    # vertical strip reads as a glazed stairwell or a terracotta screen.
    lip = min(d, facade.uniform(1.25,1.79))
    parapet = facade.uniform(.36,.68)
    tower = min(2.19,w*facade.uniform(.204,.334)) if w>4.69 and style!=2 else 0
    main = w-tower
    centre = -side*tower/2
    edge = side*(w-tower)/2
    first = 3.38 if shop else min(3.16,roof*.54)
    if not shop and roof<5.12:
        first=roof
    count = max(0,int((roof-first)/3.1+.5))
    if count and (roof-first)/count < 2.36:
        count-=1
    gap = (roof-first)/count if count else 0
    # Surface thickness conceals the old projected wall texture at grazing
    # angles. Staggered piers and shadow lines define each plot boundary.
    _returns(b,0,base,w,roof-base,.009,.128,wall)
    for k in (-1,1):
        b.box(k*(a-.066),(roof+base)/2,.155,.13,roof-base,.119,accent,back=False)
    if not shop:
        b.panel(0,first/2,.128,w-.17,first,skin,wall)
        entry = _compound(b,w,depth,rng,side,style,wall,accent,enamel,zone,signature)
        xdoor = max(-a+.86,min(a-.86,entry))
        door_h = min(first-.55,2.27)
        _window(b,xdoor,.16,1.25,door_h,True,style,rng,glass,zone)
        if d>.91:
            b.box(xdoor,.119,.34,1.61,.135,.494,IVORY)
        for k in (-1,1):
            length = a-k*xdoor-.99
            if length>1.01:
                cx = k*(a-.155-length/2)
                ww,hh=min(2.44,length-.145),min(1.42,first-1.235)
                _window(b,cx,.88,ww,hh,False,style,rng,glass,zone,True)
                if zone!=9 and style in (0,2,4) and first>2.79 and depth>1.18:
                    _hood(b,cx,1.01+hh,ww+.12,d,accent)
        # Porch columns, tiled bases, and a cast rain hood.
        z = min(lip-.067,d-.43,depth*.45 if signature else depth)
        if z>.49:
            for k in (-1,1):
                x = k*(a-.219)
                if style==1:
                    b.pole((x,.03,z),(x,first-.12,z),.133,TRIM,8)
                    b.box(x,.21,z,.314,.423,.307,accent)
                else:
                    b.box(x,first/2,z,.232,first,.232,wall)
                    b.panel(x,.42,z+.122,.23,.8,'marble')
                b.box(x,first-.23,z,.32,.142,.291,TRIM)
            if style==1:
                _arch(b,0,first-.51,z+.12,w-.45,.31,IVORY)
        if (signature or zone in (14,15)) and d>1.33 and w>5.25:
            for k in (-1,1):
                b.plant(k*(a-.69),.086,depth*.39,.75)
                if zone in (14,15) and w>6.3:
                    b.plant(k*(a-1.285),.08,depth*.39,.75)
        elif d>1.35 and w>4.5:
            b.plant(-side*(a-.68),.068,min(d*.52,1.19),.93)
        b.box(0,first-.095,lip/2,w,.167,lip,wall)
        _flat(b,0,first-.098,lip+.006,w,.071,accent)
    screen=(style==6 or zone==7) and zone!=10 and tower and count
    if tower and count:
        _returns(b,edge,first,tower,roof-first,.128,.374,accent)
        # Side casings reach past the continuous string course at each level.
        for k in (-1,1):
            b.box(edge+k*(tower/2-.054),(roof+first)/2,.316,.108,roof-first,.385,
                  TRIM if style in (3,5,6) else accent,back=False)
        if style in (3,7):
            for k in (-1,0,1):
                x=edge+k*tower*.284
                b.box(x,(roof+first)/2+.343,.539,.082,roof-first+.686,.136,
                      accent if style==3 else '8B583E')
            b.box(edge,roof+.697,.307,tower,.136,.597,TRIM)
    for j in range(count):
        y, upper = first+gap*j, first+gap*(j+1)
        light = j>=2 or count>=4
        b.panel(centre,(upper+y)/2,.128,main,gap,skin,wall)
        if tower:
            if signature or zone==10:
                b.panel(edge,y+gap*.5,.383,tower-.115,gap,'glass','62C3FF' if signature else '509AFD')
                for k in (-1,1):
                    _flat(b,edge+k*tower*.415,y+gap*.5,.401,.051,gap,wall)
                _flat(b,edge,y+gap*.5,.404,.041,gap,enamel)
            elif screen:
                b.panel(edge,y+gap*.5,.374,tower-.12,gap,'glass3')
                _screen(b,edge,y+.078,tower-.17,gap-.146,.427,TRIM,accent)
                b.box(edge,y+.041,.324,tower,.117,.398,wall)
            else:
                b.panel(edge,(upper+y)/2,.374,tower-.119,gap,cladding)
                b.panel(edge,y+gap*.54,.386,tower*.54,gap*.61,
                        'grille' if style<3 else glass)
            if zone==9 and not signature:
                for k in (-.39,.39):
                    _flat(b,edge+tower*k,y+gap*.49,.431,.068,gap*.89,'C36C47')
                for i in range(4):
                    _flat(b,edge,y+gap*.13+i*.099,.408,tower*.62,.066,'B65439')
            if j==0 and seed%3 and not (signature or screen) and style not in (3,7) and tower>1.16:
                b.box(edge,y+1.97,.48,.86,.55,.204,IVORY)
                b.panel(edge,y+1.97,.589,.85,.524,'ac')
                b.box(edge,y+1.656,.47,.91,.055,.265,SHADE)
                k=edge-side*.463
                b.pole((k,y+1.821,.41),(k,y+.21,.41),.021,'EEE3CF',4)
                b.pole((k,y+.21,.41),(edge,y+.11,.41),.021,'EEE3CF',4)
            elif not (screen or signature):
                _flat(b,edge,y+gap*.53,.394,tower*.56,.06,enamel)
        balcony = (j==0 and (style!=2 or w<4.9)) or (style not in (2,4,6) and j<3)
        reach = lip if balcony else min(.53,d)
        bw = main-.16
        if balcony:
            b.box(centre,y+.034,reach/2,bw,.068,reach,IVORY)
            _rail(b,centre,bw-.069,y+.068,reach-.062,style,accent,enamel,light,signature)
        n = 2 if main>4.2 else 1
        pitch = (main-.39)/n
        for k in range(n):
            x = centre+(k+.5-n/2)*pitch
            door = balcony and k==(n-1 if side>0 else 0)
            bottom = .128 if door else (.34 if zone==1 else .76)
            h = min(2.37,gap-.25)-bottom
            if signature:
                b.panel(x,y+gap*.465,.159,pitch-.088,gap*.81,'glass','79C9FF')
                _flat(b,x,y+gap*.465,.178,.062,gap*.81,wall)
                _flat(b,x,y+gap*.713,.182,pitch-.088,.069,wall)
            elif not balcony and style in (2,6) and pitch>1.92:
                _bay(b,x,y+bottom,min(pitch*.8,2.55),h,enamel,glass)
            else:
                ww=min(pitch*.76,2.14)
                _window(b,x,y+bottom,ww,h,door,style,rng,glass,zone)
                if not balcony and zone!=9 and style in (0,4) and gap>2.79:
                    _hood(b,x,y+bottom+h+.071,ww+.168,d,accent)
        if not light and balcony:
            if style in (0,1) and gap>2.76:
                _arch(b,centre,upper-.606,reach-.089,bw-.057,.382,wall)
            if style in (0,1,3):
                for k in (-1,1):
                    b.box(centre+k*(bw/2-.083),y+gap*.5,reach-.127,.138,gap-.13,.156,wall)
            elif style in (5,7) and bw>3.16:
                # A deep C-shaped render band wraps one edge of each balcony.
                k=side if style==7 or j==0 else -side
                x=centre+k*(bw/2-.105)
                b.box(x,y+gap*.5,reach*.59,.19,gap,reach*.82,accent)
                b.box(x-k*(bw*.2-.094),upper-.192,reach-.104,bw*.4,.35,.238,accent)
            if (j==0 or seed%3==0) and reach>.94:
                b.plant(centre-side*(bw/2-.54),y+.07,reach-.485,.82)
            if bw>3.3 and style in (1,2,4) and rng.random()<.56:
                for i in range(3):
                    h=rng.uniform(.41,.72)
                    _flat(b,centre+side*(i*.43-.15),y+1.055-h/2,reach-.014,.394,h,rng.choice(LINEN))
        b.box(centre,upper-.121,reach/2,main-.04,.216,reach,wall)
        _flat(b,centre,upper-.159,reach+.009,main-.042,.073,accent)
    if not count and roof>first+.04:
        b.panel(0,(roof+first)/2,.133,w-.16,roof-first,'tiles',wall)
        if roof>first+.56:
            b.panel(0,(roof+first)/2,.142,w*.67,(roof-first)*.56,'grille')
    # Rooftop terrace and offset tank. The return at each end is visible on
    # approach, particularly along low houses seen above the compound wall.
    cap=max(.4,lip-.072)
    b.box(0,roof+.026,lip/2,w,.071,lip,TRIM)
    height=.64 if style in (0,1) else parapet
    b.box(0,roof+height/2,cap-.04,w-.051,height,.093,wall)
    _flat(b,0,roof+height-.11,cap+.013,w-.053,.078,accent)
    b.box(0,roof+height,cap-.048,w,.075,.162,accent)
    for k in (-1,1):
        b.box(k*(a-.072),roof+height/2,cap/2,.097,height,cap-.07,wall)
    if zone in (2,6):
        b.panel(0,roof+height*.5,cap+.011,w-.056,height,'limewash',wall)
        for k in (-1,1):
            for j in range(3):
                _flat(b,k*(a-.172-.061*j),(roof+base)/2,.224,.035,roof-base,
                      '76AAC7' if zone==6 else accent)
    if w>4.71 and not signature and seed%5 in (0,1,3):
        span=min(w*.59,3.95)
        _terrace(b,-side*(a-span/2-.173),span,roof,cap-.162,style,wall,accent,glass)
    if lip>1.22 and seed%4==0 and count<=2:
        radius=min(.493,(cap-.221)*.5)
        _tank(b,side*(a-.762),roof+.062,(cap-.11)/2,radius,rng)
    # Exposed rainwater downpipe and its offset below the terrace.
    px = -side*(a-.066)
    if roof>base+.41:
        b.pole((px,base+.064,.257),(px,roof-.18,.257),.039,'BEB8AA',6)
        b.pole((px,roof-.194,.257),(px,roof-.058,.338),.039,'C5BFB0',6)


def tuple_key(row):
    return '|'.join(f'{row[i]:.4f}' for i in (1,3,4,8))

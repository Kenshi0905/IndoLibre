# SPDX-License-Identifier: AGPL-3.0-or-later
"""Street-facing residential elevations for the Dr Tonpe Road Blender pass.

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
)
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


def _window(b, x, y, w, h, door, style, rng, low=False):
    """Deep frames, coloured curtains, glazing, transoms and sill."""
    frame = ('544038', '4A3932', '6B5947', 'C4BFAD', '3A4A50', 'ECDFCA')[style]
    b.box(x,y+h/2,.146,w,h,.085,frame)
    clear = w-.11
    bays = 1 if door and w < 1.48 else (3 if w > 2.08 else 2)
    for j in range(bays):
        a = x+(j+.5-bays/2)*clear/bays
        if door and j == 0 and style in (0,1,2):
            b.panel(a,y+h/2,.194,clear/bays-.032,h-.15,'timber')
            b.box(a+.3*clear/bays,y+h*.48,.214,.035,.21,.04,BRASS)
        else:
            textile = rng.random() < .31
            b.panel(a,y+h/2,.194,clear/bays-.032,h-.15,
                    'curtain' if textile else 'glass',rng.choice(('F4DFC7','E5F0ED','FFFFFF')))
    _flat(b,x,y+h*.8,.201,w,.048,frame)
    if not door:
        b.box(x,y-.032,.24,w+.112,.073,.278,IVORY)
        if low or style in (0,1):
            for j in range(5):
                _flat(b,x,y+h*(j+1)/6,.217,w-.04,.024,SHADE)
            for j in (-.28,0,.28):
                _flat(b,x+j*w,y+h/2,.219,.019,h-.02,SHADE)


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


def _compound(b, w, depth, rng, handed, style, wall, accent, enamel, signature=False):
    """Driveway, sliding or paired gates, low compound walls and entry lamps."""
    a = w/2
    z = depth-.13 if not signature else max(.48,depth-min(.94,depth*.33))
    gate = min(w-.57,rng.uniform(2.56,3.45))
    centre = handed*(a-gate/2-.28)*(0 if style==1 else .95)
    top = rng.uniform(1.46,1.91)
    masonry = top*rng.uniform(.45,.71)
    # The ramp runs under both gate leaves and meets the front edge at grade.
    if signature:
        gate, centre, top, masonry = min(w-.59,3.76),0,1.82,1.21
        _forecourt(b,w,depth)
    else:
        b.box(0,-.071,z/2,w,.27,z,'968579')
    l, r = centre-gate/2, centre+gate/2
    for j in range(0 if signature else 6):
        x1 = l+j*gate/6+.011
        x2 = x1+gate/6-.022
        b.face([(x1,.012,depth),(x2,.012,depth),(x2,.076,z-.19),(x1,.076,z-.19)],
               'BE9678' if j%2 else 'CDBEA6')
    for side, x in [(-1,l-.112),(1,r+.112)]:
        # Entry pillar with a contrasting stone inset and a frosted lantern.
        b.box(x,top/2,z-.041,.223,top+.19,.237,wall)
        b.panel(x,top/2,z+.084,.155,top-.14,'stone')
        b.box(x,top+.125,z-.041,.294,.069,.29,accent)
        b.box(x,top+.238,z-.041,.147,.16,.15,'FDE5A4')
        b.box(x,top+.325,z-.041,.192,.035,.19,enamel)
        u, v = (-a,l-.224) if side<0 else (r+.224,a)
        if v-u < .095:
            continue
        m, span = (u+v)/2, v-u
        b.box(m,masonry/2-.065,z-.04,span,masonry+.13,.146,wall)
        if signature:
            b.panel(m,masonry/2,z+.04,span,masonry,'marble','E8F1FE')
        elif style in (1,2,3,5):
            b.panel(m,masonry/2,z+.04,span,masonry,'plaster',
                    'CEC1DD' if style in (1,2) else 'A7CBE1')
        else:
            b.panel(m,masonry/2,z+.04,span,masonry,'stone')
        b.box(m,masonry,z-.04,span,.081,.205,TRIM)
        _flat(b,m,.135,z+.045,span,.19,accent)
        for i in range(2):
            _flat(b,m,masonry+.19+i*.19,z-.03,span,.038,enamel)
        for i in range(ceil(span/.39)):
            _flat(b,u+(i+.5)*span/ceil(span/.39),masonry+.19,z-.022,.03,.38,enamel)
        if span>.54:
            b.box(m,masonry*.79,z+.075,.32,.17,.061,enamel)
            _flat(b,m,masonry*.79,z+.111,.21,.026,BRASS)
        # Perpendicular return keeps the boundary continuous beside the porch.
        b.box(side*(a-.061),masonry*.46,(z+.12)/2,.117,masonry*.98,z-.12,wall)
    if signature:
        _iron_gates(b,gate,z,top)
        return centre
    for side in (-1,1):
        x = centre+side*gate/4
        leaf = gate/2-.024
        if style in (1,4):
            b.panel(x,(top+.09)/2,z-.026,leaf,top-.11,'gate')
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
    width, seed, _, roof, depth = row[5:10]
    base = 3.38 if shop else 0
    if width<2.38 or depth<.63 or roof<=base+.06:
        return
    rng = Random(int(seed))
    signature = not shop and seed==130071
    # A long shop-house may have two separately named units. Both rows
    # inherit the same wall orientation, base and roof. Use those values for
    # shared paint and slab depth, but vary curtains, laundry and fittings.
    facade = Random(tuple_key(row)) if shop else rng
    style = facade.randrange(6)
    wall, accent, cladding, enamel = facade.choice(FINISHES)
    side = facade.choice((-1,1))
    if signature:
        style=5
        wall, accent, cladding, enamel = 'FFFFFF','D0DFEA','marble','263744'
    if shop and width<5.05:
        station = row[0]*row[4]-row[2]*row[3]
        if floor(station/(width+.045))%2:
            side = -side
    w, d = width-.126, depth-.053
    a = w/2
    # Deep balcony slabs are reserved for the first two floors. A secondary
    # vertical strip reads as a glazed stairwell or a terracotta screen.
    lip = min(d, facade.uniform(1.25,1.79))
    parapet = facade.uniform(.36,.68)
    tower = min(1.79,w*.273) if w>4.69 else 0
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
    b.box(0,(roof+base)/2,.066,w,roof-base,.111,wall)
    for k in (-1,1):
        b.box(k*(a-.066),(roof+base)/2,.155,.13,roof-base,.119,accent)
    if not shop:
        b.panel(0,first/2,.128,w-.17,first,'plaster',wall)
        entry = _compound(b,w,depth,rng,side,style,wall,accent,enamel,signature)
        xdoor = max(-a+.86,min(a-.86,entry))
        door_h = min(first-.55,2.27)
        _window(b,xdoor,.16,1.25,door_h,True,style,rng)
        if d>.91:
            b.box(xdoor,.119,.34,1.61,.135,.494,IVORY)
        for k in (-1,1):
            length = a-k*xdoor-.99
            if length>1.01:
                cx = k*(a-.155-length/2)
                _window(b,cx,.88,min(2.44,length-.145),min(1.42,first-1.235),
                        False,style,rng,True)
        # Porch columns, tiled bases, and a cast rain hood.
        z = min(lip-.067,d-.43,depth*.45 if signature else depth)
        if z>.49:
            for k in (-1,1):
                x = k*(a-.219)
                b.box(x,first/2,z,.232,first,.232,wall)
                b.panel(x,.42,z+.122,.23,.8,'marble')
                b.box(x,first-.23,z,.32,.142,.291,TRIM)
            if style==1:
                _arch(b,0,first-.51,z+.12,w-.45,.31,IVORY)
        if signature and d>1.33 and w>5.25:
            for k in (-1,1):
                b.plant(k*(a-.69),.086,depth*.39,.75)
        elif d>1.35 and w>4.5:
            b.plant(-side*(a-.68),.068,min(d*.52,1.19),.93)
        b.box(0,first-.095,lip/2,w,.167,lip,wall)
        _flat(b,0,first-.098,lip+.006,w,.071,accent)
    if tower and roof>first+.36:
        b.box(edge,(roof+first)/2,.243,tower-.052,roof-first,.246,accent)
    for j in range(count):
        y, upper = first+gap*j, first+gap*(j+1)
        light = j>=2 or count>=4
        if signature:
            b.panel(centre,(upper+y)/2,.128,main-.11,gap,'marble')
        else:
            b.panel(centre,(upper+y)/2,.128,main-.11,gap,'cream' if style==2 else 'plaster',wall)
        if tower:
            b.panel(edge,(upper+y)/2,.374,tower-.119,gap-.05,cladding)
            if signature:
                b.panel(edge,y+gap*.5,.383,tower*.82,gap-.16,'glass','62C3FF')
                for k in (-1,1):
                    _flat(b,edge+k*tower*.415,y+gap*.5,.401,.051,gap,wall)
                _flat(b,edge,y+gap*.5,.404,.041,gap,enamel)
            else:
                b.panel(edge,y+gap*.54,.383,tower*.54,gap*.61,'grille' if style<3 else 'glass')
            if j==0 and seed%3 and not signature:
                b.box(edge,y+1.97,.48,.86,.55,.204,IVORY)
                b.panel(edge,y+1.97,.589,.85,.524,'ac')
                b.box(edge,y+1.656,.47,.91,.055,.265,SHADE)
            else:
                _flat(b,edge,y+gap*.53,.394,tower*.56,.06,enamel)
        balcony = j==0 or (style not in (2,4) and j<3)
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
            bottom = .128 if door else .76
            h = min(2.37,gap-.25)-bottom
            if signature:
                b.panel(x,y+gap*.465,.159,pitch-.088,gap*.81,'glass','79C9FF')
                _flat(b,x,y+gap*.465,.178,.062,gap*.81,wall)
                _flat(b,x,y+gap*.713,.182,pitch-.088,.069,wall)
            else:
                _window(b,x,y+bottom,min(pitch*.76,2.14),h,door,style,rng)
        if not light and balcony:
            if style in (0,1) and gap>2.76:
                _arch(b,centre,upper-.606,reach-.089,bw-.057,.382,wall)
            if style in (0,1,3):
                for k in (-1,1):
                    b.box(centre+k*(bw/2-.083),y+gap*.5,reach-.127,.138,gap-.13,.156,wall)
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
    height=parapet
    b.box(0,roof+height/2,cap-.04,w-.051,height,.093,wall)
    _flat(b,0,roof+height-.11,cap+.013,w-.053,.078,accent)
    b.box(0,roof+height,cap-.048,w,.075,.162,accent)
    for k in (-1,1):
        b.box(k*(a-.072),roof+height/2,cap/2,.097,height,cap-.07,wall)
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

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Street-level shops for the Dr Tonpe Road Blender scene.

The shop plane, road-facing normal, span and free pavement depth are fixed
by the Cuttack placement pass. The local origin sits on that plane at grade.
"""
from random import Random

INKS = ('862628','1A3562','104D40','56253C','9A231C','26313B',
        'AA5228','336372','43214F','24417C','B93528','182522')
STOCK = ('phones','shelves','snacks','snacks','sweets','fabric',
         'books','fabric','shelves','produce','boxes','boxes')
SWATCH = ('C6632C','307883','CB9B4F','C04448','627A3F','8671A6','E1B268','358291')
IRON, BLACK, STEEL, WOOD = '3F4646','222224','838581','795036'
IVORY, BRASS, COOL, WARM = 'EBDCC0','C59955','E6FAFF','FFECB2'


class Shop:
    """Fit a 1.56 m-deep kit to each clearance. Kiosks extend behind the plane."""
    def __init__(self, b, row):
        _,_,_,_,_, width,seed,_,roof,depth,kiosk,kind = row
        self.b,self.r,self.kind,self.kiosk = b,Random(seed),int(kind),kiosk
        self.w = width-.10
        self.z0 = -.465 if kiosk else .025
        self.d = min(1.,(depth-.02-self.z0)/1.56)
        self.h = min(1.,(roof-.03)/3.35)
        self.back = -1.19 if kiosk else .014
        self.left = self.r.choice((-1,1))
        self.formal = kind in (0,1,8,11) or (kind in (4,5,6,7) and not kiosk and seed%4)
        self.tone = self.r.choice(('639593','B57757','D3BB8F','AC6853','899692','D3BB98','889DAC','9D995B'))
        self.ink = INKS[(seed>>7)%len(INKS)]
        self.trim = self.r.choice((IVORY,BRASS,'A8B1AE','D3BEA4','BA7C44'))
        self.light = WARM if kind in (2,3,4,5,8) else COOL
        self.sign_base = self.r.uniform(2.48,2.63)
        self.floor = self.r.uniform(.175,.235)

    def point(self,p):
        x,y,z=p
        return x,y*self.h,self.z0+z*self.d

    def box(self,x,y,z,w,h,d,c):
        self.b.box(*self.point((x,y,z)),w,h*self.h,d*self.d,c)

    def panel(self,x,y,z,w,h,name,c='FFFFFF'):
        self.b.panel(*self.point((x,y,z)),w,h*self.h,name,c)

    def face(self,pts,c,name=None):
        self.b.face([self.point(p) for p in pts],c,name)

    def rod(self,p,q,r,c):
        self.b.pole(self.point(p),self.point(q),r*min(1.,self.d*1.4),c,6)


def shell(s):
    """Stepped plinth, ceiling, deep jambs, teller recess and shadow bands."""
    b,w,a,k,t,f=s.box,s.w,s.w/2,s.back,s.sign_base,s.floor
    b(0,f/2-.025,(k+1.12)/2,w,f+.05,1.12-k,'786B5C')
    b(0,f-.02,(k+1.14)/2,w,.04,1.14-k,IVORY)
    s.panel(0,f*.43,1.123,w-.03,f*.71,'stone')
    if not s.kiosk:
        b(0,f*.22,1.31,w-.10,f*.66,.365,'9B907D')
        b(0,f*.54,1.31,w-.09,.032,.382,'CEBEA6')
    # The back wall is darker than the sunlit outer frame. Tall opaque
    # returns let the player see the interior from oblique driving angles.
    b(0,(f+t)/2,k+.045,w-.03,t-f,.09,'372F2C')
    b(0,t-.038,(k+.86)/2,w,.10,.86-k,'584E43')
    texture=s.r.choice(('metal','timber','plaster')) if s.kiosk else s.r.choice(('tiles','marble','stone','plaster','brick'))
    for side in (-1,1):
        x=side*(a-.091)
        b(x,(f+t)/2,(k+.70)/2,.16,t-f,.70-k,s.tone)
        # Both end walls have correctly oriented siding, including the
        # end seen first when driving parallel to the row of kiosks.
        u,v=(.67,k+.045) if side>0 else (k+.045,.67)
        X=side*(a-.009)
        s.face([(X,f,u),(X,f,v),(X,t,v),(X,t,u)],'D4CCBF',texture)
        b(x,(t+f)/2,.745,.175,t-f,.13,IRON)
        s.panel(x,(t+f)/2,.814,.14,t-f-.055,texture)
        b(x,f+.155,.763,.18,.31,.144,s.trim)
        if s.kiosk:
            for y in (f+.10,1.89,t-.12):
                b(side*(a-.012),y,(k+.69)/2,.045,.047,.69-k,IRON)
            for j in range(4):
                b(side*(a-.006),1.34,k+.13+j*.418,.032,2.17,.038,s.trim if j%3==0 else STEEL)
        else:
            b(x-side*.115,(t+f)/2,.736,.035,t-f,.075,s.trim)
    # A small switch box and conduit beside the shutter.
    x=s.left*(a-.095)
    b(x,1.57,.845,.128,.20,.059,'B5AF9D')
    b(x,1.595,.878,.085,.074,.016,IRON)
    b(x,(1.67+t)/2,.836,.022,t-1.67,.025,STEEL)
    if s.kiosk:
        roof=s.r.choice((STEEL,'4A7279','908579','465A61'))
        b(0,t+.04,(k+.99)/2,w+.03,.13,.99-k,roof)
        b(0,t+.117,(k+.99)/2,w,.029,.99-k,BLACK)
        # Corrugated ridges, folded seams, turned-up rear edge.
        pitch=(w-.09)/18
        for i in range(18):
            x=(i-8.5)*pitch
            s.face([(x-.03,t+.132,1.),(x,t+.162,1.),
                    (x,t+.162,k),(x-.03,t+.132,k)],roof)
            s.face([(x,t+.162,1.),(x+.03,t+.132,1.),
                    (x+.03,t+.132,k),(x,t+.162,k)],STEEL)
        b(0,t+.12,k+.014,w,.13,.046,roof)


def fascia(s):
    """Painted light boxes, offset trim, soffit lamps and the shop's own sign."""
    b,w,a,t=s.box,s.w,s.w/2,s.sign_base
    h=min(3.266-t,s.r.uniform(.606,.78),w*.21)
    y=t+h*.5
    frame=s.r.choice((s.ink,IRON,WOOD,'342F2B'))
    # Long bays keep a legible sign aspect with two flanking panels.
    sign=min(w-.14,h*s.r.uniform(5.0,6.7))
    b(0,y,.768,w,h+.066,.213,frame)
    b(0,y,.883,sign+.07,h+.018,.052,s.trim)
    s.b.sign(*s.point((0,y,.918)),sign,h*s.h)
    b(0,t+h+.044,.79,w+.037,.052,.38,s.trim)
    b(0,t-.039,.79,w-.025,.045,.33,'493F35')
    if w-sign>.49:
        for side in (-1,1):
            x=side*(w+sign)/4
            span=(w-sign)/2-.114
            s.panel(x,y,.879,span,h-.047,'timber' if s.formal else STOCK[s.kind])
            for j in (-.35,.35):
                b(x+j*span,y,.895,.035,h-.036,.033,s.trim)
    for side in (-1,1):
        x=side*w*.245
        b(x,t-.126,.491,w*.38,.078,.089,IRON)
        b(x,t-.146,.520,w*.355,.058,.061,s.light)
        if s.formal:
            s.rod((x,t+h+.032,.90),(x,t+h+.015,1.249),.018,BLACK)
            b(x,t+h-.01,1.244,.25,.069,.138,IRON)
            b(x,t+h-.045,1.238,.22,.014,.115,s.light)
    if not s.kiosk:
        b(0,t+.04,.36,w,.117,.685,s.tone)
        # A return panel encloses the void behind the sign.
        for side in (-1,1):
            b(side*(a-.062),y,.361,.105,h+.04,.68,frame)


def canopy(s):
    """Several silhouettes: fixed chajja, tarpaulin, tin roof, scalloped cloth."""
    b,t=s.box,s.sign_base
    mode=s.r.choice((0,0,1,2)) if s.formal else s.r.choice((1,2,2,3,4))
    w=s.w-.075
    a=w/2
    tail=s.r.uniform(1.34,1.51)
    tip=t-(.095 if mode==0 else s.r.uniform(.245,.32))
    base=t-.068
    tone=s.r.choice((s.ink,s.tone,'227572','A75334','7A302F','B98532','365F7C','546947'))
    if mode==0:
        b(0,tip,(tail+.79)/2,w,.105,tail-.79,s.trim)
        b(0,tip-.012,tail,w,.044,.023,s.ink)
    else:
        count=min(28,int(w/.191)) if mode==1 else min(21,2*int(w/.83)+1)
        for j in range(count):
            x=-a+w*j/count
            u=x+w/count
            c=tone
            if mode==1:
                c=STEEL if j%2 else '6D7778'
            if mode==3 and j%2:
                c=IVORY
            if mode==4 and j in (1,count-2):
                c=s.trim
            s.face([(x,tip,tail),(u,tip,tail),(u,base,.79),(x,base,.79)],c)
            if mode==1:
                s.face([(x,tip,tail),(x,base,.79),(x,base+.046,.79),(x,tip+.046,tail)],STEEL)
            elif mode==3:
                s.face([(x,tip-.086,tail),((x+u)/2,tip-.15,tail),
                        (u,tip-.086,tail),(u,tip,tail),(x,tip,tail)],c)
            else:
                s.face([(x,tip-.119,tail),(u,tip-.119,tail),(u,tip,tail),(x,tip,tail)],c)
        b(0,tip-.015,tail-.012,w,.037,.044,s.trim if mode==4 else IRON)
        if mode==2:
            b(0,tip-.098,tail+.003,w,.024,.018,s.trim)
    for side in (-1,1):
        x=side*(a-.084)
        s.rod((x,base-.045,.78),(x,tip-.035,tail-.042),.022,STEEL)
        if s.kiosk and mode in (2,3):
            s.rod((x,.013,tail-.055),(x,tip-.03,tail-.055),.027,IRON)
        else:
            s.rod((x,tip-.35,.80),(x,tip-.032,tail-.13),.018,IRON)


def racks(s):
    b,k,w,t,f=s.box,s.back,s.w-.42,s.sign_base-.12,s.floor
    texture=STOCK[s.kind]
    n=min(5,max(2,int(w/1.56+.5)))
    bay=w/n
    for j in range(n):
        x=(j-(n-1)/2)*bay
        name=texture
        if j%2:
            name={3:'drinks',4:'snacks',9:'shelves',10:'metal',11:'shelves'}.get(s.kind,texture)
        s.panel(x,(t+f)/2,k+.103,bay-.057,t-f-.055,name,s.r.choice(('D3C5B5','B1A595','D0CFC9')))
        # Shadowed top of each tier, with a bright front edge.
        for i in range(5):
            y=f+.04+i*(t-f-.085)/4
            b(x,y,k+.166,bay-.037,.034,.167,WOOD if s.kind in (2,4,5,7) else STEEL)
            s.panel(x,y-.05,k+.111,bay-.053,.058,name,'473A32')
        b(x-bay/2,(f+t)/2,k+.15,.051,t-f,.173,IRON)
    # A folded shutter lets some units trade through just one bay.
    if not s.formal and s.r.random()<.31:
        sw=min(w*.28,1.43)
        x=-s.left*(w-sw)/2
        s.panel(x,(f+t)/2,.589,sw,t-f,'shutter',s.tone)
        for i in (-1,1):
            b(x+i*(sw/2-.022),(f+t)/2,.60,.043,t-f,.064,IRON)
        b(x,f+.043,.614,sw,.086,.047,STEEL)
    else:
        lift=s.r.uniform(.105,.27)
        s.panel(0,t-lift*.5,.594,w,lift,'shutter','C4BCAD')
        b(0,t-lift,.598,w,.041,.064,STEEL)


def entrance(s):
    """Narrow glazed entrance with a pull bar, gaskets and a kick strip."""
    width=min(1.15,s.w*.266)
    x=-s.left*(s.w/2-.236-width*.5)
    b,t,f=s.box,s.sign_base-.102,s.floor
    b(x,f+.021,.743,width+.05,.042,.40,STEEL)
    if not s.formal:
        # An open entrance, a recessed side fridge or a hanging curtain.
        if s.kind in (3,4,9):
            w=width*.79
            b(x,1.147,.46,w,1.848,.511,s.ink)
            s.panel(x,1.14,.721,w-.083,1.567,'drinks')
            b(x,1.977,.723,w-.04,.145,.041,s.light)
            for y in (.363,.745,1.127,1.509,1.89):
                b(x,y,.735,w-.07,.027,.026,STEEL)
            b(x+s.left*(w/2-.056),1.285,.76,.035,.66,.041,IVORY)
        elif s.kind in (5,7):
            s.panel(x,t-.71,.573,width-.07,1.42,'curtain',s.tone)
            for i in range(4):
                b(x+width*(i-1.5)/4,t-.72,.59,.037,1.47,.063,s.r.choice(SWATCH))
        elif s.d>.70:
            s.b.plant(*s.point((x,f+.045,.744)),.71)
        return width
    # Satin metal frame with a slightly offset second pane in wide bays.
    b(x,(t+f)/2,.651,width,t-f,.096,IRON)
    s.panel(x,(t+f)/2,.706,width-.09,t-f-.15,'glass')
    for sign in (-1,1):
        b(x+sign*(width-.067)/2,(t+f)/2,.721,.042,t-f,.046,s.trim)
    for y in (f+.083,t-.25):
        b(x,y,.725,width,.055,.054,STEEL)
    b(x,1.185,.719,width-.083,.04,.015,s.ink)
    b(x,1.238,.719,width-.083,.009,.015,s.trim)
    handle=x+s.left*(width/2-.145)
    s.rod((handle,.93,.81),(handle,1.50,.81),.022,s.trim)
    for y in (.981,1.45):
        b(handle,y,.764,.034,.046,.103,s.trim)
    if s.d>.68 and s.r.random()<.53:
        # Mat on the landing; the open display area stays clear.
        b(x,f+.016,.991,width-.10,.021,.27,'725743')
    return width


def phone(s,x,w,z,y):
    # Leaning sample handsets, propped up on their own cradles.
    b=s.box
    for j in range(5):
        u=x+(j-2)*w/5
        b(u,y+.013,z,.169,.026,.115,IVORY)
        c=s.r.choice(('24293C','18333D','1F2B34','4A2925'))
        b(u,y+.14,z,.133,.248,.022,c)
        s.panel(u,y+.148,z+.014,.118,.206,'glass',s.r.choice(SWATCH))
        s.panel(u,y+.152,z+.016,.081,.023,'metal',s.light)
    # Ribbon of packaged accessories clipped to a hook.
    tx=x+w*.404
    for k in range(4):
        s.panel(tx,y+.42+k*.185,z-.23,w*.109,.162,'phones')


def precious(s,x,w,z,y):
    # Velvet display busts with linked chains; the optical variant has
    # rectangular lenses, highlights, outer rims and a narrow bridge.
    gold=s.kind==8
    b=s.box
    n=min(5,max(3,int(w/.54)))
    for j in range(n):
        u=x+(j-(n-1)/2)*w/n
        r=min(.196,w/n*.39)
        b(u,y+.024,z,2*r,.048,.166,'4B302E' if gold else IVORY)
        if gold:
            h=s.r.uniform(.286,.41)
            outline=[(-.53,.01),(.53,.01),(1,.71),(.49,.85),(.37,1),(-.37,1),(-.49,.85),(-1,.71)]
            s.face([(u+a*r,y+.041+bias*h,z) for a,bias in outline],s.r.choice(('311F29','301F25','302736','443030')))
            for side in (-1,1):
                p=(u,y+h*.316,z+.014)
                q=(u+side*r*.456,y+h*.524,z+.012)
                t=(u+side*r*.72,y+h*.86,z+.008)
                s.face([p,q,t,(t[0]-.012*side,t[1],t[2]),(q[0]-.019*side,q[1],q[2]),(u,y+h*.37,z+.014)],'FFDB79')
            s.face([(u,y+h*.222,z+.016),(u+.033,y+h*.31,z+.016),
                    (u,y+h*.381,z+.016),(u-.033,y+h*.31,z+.016)],'FFF1B7')
        else:
            h=s.r.uniform(.103,.25)
            b(u,y+h*.5,z-.037,.038,h,.041,STEEL)
            b(u,y+h,z-.018,r*1.8,.022,.034,BRASS)
            for side in (-1,1):
                dx=u+side*r*.532
                b(dx,y+h,z,r*.849,.108,.025,BLACK)
                s.panel(dx,y+h,z+.017,r*.742,.084,'glass','A5C6D5')


def meal(s,x,w,z,y):
    b=s.box
    if s.kind==3:
        # Lidded steel chai urn with banding, legs, side ears and a tap.
        r=.146
        u=x-w*.276
        for h,ht,radius,col in ((0,.076,.126,IRON),(.074,.37,r,'A5A79D'),(.42,.04,r+.012,STEEL),(.46,.055,.105,s.trim),(.51,.039,.03,IRON)):
            s.rod((u,y+h,z),(u,y+h+ht,z),radius,col)
        b(u,y+.155,z+.185,.04,.033,.092,BLACK)
        for t in (-1,1):
            b(u+t*r,y+.394,z,.094,.041,.039,IRON)
        for i in range(3):
            u=x+w*(.031+i*.145)
            h=s.r.uniform(.137,.278)
            s.rod((u,y,z),(u,y+h,z),.072,s.r.choice(SWATCH))
            s.rod((u,y+h,z),(u,y+h+.026,z),.081,IVORY)
    else:
        # Low trays of sweets or vegetables in leaning open crates.
        produce=s.kind==9
        for i in range(3):
            u=x+w*(i-1)/3
            c=s.r.choice(('679442','ACC44E','C64020','E49839') if produce else ('D99234','F9CC56','EFC58C','B85223'))
            b(u,y+.042,z,w*.316,.084,.292,WOOD if produce else STEEL)
            s.panel(u,y+.042,z+.148,w*.293,.069,'timber' if produce else 'metal')
            for j in range(3):
                r=min(.091,w*.049)
                v=u+w*(j-1)/10
                h=s.r.uniform(.143,.189)
                s.rod((v,y+.081,z),(v,y+h,z-.027),r,c)
                if j==1:b(v,y+h+.024,z-.042,r*1.41,.06,r*1.19,s.trim)


def wares(s,x,w,z,y):
    if s.kind==0:
        phone(s,x,w,z,y)
    elif s.kind in (1,8):
        precious(s,x,w,z,y)
    elif s.kind in (3,4,9):
        meal(s,x,w,z,y)
    elif s.kind in (5,7):
        # Graduated piles of cloth and contrasting sari borders.
        for j in range(3):
            u=x+w*(j-1)*.316
            for i in range(s.r.randrange(2,6)):
                a=u+s.r.uniform(-.027,.027)
                s.box(a,y+.04+i*.073,z,w*.267,.071,.241,s.r.choice(SWATCH))
                s.panel(a,y+.041+i*.073,z+.123,w*.247,.027,'fabric')
    elif s.kind==11:
        # Leather slip-ons and soles, angled in plan by offsetting the toes.
        for i in range(5):
            u=x+(i-2)*w*.178
            s.box(u,y+.018,z,.153,.036,.27,IRON)
            s.box(u+.012,y+.076,z+.025,.141,.082,.167,s.r.choice((WOOD,'C08A51','363539')))
            s.box(u-.018,y+.067,z-.083,.119,.097,.083,BLACK)
    else:
        for i in range(8):
            u=x+w*(i-3.5)/8
            h=s.r.uniform(.098,.315)
            s.box(u,y+h*.5,z,w*.114,h,.177,s.r.choice(SWATCH))
            s.panel(u,y+h*.5,z+.092,w*.107,h*.81,STOCK[s.kind])


def counter(s,door):
    b,f,t=s.box,s.floor,s.sign_base
    span=s.w-.492-door
    width=min(span-.042,4.15)
    x=s.left*((s.w-width)/2-.251)
    z=.851 if s.kiosk else .815
    h=s.r.uniform(.815,.921)
    top=h+f
    dark=s.r.choice((s.ink,WOOD,IRON,'704B3E'))
    b(x,f+h/2,z,width,h,.53,dark)
    s.panel(x,f+h/2,z+.27,width-.096,h-.109,s.r.choice(('tiles','timber','marble','stone')))
    b(x,f+.04,z+.261,width,.09,.075,BLACK)
    b(x,top-.046,z,width+.078,.092,.604,s.trim)
    b(x,top-.105,z+.291,width,.026,.032,IRON)
    if s.kind in (3,5,6,7,9):
        # Printed food display / texture strips on counter face.
        s.panel(x,f+h*.51,z+.275,width*.86,h*.519,STOCK[s.kind])
    else:
        for i in range(7):
            b(x+width*(i-3)/7,f+h*.478,z+.283,.029,h-.188,.032,s.trim)
    # The showcase is open at eye level. Slim highlights and a return frame
    # convey the glass without requiring sorted transparency or extra draws.
    if s.formal or s.kind==4:
        high=top+(.563 if s.kind in (1,8) else .407)
        for j in (-1,1):
            for side in (-1,1):
                b(x+j*(width*.5-.014),(high+top)/2,z+side*.26,.028,high-top,.028,STEEL)
            b(x+j*(width*.5-.014),high,z,.037,.036,.57,STEEL)
        for side in (-1,1):
            b(x,high,z+side*.26,width,.024,.036,'BDD4CE')
        b(x,high-.021,z-.219,width-.06,.02,.025,s.light)
        b(x,top+.052,z+.267,width-.024,.012,.015,'9EBCBB')
    wares(s,x,width-.12,z+.034,top)
    # Wider shopfronts have extra storage or a secondary display next to
    # the entrance. Keep the door independent from the merchandise.
    free=span-width
    if free>.41:
        u=x-s.left*(width+free)*.50
        count=max(1,int(free/1.5))
        dw=free/count
        for i in range(count):
            v=u+dw*(i-(count-1)*.5)
            b(v,1.214,.478,dw-.084,1.908,.342,s.tone)
            s.panel(v,1.236,.655,dw-.19,1.69,STOCK[s.kind])
            for j in range(5):
                b(v,.405+j*.415,.682,dw-.092,.042,.136,s.trim)
    if s.kind in (3,9,10):
        # Linked sachets hanging from a string along the shop edge.
        x=s.left*(s.w/2-.328)
        s.rod((x,1.412,1.035),(x,t-.036,1.035),.009,BLACK)
        b(x,t-.039,.932,.031,.032,.25,IRON)
        for i in range(5):
            y=1.49+i*.151
            s.panel(x,y,1.041,.112,.149,'snacks')
            s.panel(x+.123,y+.025,1.036,.096,.139,'snacks',s.r.choice(SWATCH))


def make(b,row):
    s=Shop(b,row)
    seed=row[6]
    if seed in (44071001,44071002):
        s.sign_base=2.55
        s.tone='F0D4AE'
    shell(s)
    if seed in (44071001,44071002,11252985,2312225):
        w=s.w-.038
        s.box(0,2.927,.774,w,.789,.221,'E4DCB5')
        s.b.sign(*s.point((0,2.93,.9)),w-.058,.73*s.h)
        if seed==44071002:
            s.panel(.168,1.185,1.241,2.079,.581,'xerox')
            s.box(.168,.797,1.219,.048,.77,.042,IRON)
        if seed==11252985:
            for i in (-1,1):
                s.box(i*(w*.5-.265),1.22,.865,.452,2.43,.27,'E7E0CD')
                s.panel(i*(w*.5-.265),1.21,1.007,.397,1.99,'shelves')
    else:
        fascia(s)
        canopy(s)
    if not s.kiosk and (seed==44071001 or (seed not in (11252985,2312225,44071002) and (seed%7==0 or seed==14539976))):
        t,f,w=s.sign_base-.09,s.floor,s.w-.28
        for i in (-1,1):
            s.panel(i*w*.25,(t+f)/2,.831,w*.5-.02,t-f,'shutter','926340' if seed==44071001 else s.r.choice(('98B4C1','DABFA5','AFB8BB','CBBBA4')))
            s.box(i*w*.25,f+.038,.848,w*.5-.02,.076,.042,IRON)
            s.box(i*w*.25,f+.27,.876,.215,.035,.06,STEEL)
            s.box(i*w*.25,f+.19,.876,.053,.099,.048,BRASS)
        s.box(0,(t+f)/2,.849,.048,t-f,.074,STEEL)
        return
    racks(s)
    counter(s,entrance(s))

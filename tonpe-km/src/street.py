# SPDX-License-Identifier: AGPL-3.0-or-later
"""Local market props for the Blender master. Distances in metres."""
from math import cos,sin,tau,hypot

IRON='3B403F'
ZINC='909997'
TAR='212329'
BRASS='C58737'
SHELL='E6DAB7'


def anchor(path,station,distance):
    """Positive offset is the south side. Local x increases westward."""
    for a,b in zip(path,path[1:]):
        x,y,z=a[:3]
        dx,dz=b[0]-x,b[2]-z
        length=hypot(dx,dz)
        if station <= length:
            t=station/length
            nx,nz=-dz/length,dx/length
            return (x+t*dx-distance*nx, y+t*(b[1]-y)+.099,
                    z+t*dz-distance*nz, nx,nz)
        station-=length
    raise ValueError('Tonpe market lies outside path')


def wire(b,p,q,sag,r=.018,steps=8):
    # Three-sided, continuous, uncapped tube along the span. Joining each
    # pair of rings avoids kinks, end caps and dozens of redundant vertices.
    x,y,z=p
    dx,dy,dz=(v-u for v,u in zip(q,p))
    n=hypot(dx,dz) or 1
    for j in range(steps+1):
        a=j/steps
        yy=y+dy*a-4*sag*a*(1-a)
        ring=[(x+dx*a-dz/n*r*sin(t), yy+r*cos(t), z+dz*a+dx/n*r*sin(t))
              for t in (0,tau/3,tau*2/3)]
        if j:
            for i in range(3):
                b.face([last[i-1],last[i],ring[i],ring[i-1]],TAR)
        last=ring


def post(b):
    # Tapered reinforced concrete, tarred foot, painted warning bands.
    for i in range(4):
        def edge(index,h):
            r=.126-.006*h
            return (r*(1 if index in (1,2) else -1),h,r*(1 if index in (2,3) else -1))
        j=(i+1)%4
        b.face([edge(j,-.62),edge(i,-.62),edge(i,8.62),edge(j,8.62)],'B1AB9C','plaster')
    b.box(0,.04,0,.31,.77,.31,'6D695F')
    for i in range(5):
        b.box(0,.49+i*.14,0,.269,.14,.269,TAR if i%2==0 else 'E7AC35')
    b.box(0,8.62,0,.157,.037,.157,'A79D8F')
    for y,w,d in ((5.69,.245,.35),(5.95,.245,.35),(8.29,.153,1.48)):
        b.box(0,y,0,w,.096,d,IRON)
    for side in (-1,1):
        b.pole((0,7.87,0),(0,8.29,side*.57),.036,ZINC,4)
        # Utility clamps and a stapled vertical conduit.
        b.box(.071*side,3.66,.12,.027,4.01,.026,'69615B')
    for z in (-.64,0,.64):
        bottom=8.61 if z==0 else 8.33
        b.pole((0,bottom,z),(0,bottom+.213,z),.043,'4E3B31',6)
        for h in (.076,.151):
            b.pole((0,bottom+h,z),(0,bottom+h+.038,z),.079,'644838',6)
    b.box(0,2.37,.135,.186,.288,.032,'B55A32')
    b.face([(-.076,2.328,.154),(.076,2.328,.154),(0,2.484,.154)],'F2CD63')
    b.face([(-.011,2.445,.156),(-.032,2.388,.156),(.017,2.388,.156)],TAR)
    b.face([(-.012,2.395,.156),(.02,2.395,.156),(.005,2.347,.156)],TAR)


def transformer(b,L):
    # Distribution transformer cradled between two columns. Pressed cooling
    # ribs, HT bushings, oil tank, fuse cabinet and copper grounding strap.
    x=L/2
    for side in (-1,1):
        b.box(x,3.69,side*.258,L+.41,.153,.103,IRON)
        b.box(x,3.75,side*.258,L+.41,.034,.156,ZINC)
        t=x-side*(x-.105)
        b.pole((t,3.02,0),(t+side*.49,3.68,0),.062,IRON,4)
    b.box(x,4.255,0,1.02,.96,.64,'546966')
    for y in (3.807,4.69,4.753):
        b.box(x,y,0,1.121,.042,.754,'788782')
    for i in range(12):
        u=x+(i-5.5)*.082
        b.box(u,4.235,0,.029,.727,.876,'667C79' if i%3 else '617573')
    b.box(x,4.28,.45,.379,.19,.037,SHELL)
    for i in range(4):
        b.box(x,4.238+i*.031,.47,.307-.017*i,.014,.007,IRON)
    for i in range(3):
        u=x+.348*(i-1)
        b.pole((u,4.76,.174),(u,5.11,.174),.046,'3E312B',6)
        for j in range(4):
            y=4.801+j*.069
            b.pole((u,y,.174),(u,y+.032,.174),.082,'694438',6)
        b.pole((u,5.1,.174),(u,5.18,.174),.024,BRASS,5)
        wire(b,(u,5.17,.174),(0,8.53+(.284 if i==1 else 0),(i-1)*.64),.53+i*.096,.015)
    b.pole((x-.447,5.064,-.29),(x+.447,5.064,-.29),.157,'7D8C89',10)
    for side in (-1,1):
        b.box(x+side*.29,4.865,-.29,.063,.23,.055,ZINC)
    b.box(0,2.277,.211,.492,.647,.227,'5A6B65')
    b.box(0,2.277,.336,.436,.602,.041,'8B9A8E')
    b.box(.16,2.275,.369,.039,.134,.037,IRON)
    for i in range(4):
        b.box(-.071,2.38+i*.038,.36,.217,.016,.028,IRON)
    b.box(.161,1.17,0,.037,2.48,.019,'9F6633')
    wire(b,(0,2.57,.201),(x-.29,3.81,.077),.175,.038)


def network(path,B):
    # The southern T junction is at s845. Poles stay beyond its mouth and
    # away from shop entrances, ambient market props and the 42 m lamps.
    locations=(822.4,851.25,880.6,905.6,907.54,938.5)
    supports=[anchor(path,s,4.92) for s in locations]
    for i,(x,y,z,nx,nz) in enumerate(supports):
        b=B((x,y,z,nx,nz,0,290100+i))
        post(b)
        if i<len(supports)-1:
            X,Y,Z,U,V=supports[i+1]
            if i==3:
                transformer(b,hypot(X-x,Z-z))
            for j,(h,d,sag,r) in enumerate(((8.52,-.64,.39,.016),(8.80,0,.44,.016),
                (8.52,.64,.40,.016),(5.95,.147,.62,.029),(5.69,.147,1.07,.019))):
                # Rotate the far endpoint into this post's basis.
                dx,dz=X+U*d-x,Z+V*d-z
                end=(dx*nz-dz*nx,Y+h-y,dx*nx+dz*nz)
                wire(b,(0,h,d),end,.021 if i==3 else sag*(1+.05*i),r,2 if i==3 else 9)
        if i in (2,4):
            b.box(0,5.36,.17,.273,.36,.155,'4A4E51')
            for j in range(2):
                for k in range(12):
                    def knot(a):
                        return (.187*cos(a),5.19+.267*sin(a),.294+j*.033)
                    wire(b,knot(tau*k/12),knot(tau*(k+1)/12),0,.021,1)
        b.finish('Market feeder '+str(i))

def parasol(b):
    # Stitched segments of fabric bend down to the rim. Each segment sags
    # between ribs and has a contrasting piped, scalloped edge.
    col=('C33D2F','EBAD2C','3E9174','3262A2')*2
    hub=(0,2.598,-.267)
    def point(i,r,height):
        theta=tau*(i/24+.021)
        return r*cos(theta),height,-.267+r*sin(theta)
    b.pole((0,.75,-.267),hub,.028,'A79577',7)
    b.pole(hub,(0,2.67,-.267),.041,BRASS)
    for i in range(24):
        j=i+1
        tint=col[i//3]
        def fold(k):
            sag=.051 if k%3 else 0
            return [point(k,.394,2.552-sag*.42),point(k,.768,2.417-sag*.64),
                    point(k,1.115-sag,2.192-sag),point(k,1.115-sag,2.114-sag*1.62),
                    point(k,1.115-sag,2.092-sag*1.62)]
        p,q=fold(i),fold(j)
        b.face([hub,q[0],p[0]],tint)
        for a in range(4):
            b.face([p[a],q[a],q[a+1],p[a+1]],tint if a!=3 else SHELL)
        if i%3==0:
            b.pole((0,2.283,-.267),point(i,.761,2.407),.011,ZINC,4)
            b.pole(point(i,.761,2.407),p[2],.011,SHELL,4)


def wheel(b,x,z):
    # Black tyre, polished rim, offset crossing spokes and hub.
    def rim(k,r,h):
        return x+r*cos(k*tau/18),.321+r*sin(k*tau/18),z+h
    for i in range(18):
        for a,c in zip(((.275,-.021),(.292,-.028),(.321,0),(.292,.028)),
                       ((.292,-.028),(.321,0),(.292,.028),(.275,.021))):
            b.face([rim(i,*a),rim(i+1,*a),rim(i+1,*c),rim(i,*c)],TAR if .321 in (a[0],c[0]) else ZINC)
        b.face([rim(i,.275,-.021),rim(i,.275,.021),
                rim(i+1,.275,.021),rim(i+1,.275,-.021)],IRON)
        b.face([rim(i,.275,0),rim(i+.105,.275,0),
                rim(i+2,.028,.009),rim(i+1,.028,.009)],ZINC)
    b.pole((x,.321,z-.047),(x,.321,z+.047),.048,IRON,8)


def cart(path,B):
    # The 7 m-wide carriageway has a raised footway at 3.72..5.10 m.
    # Kiosk 7845911 begins at 856.26. Only the parasol extends off the back.
    b=B((*anchor(path,854.65,4.53),0,290130))
    b.box(0,.539,0,1.62,.102,.65,'664328')
    for x in (-.557,.557):
        b.pole((x,.321,-.44),(x,.321,.44),.029,IRON,6)
        for side in (-1,1):
            wheel(b,x,.396*side)
            b.box(x,.397,side*.302,.092,.214,.048,IRON)
    for side in (-1,1):
        b.pole((.62,.609,side*.302),(1.159,.732,side*.302),.029,'785339')
        b.pole((1.044,.706,side*.302),(1.184,.738,side*.302),.034,TAR)
    b.box(0,.754,0,1.55,.354,.605,'1C7971')
    b.panel(0,.77,.308,1.44,.243,'snacks')
    b.box(0,.922,0,1.676,.071,.774,'BA884F')
    b.box(0,.967,0,1.69,.029,.776,'C8CAB7')
    for x in (-.762,0,.762):
        b.box(x,.739,.323,.045,.354,.036,'AF6F3C')
    # Hinged display case, open at the back. No extra transparent material.
    x=-.406
    for d in (-.213,.289):
        for sign in (-1,1):
            b.box(x+sign*.328,1.249,d,.033,.55,.033,ZINC)
        b.box(x,1.248,d,.683,.023,.033,IRON)
    b.box(x,1.516,.033,.74,.051,.577,'7C281B')
    b.box(x,1.487,.307,.713,.094,.022,'E7A331')
    for j in range(2):
        y=1+j*.258
        b.box(x,y,.026,.655,.034,.496,ZINC)
        b.panel(x,y+.107,-.195,.61,.189,'sweets','CEB699')
        for i in range(6):
            u=x+(i-2.5)*.098
            b.pole((u,y+.017,.122),(u,y+.09+.012*(i%3),.138),.049,
                   ('CB7428','E7A53B','C6801D')[(i+j)%3],6)
    # Lidded chaat pot, brass handle, ladle and chutney tubs.
    for y,r,h,c in ((.978,.142,.031,IRON),(1.009,.192,.221,'A7B4B1'),
                    (1.227,.205,.037,'C8CBBB'),(1.262,.176,.041,ZINC),(1.3,.051,.032,TAR)):
        b.pole((.451,y,.021),(.451,y+h,.021),r,c,12)
    for side in (-1,1):
        b.box(.451+side*.21,1.191,.021,.12,.033,.085,BRASS)
    b.pole((.462,1.179,-.101),(.717,1.477,-.149),.016,ZINC)
    for j,col in enumerate(('6D8528','AB3521','C17A33')):
        u=.014+.124*(j%2)
        d=.216-.166*(j//2)
        b.pole((u,.971,d),(u,1.161,d),.057,col,8)
        b.pole((u,1.159,d),(u,1.18,d),.061,SHELL,8)
    parasol(b)
    b.finish('Junction chaat cart')


def make(sites,B):
    network(sites['path'],B)
    cart(sites['path'],B)

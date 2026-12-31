# SPDX-License-Identifier: AGPL-3.0-or-later
"""CDA pilot landmarks. Use the shared sign and material atlas.

These are interpreted architectural forms, not surveyed building dimensions.
Origins and road-facing normals were selected against the graph, original
LOD0 triangles, base trees and CDA site footprints. Y is local ground grade.
"""
from math import sin,cos,tau,hypot

DARK='293337'
STEEL='56646A'
ZINC='A8B1AD'
WHITE='F4ECD8'
YELLOW='EFAB2B'
BLUE='285B82'


def rows():
    # x, grade, z, normal, clearance width, seed, sector, generator
    data=[
      [-3280,-13.66,-755,0,1,39,3900000,1,'college'],
      [-3238.696092,-13.037856,-740.451125,.469084,.883153,9.8,3900001,1,'bus'],
      [-7211.258245,-10.300785,-2314.871148,.980518,.196429,8.24,3900002,12,'shelter'],
      [-8141.1519,-15.070227,-2578.101016,.218218,-.9759,12,3900003,13,'tower']]
    # Median guards follow the planted strip between two road decks.
    for i,(x,y,z) in enumerate([
      (-8212.242353,-15.424772,-2576.372576),(-8204.435153,-15.419804,-2574.626832),
      (-8196.627952,-15.404252,-2572.881088),(-8188.820752,-15.371715,-2571.135344),
      (-8177.109951,-15.309286,-2568.516729),(-8169.302751,-15.253558,-2566.770985),
      (-8161.495551,-15.19414,-2565.025241)]):
        data.append([x,y,z,.218218,-.9759,.93,3900004+i,13,'guard'])
    for i,r in enumerate([
      [-9806.700374,-15.177485,-2846.432855,.417559,.90865],
      [-9841.228722,-15.944318,-2830.564862,.417559,.90865],
      [-9836.51212,-15.876798,-2810.721641,-.417561,-.908649],
      [-10354.845908,-13.794768,-2543.041949,-.482702,-.875785],
      [-10388.337729,-13.754489,-2523.727347,-.591747,-.806123],
      [-10406.621549,-14.784444,-2535.116029,.591731,.806136]]):
        data.append(r+[32,3900011+i,14 if i<3 else 15,'wall'])
    return data


def top(b,x,y,z,w,d,tex,c=WHITE):
    b.face([(x-w/2,y,z+d/2),(x+w/2,y,z+d/2),
            (x+w/2,y,z-d/2),(x-w/2,y,z-d/2)],c,tex)


def end(b,x,y,d,w,h,side,tex,c=WHITE):
    z=side*w/2
    b.face([(x,y-h/2,d+z),(x,y-h/2,d-z),(x,y+h/2,d-z),(x,y+h/2,d+z)],c,tex)


def letter(b,word,x,y,z,h,c):
    # Original painted lettering, no external font or extra draw.
    paths={'W':'06 10 23 30 46','D':'00 06 26 45 41 20 00','E':'46 06 00 40/03 33','F':'00 06 46/03 33',
           'G':'45 36 16 05 01 10 30 41 43 23','I':'06 46/26 20/00 40',
           'J':'06 46 41 30 10 01 02','K':'00 06/46 03 40','M':'00 06 23 46 40',
           'N':'00 06 40 46','R':'00 06 36 45 44 33 03/13 40','T':'06 46/26 20',
           'Y':'06 23 46/23 20','P':'00 06 36 45 44 33 03',
           'A':'00 26 40/11 31','L':'06 00 40','H':'00 06/03 43/40 46',
           'S':'45 36 16 05 04 13 33 42 41 30 10 01',
           'C':'45 36 16 05 01 10 30 41','O':'01 05 16 36 45 41 30 10 01',
           'B':'00 06 36 45 44 33 03/33 42 41 30 00','U':'06 01 10 30 41 46'}
    for j,ch in enumerate(word):
        for trace in paths.get(ch,'').split('/'):
            pts=[(x+(j-(len(word)-1)/2)*h+(int(v[0])-2)*h/6,
                  y+(int(v[1])-3)*h/6) for v in trace.split()]
            for (u,v),(U,V) in zip(pts,pts[1:]):
                a=(U-u)*h*.065/hypot(U-u,V-v)
                d=(V-v)*h*.065/hypot(U-u,V-v)
                b.face([(u+d-a*.45,v-a-d*.45,z),(U+d+a*.45,V-a+d*.45,z),
                        (U-d+a*.45,V+a+d*.45,z),(u-d-a*.45,v+a-d*.45,z)],c)


def college(b):
    """Street-facing edges of the three-storey PMCA footprint, OSM way 575913553.
    Keep the underlying shell. Local zero is the campus entrance level.
    """
    import json
    from pathlib import Path
    graph=json.loads((Path(__file__).resolve().parents[2]/'public/world/cuttack/road_graph.json').read_bytes())
    campus=next(f for f in graph['features'] if f['id']=='575913553')
    assert campus['tags']['building:levels']=='3'
    outline=campus['points']
    # Each return gets a local facade basis. Reuse the standard brush, atlas
    # and AO baker, keeping glazing, reveal depth and sill dimensions in metres.
    class Bay:
        box=type(b).box
        panel=type(b).panel
        def face(self,pts,*args,**kwargs):
            b.face([(a-b.X+x*ux-d*uz,y,c-b.Z+x*uz+d*ux) for x,y,d in pts],*args,**kwargs)
    bay=Bay()
    for i in [5,*range(7,17)]:
        a,_,c=outline[i]
        u,_,v=outline[7 if i==5 else i+1]
        w=hypot(u-a,v-c)
        ux,uz=(u-a)/w,(v-c)/w
        n=max(1,round(w/2.92))
        span=w/n
        bay.box(w/2,4.66,.03,w,11.86,.24,'8B4132')
        for floor in range(3):
            y=floor*3.34
            for j in range(n):
                x=span*(j+.5)
                bay.panel(x,y+1.83,.166,span,3.34,'brick','FFDED0')
                if span<1.65:continue
                door=floor==0 and i==5 and j in (1,2)
                broad=i in (11,13,15)
                width=span*(.82 if broad or door else .66)
                h=2.79 if door else 2.26 if broad else 1.98
                mid=y+1.64 if door else y+1.94
                bay.box(x,mid,.195,width+.146,h+.13,.095,DARK)
                bay.panel(x,mid,.251,width,h,'glass3' if (floor+i+j)%3 else 'glass')
                for xoff in (-.5,0,.5):
                    bay.box(x+xoff*width,mid,.28,.053,h+.086,.077,ZINC)
                bay.box(x,mid+h*.26,.283,width,.059,.081,ZINC)
                if not door:
                    bay.box(x,mid-h*.5-.104,.342,width+.25,.108,.415,WHITE)
                    bay.box(x,mid+h*.5+.132,.458,width+.29,.148,.767,'E8DAC2')
                if j:bay.box(x-span*.5,y+1.86,.311,.187,3.34,.41,WHITE)
            bay.box(w/2,y+.197,.322,w+.23,.234,.65,WHITE)
            bay.box(w/2,y+.034,.301,w+.14,.079,.5,'715145')
        bay.box(.045,5.24,.277,.27,10.53,.633,'EDE7D9')
        bay.box(w/2,10.28,.427,w+.49,.28,1.02,WHITE)
        bay.box(w/2,10.694,.139,w+.19,.564,.398,'AB5039')
        bay.box(w/2,11.021,.146,w+.24,.116,.562,WHITE)
        if i==5:
            for step in range(4):
                bay.box(w/2,.189-step*.109,1.2+step*.337,5.96,.26,1.32,'BBA890')
            bay.box(w/2,3.4,1.176,8.99,.27,2.19,WHITE)
            for x in (1.61,w-1.61):bay.box(x,1.68,1.98,.37,3.36,.41,WHITE)
            bay.box(w/2,3.544,2.311,8.96,.716,.126,'8E3026')
            letter(bay,'PILOO MODY COLLEGE OF ARCHITECTURE',w/2,3.544,2.395,.241,WHITE)
        if i==15:
            bay.box(w/2,10.27,.991,3.98,1.11,.19,'94332B')
            letter(bay,'PMCA',w/2,10.29,1.109,.738,WHITE)


def bus(b):
    box=b.box
    # Parked on a compacted apron alongside the school.
    box(0,-.16,0,9.75,.334,3.1,'9C907A')
    top(b,0,.013,0,9.75,3.1,'concrete','B7AD9A')
    box(0,.743,0,8.79,.43,2.18,DARK)
    box(0,1.158,0,8.98,.781,2.397,YELLOW)
    box(-.09,2.045,0,8.746,1.035,2.28,'292F31')
    box(-.081,2.59,0,8.87,.123,2.384,'EBC26A')
    box(-.116,2.701,0,8.63,.126,2.26,WHITE)
    for x in (-2,1.02):
        box(x,2.792,0,.92,.112,.78,'D8D7BF')
    for x in (-2.99,2.873):
        for s in (-1,1):
            for r,d,t,c in ((.486,1.014,1.296,'181C1C'),(.302,1.295,1.308,STEEL),
                            (.231,1.307,1.319,ZINC),(.097,1.317,1.349,DARK)):
                b.pole((x,.493,s*d),(x,.493,s*t),r,c,14)
    for side in (-1,1):
        end(b,side*4.506,2.04,0,2.222,.95,side,'glass3')
        box(side*4.436,2.031,0,.13,.995,.038,ZINC)
        box(side*4.48,.709,0,.237,.185,2.386,DARK)
        box(side*4.56,.817,0,.088,.109,.432,YELLOW)
        for j in range(4):box(side*4.511,1.062+j*.081,0,.05,.049,1.022,DARK)
        for r in (-1,1):
            box(side*4.506,1.17,.889*r,.102,.208,.314,'FBEBCA' if side>0 else 'CD3322')
        for j in range(9):
            x=-3.936+j*.957
            z=1.146*side
            a=x-.427*side
            b.face([(a,1.604,z),(2*x-a,1.604,z),(2*x-a,2.474,z),(a,2.474,z)],'C0DCDE','glass3')
            box(x,2.153,z,.892,.053,.024,DARK)
            box(x-.44,2.04,z,.061,.976,.044,YELLOW)
        for y in (.85,1.417):
            box(0,y,1.204*side,8.93,.072,.029,'71402C')
        box(4.19,2.322,1.337*side,.053,.055,.397,DARK)
        box(4.19,2.164,1.491*side,.162,.314,.071,STEEL)
        box(3.565,1.538,1.206*side,.055,1.895,.053,DARK)
    box(.071,1.145,1.21,3.012,.401,.033,'FFCC36')
    letter(b,'BUS',.071,1.145,1.236,.266,DARK)

def shelter(b):
    box=b.box
    box(0,-.193,.048,8.16,.468,2.956,'965439')
    for i in range(6):
        for j in range(2):
            top(b,(i-2.5)*1.358,.049,(j-.5)*1.47+.05,1.355,1.467,'terracotta')
    # Painted pergola, deep galvanized fascia, seams and upturned rear edge.
    for x in (-3.672,-1.23,1.23,3.672):
        box(x,1.491,-1.074,.117,2.884,.17,STEEL)
        box(x,.165,-1.074,.255,.269,.27,ZINC)
        box(x,2.898,-.046,.123,.154,2.554,STEEL)
        b.pole((x,2.058,-1.067),(x,2.863,.294),.059,STEEL,4)
    for j in range(23):
        x=(j-11)*.343
        box(x,2.991,.062,.068,.12,2.784,STEEL)
        box(x,3.089,.062,.056,.062,2.77,'99A29E')
    box(0,3.046,.05,7.94,.036,2.744,'A4AAA8')
    box(0,3.088,-1.334,7.98,.232,.088,STEEL)
    box(0,2.925,1.41,8,.343,.147,'515D5F')
    box(0,2.788,1.498,7.94,.054,.045,'DA9133')
    letter(b,'BIJU PATNAIK PARK',0,2.95,1.513,.211,WHITE)
    for side in (-1,1):
        x=3.677*side
        box(x,1.467,.906,.135,2.871,.132,STEEL)
        for y in (.253,.942,1.38,2.37):
            box(x,y,-.071,.046,.056,1.98,STEEL)
        for j in range(19):
            d=-.977+j*.097
            box(x,1.305,d,.023,2.152,.021,ZINC)
        box(x,1.81,.021,.088,.362,1.46,BLUE)
        end(b,x+side*.034,1.196,.021,1.456,.851,side,'sweets','E8DCC3')
        box(x,1.853,1.023,.066,.51,.104,'F8C961')
    for y in (.219,1.083,2.434):
        box(0,y,-1.024,7.281,.071,.088,STEEL)
    for i in range(41):
        box((i-20)*.176,1.294,-1.047,.024,2.189,.024,'78867F')
    # Decorative poster panels do not borrow merchant signs from another site.
    for i,image in enumerate(('sweets','books','fabric')):
        x=(i-1)*2.443
        box(x,1.746,-.976,2.184,1.318,.076,WHITE)
        box(x,2.094,-.928,2.087,.496,.022,('AC3831','32599F','984C2A')[i])
        letter(b,('SWEETS','BOOKS','SILK')[i],x,2.094,-.904,.309,WHITE)
        b.panel(x,1.466,-.932,2.087,.734,image,'F8EFDE')
    # Two low slatted benches, intermediate armrests and guide rail.
    for s in (-1,1):
        x=s*1.81
        for j in (-1,0,1):
            a=x+j*1.294
            box(a,.294,-.345,.083,.509,.119,STEEL)
            box(a,.763,-.596,.077,.608,.063,ZINC)
            box(a,.684,-.347,.067,.069,.5,STEEL)
        for j in range(4):
            box(x,.528,-.524+j*.126,3.262,.043,.103,'88958F')
        for j in range(3):
            box(x,.854+j*.095,-.561,3.262,.077,.04,ZINC)
        for a in (x-1.057,x+1.057):
            b.pole((a,.048,1.16),(a,.903,1.16),.033,ZINC)
        b.pole((x-1.058,.916,1.16),(x+1.058,.916,1.16),.038,ZINC)


def ring(b,y,h,r,c,rad=None,n=32):
    # Tapered circular sections, wound for outside faces.
    def point(i,height,radius):
        t=i*tau/n
        return radius*sin(t),height,radius*cos(t)
    s=r if rad is None else rad
    for i in range(n):
        b.face([point(i,y,r),point(i+1,y,r),point(i+1,y+h,s),point(i,y+h,s)],c)


def tower(b):
    # Braced concrete staging with a blue elevated water reservoir.
    def loc(i,h,r=3.39):
        return r*sin(tau*i/8),h,r*cos(tau*i/8)
    for i in range(8):
        x,_,z=loc(i,0)
        b.box(x,.044,z,1.077,.979,1.077,'817E70')
        b.box(x,7.43,z,.508,14.112,.508,'D9D1BA')
        for y in (.72,4.2,7.63,11.1,14.43):
            b.pole(loc(i,y),loc(i+1,y),.282,'C0C3B7',4)
        for y in (.82,7.74):
            b.pole(loc(i,y),loc(i+1,y+3.34),.137,'B6ADA0',4)
    for x in (-1,.92):
        b.pole((x,-.36,1.31),(x,15.19,1.31),.127,BLUE,8)
        for j in range(5):
            y=1.91+j*2.76
            b.pole((x,y,1.31),(x,y+.095,1.31),.186,ZINC,8)
    b.pole((0,14.33,0),(0,14.627,0),3.739,'A4AFA4',32)
    ring(b,14.59,1.98,3.42,'356F95',5.066)
    ring(b,16.538,4.851,5.052,'397FB2')
    for y,h,r,col in ((16.63,.171,5.139,'215474'),(17,.16,5.085,'90B7C2'),
                      (20.492,.21,5.111,'A7C8CE'),(21.172,.27,5.236,'275A87')):
        ring(b,y,h,r,col)
    for i in range(32):
        x,_,z=loc(i/4,0,5.052)
        b.box(x,18.989,z,.065,4.657,.087,'3480AA')
    ring(b,21.41,1.12,5.177,'6195AB',1.51)
    b.pole((0,22.46,0),(0,22.86,0),1.588,BLUE,18)
    # Inspection gallery and permanently fixed ladder.
    b.pole((0,16.212,0),(0,16.384,0),5.642,'ABC0BF',32)
    for i in range(24):
        p=loc(i/3,16.38,5.55)
        q=loc(i/3,17.44,5.55)
        b.pole(p,q,.033,ZINC,4)
    for h in (16.954,17.402):ring(b,h,.043,5.546,'D4DED6')
    for n in (-1,1):
        b.pole((n*.318,.052,4.22),(n*.318,15.47,4.22),.043,STEEL,5)
    for i in range(42):
        b.box(0,.217+i*.357,4.219,.656,.044,.043,ZINC)
    x,y,z=loc(1.8,18.923,5.087)
    # Align the district plate towards the western side of the tank.
    b.face([(x-1.37*cos(1.8*tau/8),y-.351,z+1.37*sin(1.8*tau/8)),
            (x+1.37*cos(1.8*tau/8),y-.351,z-1.37*sin(1.8*tau/8)),
            (x+1.37*cos(1.8*tau/8),y+.351,z-1.37*sin(1.8*tau/8)),
            (x-1.37*cos(1.8*tau/8),y+.351,z+1.37*sin(1.8*tau/8))],WHITE,'cda')


def guard(b):
    r=b.R
    h=r.uniform(2.13,2.98)
    lean=r.uniform(-.132,.112)
    b.pole((0,-.22,0),(lean,h,0),.041,'79563B',5)
    for i in range(19):
        a=i*2.393
        d=r.uniform(.112,.428)
        x,z=cos(a)*d,sin(a)*d
        y=h-r.uniform(.01,.61)
        b.face([(lean,y-.228,0),(lean+x*.47-z*.41,y-.07,z*.47+x*.41),
                (lean+x,y+.18,z),(lean+x*.44+z*.34,y+.106,z*.44-x*.34)],r.choice(('427430','698937','6E9A42','455E33')))
    for i in range(10):
        a=i*tau/10
        x,z=.328*cos(a),.328*sin(a)
        b.pole((x,-.184,z),(x,1.582,z),.014,'4B6653',3)
    for i in range(6):
        ring(b,.282+.25*i,.028,.332,'48634D',n=10)


def wall(b):
    # Alternating picketed and blind bays, with painted caps and rain drips.
    n=b.row[6]
    base,trim=(('D99577','FFDEAE'),('EAD4B0','C07F5B'),('EBAE8C','ECD6AC'))[n%3]
    high=n%2==0
    bay=3.16
    for i in range(11):
        x=(i-5)*bay
        b.box(x,.899,0,.387,3.19,.451,trim)
        b.box(x,2.519,0,.422,.082,.488,'976950')
        b.box(x,2.613,0,.465,.128,.543,WHITE)
        b.box(x,2.699,0,.363,.051,.403,trim)
        if i==10:continue
        a=x+bay*.5
        h=2.354 if high else 1.513
        b.box(a,(h-.695)/2,0,2.81,h+.695,.305,base)
        b.panel(a,h*.638,.158,2.516,h*.547,'limewash',base)
        b.box(a,h-.029,0,2.879,.096,.38,trim)
        b.box(a,.153,0,2.826,.836,.359,'936E55')
        if not high:
            for u in (1.731,2.184):
                b.box(a,u,0,2.87,.063,.054,STEEL)
            for j in range(12):
                b.box(a+(j-5.5)*.214,1.914,0,.035,.825,.035,'465454')
        if i==2 and high:
            b.panel(a,1.463,.185,1.606,.389,'cda')


def make(b,row):
    {'college':college,'bus':bus,'shelter':shelter,'tower':tower,'guard':guard,'wall':wall}[row[8]](b)

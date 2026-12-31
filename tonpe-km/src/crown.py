# SPDX-License-Identifier: AGPL-3.0-or-later
"""Shared tree masters, exported in unit trunk coordinates, Y up."""
import bpy, math, random, json
from pathlib import Path
from mathutils import Vector
from math import sin,cos,pi
P=Path(__file__).resolve().parents[1]
def kit(kind):
    dense=kind=='canopy'
    simple=kind=='grove'
    R=random.Random(853 if dense else (63 if simple else 211))
    U=R.uniform
    vertices=[];rgba=[];uv=[];faces=[]
    def surf(corners,index,gain,us=0,ue=1):
        faces.append(list(range(len(vertices),len(vertices)+4)))
        for j,p in enumerate(corners):
            m=max(1,math.hypot(p.x,p.z))
            vertices.append((p.x/m,min(p.y,1),p.z/m))
            s=gain*(.78 if j<2 else 1.08)
            rgba.extend([s,s,s,1])
            u=us if j in (0,3) else ue
            uv.extend([.5*(index%2)+.004+.492*u, .5*(1-index//2)+(.004 if j<2 else .496)])
    def limb(a,b,width,tip,n):
        # Proportions in world metres before height normalisation.
        axis=b-a;axis.y*=2.35;axis.normalize()
        t=axis.orthogonal().normalized();s=axis.cross(t)
        ring=[]
        for i in range(n):
            h=i*math.tau/n
            v=t*cos(h)+s*sin(h);v.y/=2.35
            ring.append(v)
        for i,u in enumerate(ring):
            v=ring[(i+1)%n]
            surf([a+u*width,a+v*width,b+v*tip,b+u*tip],3,U(.8,1.1),i/n,(i+1)/n)
    def leaf(pt,a,w,ang,light):
        side=Vector((-sin(a),0,cos(a)))*w*.57
        leaf=Vector((cos(a)*cos(ang),sin(ang)/2.35,sin(a)*cos(ang)))*w
        surf([pt-side,pt+side,pt+side+leaf,pt-side+leaf],R.randrange(3),light)
    base=Vector((0,-.022,0))
    knee=Vector((-.018,.145,.007))
    heel=Vector((-.003,.043,.003))
    joint=Vector((.026,.335 if dense else .275,-.021))
    centre=Vector((-.045,.512 if dense else .47,.046))
    rad=.045 if dense else .061
    for i in range(0 if simple else 8):
        a=i*2.4
        limb(Vector((cos(a)*U(.09,.157),-.016,sin(a)*U(.09,.157))),heel,U(.015,.026),.027,4)
    count=5 if simple else 9
    limb(base,heel,rad*1.84,rad*1.22,count)
    limb(heel,knee,rad*1.24,rad,count)
    limb(knee,joint,rad*1.02,rad*.84,count)
    limb(joint,centre,rad*.84,rad*.59,count)
    for i in range(8 if simple else 11):
        a=i*2.39996+U(-.27,.27)
        k=i/(7 if simple else 10)
        initial=knee.lerp(joint,.65) if i==0 else joint.lerp(centre,min(1,k*1.25))
        spread=U(.49,.665)*(1-k**3*.87)
        def radial(a,d,h):return Vector((d*cos(a),h,d*sin(a)))
        level=(.444 if dense else .381)+k*(.399 if dense else .45)+U(-.058,.048)
        fork=radial(a+U(-.31,.31),spread*.54,(initial.y+level)*.5+U(.01,.08))
        tip=radial(a,spread,level)
        bend=fork.lerp(tip,.53)+radial(a+1.5,U(-.099,.075),U(-.05,.025))
        limb(initial,fork,U(.019,.028),.016,3 if simple else 5)
        limb(fork,bend,.017,.012,3 if simple else 4)
        limb(bend,tip,.013,.007,3 if simple else 4)
        for j in range(2 if simple else 3):
            angle=a+(j-1)*1.85+U(-.4,.4)
            end=tip+radial(angle,U(.105,.21),U(-.022,.083))
            if not simple:limb(tip,end,.01,.004,3)
            at=tip.lerp(end,.48)
            for l in range(3 if simple else 5):
                direction=angle+l*2.399+U(-.6,.6)
                tilt=U(-.99,.6) if l%2==0 else U(.48,1.6)
                w=U(.36,.53) if simple else U(.28,.486)
                leaf(at,direction,w,tilt,U(.64,1.32)*(.67+.52*k))
    return vertices,rgba,uv,faces

def make(scene,trees):
    pool=bpy.data.collections.new('Plantation · linked instances')
    scene.collection.children.link(pool)
    m=bpy.data.materials.new('Neem and rain tree · leaf cutouts')
    m.use_nodes=True
    nodes=m.node_tree.nodes
    shader=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    tex=nodes.new('ShaderNodeTexImage')
    tex.image=bpy.data.images.load(str(P/'assets/botany.webp'))
    tex.image.pack()
    tex.location=(-450,270)
    m.node_tree.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
    m.node_tree.links.new(tex.outputs['Alpha'],shader.inputs['Alpha'])
    shader.inputs['Roughness'].default_value=.88
    export={}
    meshes={}
    for kind in ('canopy','tree','grove'):
        verts,rgba,uv,faces=kit(kind)
        mesh=bpy.data.meshes.new('Reserve · '+kind)
        mesh.from_pydata([(x,-z,y) for x,y,z in verts],[],faces)
        mesh.uv_layers.new(name='Botany').data.foreach_set('uv',uv)
        mesh.color_attributes.new(name='Paint',type='BYTE_COLOR',domain='CORNER').data.foreach_set('color',rgba)
        mesh.materials.append(m)
        mesh.update()
        meshes[kind]=mesh
        export[kind]=dict(p=[round(k,5) for p in verts for k in p],c=[round(k,3) for k in rgba[::4]],uv=[round(k,5) for k in uv])
    (P/'assets/branches.json').write_text(json.dumps(export,separators=(',',':')))
    for x,y,z,h,r,kind,seed in trees:
        obj=bpy.data.objects.new(kind+' '+str(seed),meshes.get(kind,meshes['grove']))
        obj.location=(x+5700,-z-1600,y-(.42*h if kind=='shrub' else 0))
        obj.rotation_euler.z=(seed*.0064)%math.tau
        obj.scale=(r,r,h*1.42 if kind=='shrub' else h)
        pool.objects.link(obj)

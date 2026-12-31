# SPDX-License-Identifier: AGPL-3.0-or-later
"""Dr Tonpe Road. Blender master scene and metre-scale game export."""
from pathlib import Path
import bpy, json, math, random
from mathutils import Vector
P=Path(__file__).resolve().parents[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.save_version=0
scene=bpy.context.scene
scene.unit_settings.system='METRIC'
M=bpy.data.materials.new('Paint, stock and bilingual metal signs')
M.use_nodes=True
tree=M.node_tree
shader=next(n for n in tree.nodes if n.type=='BSDF_PRINCIPLED')
tex=tree.nodes.new('ShaderNodeTexImage')
tex.image=bpy.data.images.load(str(P/'assets/atlas.png'))
tex.image.pack()
tex.location=(-780,300)
vcol=tree.nodes.new('ShaderNodeVertexColor')
vcol.layer_name='Paint'
vcol.location=(-770,20)
mul=tree.nodes.new('ShaderNodeMixRGB')
mul.blend_type='MULTIPLY'
mul.inputs[0].default_value=1.
mul.location=(-410,220)
tree.links.new(tex.outputs[0],mul.inputs[1])
tree.links.new(vcol.outputs[0],mul.inputs[2])
tree.links.new(mul.outputs[0],shader.inputs['Base Color'])
shader.inputs['Roughness'].default_value=.75


import sys
from functools import lru_cache
from collections import defaultdict
from array import array
sys.path.insert(0,str(P/'src'))
import shops,housing
sites=json.loads((P/'sites.json').read_bytes())
rect=json.loads((P/'assets/uv.json').read_bytes().decode('utf-8-sig'))
width,height=tex.image.size
layers=defaultdict(list)
def coord(x,y,z):return (x+5700,-z-1600,y)
def chain(x,z):return (-5195.793-x)*.93049+(-1421.473-z)*.36632
@lru_cache(None)
def color(c):
    return [(int(c[i:i+2],16)/255.)**2.2 for i in (0,2,4)]
@lru_cache(None)
def rectangle(k):
    x,y,w,h=rect[k]
    a,b=x/width,1-(y+h)/height
    c,d=(x+w)/width,1-y/height
    return [a,b,c,b,c,d,a,d]
neutral=rectangle('white')
whiteUV=[(neutral[0]+neutral[4])/2,(neutral[1]+neutral[5])/2]
class B:
    def uv_of(self,k):
        u,v,a,_,_,b,*_=rectangle(k)
        return u,v,a-u,b-v
    def __init__(self,row):
        self.row=row
        self.X,self.Y,self.Z,self.nx,self.nz=row[:5]
        self.R=random.Random(row[6])
        self.V=[];self.F=[];self.C=array('f');self.U=array('f')
    def face(self,pts,c,texture=None,gain=1):
        start=len(self.V)
        for x,y,d in pts:
            self.V.append((x,d,y))
            # Shaded wall feet, recessed reveals, and contact with adjacent
            # slabs. Keep sun direction dynamic in the game.
            tone=gain*(.58+.42*min(1,max(0,y+.045)))*(.84+.16*min(1,max(0,d*3)))
            r,g,b=color(c)
            self.C.extend((r*tone,g*tone,b*tone,1))
        self.F.append(tuple(range(start,len(self.V))))
        if texture:
            assert len(pts)==4, (texture,len(pts))
            self.U.extend(rectangle(texture))
        else:self.U.extend(whiteUV*len(pts))
    def box(self,x,y,z,w,h,d,c,back=True):
        a,b=x-w/2,x+w/2
        l,t=y-h/2,y+h/2
        s,r=z-d/2,z+d/2
        # Break up larger painted surfaces. Avoid applying plaster to signs and railings.
        k='plaster' if w>.46 and h>.42 else None
        self.face([(a,l,r),(b,l,r),(b,t,r),(a,t,r)],c,k)
        self.face([(a,t,r),(b,t,r),(b,t,s),(a,t,s)],c)
        self.face([(a,l,s),(a,l,r),(a,t,r),(a,t,s)],c,gain=.82)
        self.face([(b,l,r),(b,l,s),(b,t,s),(b,t,r)],c,gain=.88)
        self.face([(a,l,s),(b,l,s),(b,l,r),(a,l,r)],c,gain=.52)
        if back:self.face([(b,l,s),(a,l,s),(a,t,s),(b,t,s)],c,k,gain=.82)
    def panel(self,x,y,z,w,h,name,c='FFFFFF'):
        self.face([(x-w/2,y-h/2,z),(x+w/2,y-h/2,z),(x+w/2,y+h/2,z),(x-w/2,y+h/2,z)],c,name)
    def sign(self,x,y,z,w,h):self.panel(x,y,z,w,h,'sign'+str(self.row[6]))
    def pole(self,a,b,r,c,n=6):
        a,b=Vector(a),Vector(b)
        axis=(b-a).normalized()
        t=axis.orthogonal().normalized()*r
        s=axis.cross(t)
        ring=[t*math.cos(i*math.tau/n)+s*math.sin(i*math.tau/n) for i in range(n)]
        for u,v in zip(ring,ring[1:]+ring[:1]):self.face([a+u,a+v,b+v,b+u],c)
        self.face([b+v for v in ring],c)
    def plant(self,x,y,d,scale=1):
        R=self.R
        self.pole((x,y,d),(x,y+.23*scale,d),.125*scale,'AC5739',8)
        self.pole((x,y+.19*scale,d),(x,y+.25*scale,d),.142*scale,'CC764F',8)
        for j in range(17):
            theta=2.4*j
            r=R.uniform(.13,.32)*scale
            a,b=math.cos(theta)*r,math.sin(theta)*r
            h=R.uniform(.12,.51)*scale
            self.face([(x,y+.24*scale,d),(x+a*.6-b*.3,y+.33*scale+h*.7,d+b*.6+a*.3),
                  (x+a,y+.23*scale+h,d+b),(x+a*.6+b*.3,y+.32*scale+h*.6,d+b*.6-a*.3)],R.choice(['3A663B','4F8332','909846','5D872E']))
    def finish(self,name):
        mesh=bpy.data.meshes.new(name)
        # Local XYZ axes point along the facade, outward, up. Geometry
        # writer uses x, up, outward. Convert handedness via the object basis.
        mesh.from_pydata([(x,-d,h) for x,d,h in self.V],[],self.F)
        mesh.update()
        layer=mesh.uv_layers.new(name='Atlas')
        layer.data.foreach_set('uv',self.U)
        vc=mesh.color_attributes.new(name='Paint',type='BYTE_COLOR',domain='CORNER')
        vc.data.foreach_set('color',self.C)
        obj=bpy.data.objects.new(name,mesh)
        obj.data.materials.append(M)
        obj.location=coord(self.X,self.Y,self.Z)
        obj.rotation_euler.z=math.atan2(self.nx,self.nz)
        obj['anchorSeed']=self.row[6]
        scene.collection.objects.link(obj)
        layers[int(chain(self.X,self.Z)//85)].append(obj)
        return obj

import grade
apron=grade.align(sites)
for row in sites['homes']:
    b=B(row)
    apron(b)
    housing.make(b,row)
    b.finish('Home '+str(row[6]))
for row in sites['fronts']:
    b=B(row)
    apron(b)
    shops.make(b,row)
    if not row[10]:housing.make(b,row,True)
    b.finish(('Kiosk ' if row[10] else 'Shop ')+str(row[6]))
grade.verges(B,sites['path'])

for x,y,z,u,h,v,seed in sites['fences']:
    length=math.hypot(u-x,v-z)
    b=B([x,y,z,(z-v)/length,(u-x)/length,length,seed])
    R=b.R
    # Limewashed reinforced cement posts, dark green crowns and tension wire.
    b.box(0,.495,0,.145,1.45,.145,R.choice(('BCB4A0','B3ADA1','ACABA3','D1C6AC')))
    b.box(0,1.32,0,.148,.2,.148,'2B5642')
    b.box(0,1.435,0,.142,.03,.142,'3B715A')
    b.box(0,.084,0,.238,.28,.228,'837965')
    for j in range(5):
        base=.26+.239*j
        b.pole((0,base,-.065),(length,base+h-y,-.065),.009,'484438',4)
        b.box(0,base,0,.157,.022,.159,'514F41')
    for _ in range(18):
        q=R.uniform(0,length)
        y0=(h-y)*q/length-.057
        zz=R.uniform(-.8,.6)
        tall=R.uniform(.13,.48)
        for j in range(6):
            a=R.uniform(0,6.28)
            r=R.uniform(.05,.24)
            b.face([(q-.022,y0,zz),(q+.033,y0,zz),(q+r*math.cos(a),y0+tall*R.uniform(.5,1.1),zz+r*math.sin(a))],
                R.choice(('67823C','829951','6E7138','909450','A69C58','96875A','446937')))
    b.finish('Reserve wire '+str(seed))
if (P/'src/street.py').exists():
    import street
    street.make(sites,B)
    for i,(s,d,name) in enumerate(((85,4.95,'roadName'),(176,-4.94,'plantation'),(300,4.94,'cda'),(813,4.94,'market'),(1051,-4.94,'roadName'))):
        x,y,z,nx,nz=street.anchor(sites['path'],s,d)
        mult=1 if i!=4 else -1
        b=B((x,y,z,-nz*mult,nx*mult,0,41000+i))
        b.pole((0,-.32,0),(0,2.62,0),.052,'6E7773',8)
        for j in range(5):b.pole((0,j*.235,0),(0,(j+1)*.235,0),.054,'212328' if j%2==0 else 'DED6BE')
        b.box(0,2.49,.067,1.81,.471,.068,'70807C')
        b.panel(0,2.49,.104,1.79,.45,name)
        for j in (-1,1):b.box(0,2.49+j*.13,-.036,1.67,.034,.028,'ADB2AE')
        b.finish('Enamel '+name)
if (P/'src/context.py').exists() and (P/'assets/context.bin').exists():
    import context
    trees=context.make(scene,sites)
else:trees=sites['trees']
trees+=json.loads((P/'assets/verge.json').read_bytes())
import occlusion
occlusion.bake(layers)
if (P/'src/crown.py').exists():
    import crown
    crown.make(scene,trees)
# Soft sky and sunlight for the Blender inspection view.
scene.world=bpy.data.worlds.new('Basin sky')
scene.world.use_nodes=True
sky=scene.world.node_tree.nodes.get('Background')
sky.inputs[0].default_value=(.59,.71,.93,1)
sky.inputs[1].default_value=.64
# Show a blue-to-haze gradient to the camera without colouring indirect light.
nodes=scene.world.node_tree.nodes
links=scene.world.node_tree.links
direction=nodes.new('ShaderNodeTexCoord')
xyz=nodes.new('ShaderNodeSeparateXYZ')
links.new(direction.outputs['Generated'],xyz.inputs[0])
height=nodes.new('ShaderNodeMath')
height.operation='MULTIPLY'
height.inputs[1].default_value=1.9
links.new(xyz.outputs['Z'],height.inputs[0])
gradient=nodes.new('ShaderNodeValToRGB')
gradient.color_ramp.elements[0].color=(1.88,2.32,2.72,1)
gradient.color_ramp.elements[1].color=(.265,.63,1.47,1)
links.new(height.outputs[0],gradient.inputs[0])
mix=nodes.new('ShaderNodeMixRGB')
mix.inputs[1].default_value=sky.inputs[0].default_value
links.new(nodes.new('ShaderNodeLightPath').outputs['Is Camera Ray'],mix.inputs[0])
links.new(gradient.outputs['Color'],mix.inputs[2])
links.new(mix.outputs[0],sky.inputs['Color'])
sun=bpy.data.lights.new('Mid-morning','SUN')
sun.energy=3.8
sun.angle=.07
obj=bpy.data.objects.new('Mid-morning',sun)
scene.collection.objects.link(obj)
obj.rotation_euler=(.4,-.58,.53)
cam=bpy.data.objects.new('Drive west',bpy.data.cameras.new('Driver'))
scene.collection.objects.link(cam)
scene.camera=cam
cam.data.lens=24
cam.data.clip_end=1700
cam.data.clip_start=.08
def place(p):
    cam.location=coord(p['x'],p['y']+1.95,p['z'])
    cam.rotation_euler=Vector((math.sin(p['heading']),math.cos(p['heading']),.016)).to_track_quat('-Z','Y').to_euler()
for i,(key,p) in enumerate(sites['pins']):
    place(p)
    frame=1+i*25
    scene.timeline_markers.new(key,frame=frame)
    for k in ('location','rotation_euler'):cam.keyframe_insert(data_path=k,frame=frame)
scene.frame_set(26)
scene.render.resolution_x=1920
scene.render.resolution_y=1080
scene.render.engine='CYCLES'
scene.cycles.samples=48
scene.cycles.use_denoising=True
scene.render.filepath=str(P/'qa/viewport.png')
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            view=area.spaces.active
            view.clip_end=2500
            view.region_3d.view_location=Vector((30,2,-10))
            view.region_3d.view_distance=73
            view.region_3d.view_rotation=Vector((-.87,.29,-.38)).to_track_quat('-Z','Y')
            view.shading.color_type='VERTEX'
            view.overlay.show_floor=False
bpy.ops.wm.save_as_mainfile(filepath=str(P/'Dr-Tonpe-Road.blend'),compress=True)
out=[]
for i,group in sorted(layers.items()):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in group:obj.select_set(True)
    bpy.context.view_layer.objects.active=group[0]
    if len(group)>1:bpy.ops.object.join()
    obj=group[0]
    obj.name='Tonpe_%02d'%i
    obj.data.calc_loop_triangles()
    print(obj.name,len(obj.data.loop_triangles),'triangles')
    out.append(obj)
bpy.ops.object.select_all(action='DESELECT')
for obj in out:obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(P/'raw.glb'),use_selection=True,export_format='GLB',export_animations=False,export_yup=True,export_vertex_color='ACTIVE',export_image_format='WEBP',export_image_quality=94)

# SPDX-License-Identifier: AGPL-3.0-or-later
"""CDA Blender libraries and quantized WebGL scenery."""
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
tex.image=bpy.data.images.load(str(P/'assets/atlas.webp'))
tex.image.filepath_raw='//../assets/atlas.webp'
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
layout=json.loads((P/'layout.json').read_bytes())
rect=json.loads((P/'assets/uv.json').read_bytes().decode('utf-8-sig'))
width,height=4096,4096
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
        collection.objects.link(obj)
        layers[(math.floor(self.X/100),math.floor(self.Z/100))].append(obj)
        return obj



import numpy as np,struct,time
import occlusion
def grade(b,base,landing):
    row=b.row
    y,w,seed,h,reach=row[1],row[5]-.16,row[6],row[8],row[9]
    rise=y-base
    kiosk=len(row)>10 and row[10]
    d0=-1.64 if kiosk else .011
    b.box(0,-rise*.5-.19,(d0+reach)*.5,w,rise+.362,reach-d0,'A19380')
    if not kiosk and rise>.19:
        depth=min(3.32,w*.66)
        b.box(0,h-rise*.5-.21,-depth*.5,w-.032,rise+.345,depth,'D8C8AE')
        b.box(0,h-.045,-depth*.5,w-.03,.092,depth,'DCCFBC')
    if min(landing[1:3])<reach+.11 or rise<.14:return
    # Taper the front apron with the edge clearance at each end.
    a,c=w*-.5,w*.5
    A,C=(a,-.013,reach),(c,-.013,reach)
    D,E=(a,landing[3],landing[1]),(c,landing[3],landing[2])
    b.face([D,E,C,A],('DECBB2','CFB9A4','D9C09D')[seed%3],('stone','concrete','tiles','terracotta')[seed%4])
    for e,f in [(A,D),(C,E),(D,E)]:
        b.face([e,f,(f[0],-rise-.32,f[2]),(e[0],-rise-.32,e[2])],'968069','concrete')
    if (seed%9==0 or row[7]%20==11 and seed%4==0) and min(landing[1:3])>reach+1.:
        b.plant(a+.46,0,reach+.41,1.28)

def take(data,key,n,dtype=np.float32):
    a=np.empty((len(data),n),dtype=dtype)
    data.foreach_get(key,a.reshape(-1))
    return a
def extract(objects,cx,cz):
    # Preserve every Blender corner. Local vertices are 2.5 mm apart after
    # quantization. Unit normals and linear colours use eight bits per channel.
    groups=[[] for _ in range(5)]
    count=0
    for o in objects:
        mesh=o.data
        if not len(mesh.polygons):continue
        m=np.array(o.matrix_world)
        A=m[:3,:3]
        xyz=take(mesh.vertices,'co',3)@A.T + m[:3,3]
        pos=xyz[take(mesh.loops,'vertex_index',1,np.int32).ravel()][:,[0,2,1]]
        pos[:,0]-=5700+cx
        pos[:,2]=-pos[:,2]-1600-cz
        n=len(pos)
        packed=np.zeros((n,4),dtype=np.int16)
        assert np.isfinite(pos).all() and np.max(np.abs(pos))<81.9, (o.name,np.max(np.abs(pos)))
        packed[:,:3]=np.rint(pos*400)
        norm=take(mesh.polygons,'normal',3)@A.T
        normals=np.zeros((n,4),dtype=np.int8)
        norm=norm[:,[0,2,1]]
        norm[:,2]*=-1
        normals[:,:3]=np.rint(np.repeat(norm,take(mesh.polygons,'loop_total',1,np.int32).ravel(),axis=0)*127)
        col=take(mesh.color_attributes['Paint'].data,'color',4)
        uv=take(mesh.uv_layers.active.data,'uv',2)
        tri=take(mesh.loop_triangles,'loops',3,np.int32)
        for a,v in zip(groups,(packed,normals,np.rint(np.clip(col,0,1)*255).astype(np.uint8),
                 np.rint(np.clip(uv,0,1)*65535).astype(np.uint16),tri+count)):
            a.append(v)
        count+=n
    return [np.concatenate(g,axis=0) for g in groups]
def export(name):
    bpy.context.view_layer.update()
    items=[]
    for (i,j),objects in layers.items():
        cx=i*100+50; cz=j*100+50
        p,n,c,uv,t=extract(objects,cx,cz)
        path=f'{name}_{i}_{j}'
        dest=P/'cache'/(path+'.bin')
        with dest.open('wb') as f:
            f.write(struct.pack('<II',len(p),t.size))
            for a in (p,n,c,uv,t):f.write(a.tobytes())
        lo=p[:,:3].min(axis=0)/400
        hi=p[:,:3].max(axis=0)/400
        items.append(dict(id=path,x=cx,z=cz,bounds=[*lo,*hi],vertices=len(p),triangles=len(t),objects=len(objects)))
    (P/'cache'/(name+'.json')).write_text(json.dumps(items))
    print(name,'cells',len(items),'triangles',sum(r['triangles'] for r in items),flush=True)
def build(name):
    global collection
    start=time.perf_counter()
    collection=bpy.data.collections.new(name)
    scene.collection.children.link(collection)
    layers.clear()
    if name=='Amenities':
        import amenities
        for row in amenities.rows():
            b=B(row)
            amenities.make(b,row)
            if b.F:b.finish('Street '+str(row[6]))
    else:
        for row,landing in layout['parts'][name]:
            base=row[1];row[1]=landing[0]
            b=B(row)
            grade(b,base,landing)
            if len(row)==10:
                housing.make(b,row)
                prefix='Home '
            else:
                shops.make(b,row)
                if not row[10]:housing.make(b,row,True)
                prefix='Kiosk ' if row[10] else 'Shop '
            obj=b.finish(prefix+str(row[6]))
            obj['sector']=row[7]%20
            obj['streetBase']=base
        occlusion.bake(layers)
    export(name)
    bpy.ops.wm.save_as_mainfile(filepath=str(P/'zones'/(name+'.blend')),compress=True,relative_remap=False)
    print('Built',name,round(time.perf_counter()-start,2),'s',flush=True)
    items=list(collection.objects)
    meshes=[o.data for o in items]
    bpy.data.batch_remove(ids=items)
    bpy.data.batch_remove(ids=meshes)
    bpy.data.collections.remove(collection)
for name in sys.argv[sys.argv.index('--')+1:]:build(name)

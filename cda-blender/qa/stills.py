# SPDX-License-Identifier: AGPL-3.0-or-later
"""Render an approach from the linked CDA libraries without duplicating the full city in Cycles."""
import bpy, math, sys, json, os
from pathlib import Path
from mathutils import Vector
P=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(P/'src'))
import master
args=sys.argv[sys.argv.index('--')+1:]
key=args[0]
sector=int(key[-2:])
entries=json.loads((P/'routes.json').read_bytes())
r=next(r for r in entries if r['key']==key)
spawn=r['spawn']
a,z,y,h=[spawn[k] for k in ['x','z','y','heading']]
station,yaw,up,lens=map(float,args[1:5]) if len(args)>4 else (0,0,.095,25)
graph=json.loads((P.parent/'public/world/cuttack/road_graph.json').read_bytes())
grades={(v['x'],v['z']):v['y'] for v in graph['nodes'].values()}
del graph
s=station
for p,q in zip(r['points'],r['points'][1:]):
    length=math.dist(p,q)
    if s>length:
        s-=length
        continue
    x=p[0]+(q[0]-p[0])*s/length
    z=p[1]+(q[1]-p[1])*s/length
    y=grades.get(tuple(p),y)+(grades.get(tuple(q),y)-grades.get(tuple(p),y))*s/length
    h=math.atan2(q[0]-p[0],p[1]-q[1])
    break
del grades
yaw=math.radians(yaw)
def sq(X,Z):return (X-x)**2+(Z-z)**2
def attach(zone,choose):
    with bpy.data.libraries.load(str(P/'zones'/(zone+'.blend')),link=True) as (data,dest):
        dest.objects=[n for n in data.objects if choose(n)]
    for obj in dest.objects:
        scene.collection.objects.link(obj)
    print('Visible library',zone,len(dest.objects))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
master.daylight(scene,scene.collection)
scene.world.node_tree.nodes.get('Background').inputs['Strength'].default_value=.83
bpy.context.scene.view_settings.view_transform='AgX'
try:scene.view_settings.look='AgX - Medium High Contrast'
except:pass
layout=json.loads((P/'layout.json').read_bytes())
for part,rows in layout['parts'].items():
    names={str(row[6]) for row,_ in rows if sq(row[0],row[2])<126**2}
    if names:attach(part,lambda n:n.split()[-1] in names)
attach('Amenities',lambda n: n.startswith('Street '))
context=json.loads((P/'cache/context/layout.json').read_bytes())
eligible=set()
for name,tile in context['tiles'].items():
    if sq(tile['x']+250,tile['z']+250)>680**2:continue
    eligible.add('Survey · '+name)
    for i,(u,_,v,_,_,kind,*_) in enumerate(tile['trees']):
        if sq(u,v)<222**2:eligible.add(f'{kind} {name} {i:04}')
attach('Context',lambda n:n in eligible)
if 8==sector or 18==sector: master.tonpe(scene.collection)
# Use one texture allocation for all the zones in the frame.
atlas=[im for im in bpy.data.images if im.name.startswith('atlas.webp') and im.library and 'zones' in bpy.path.abspath(im.library.filepath)]
for im in atlas[1:]:im.user_remap(atlas[0])
cam=bpy.data.cameras.new('Inspection')
cam.lens=lens
cam.clip_end=500
eye=bpy.data.objects.new('Pavement view',cam)
eye.location=(x+5700,-z-1600,y+1.84)
eye.rotation_euler=Vector((math.sin(h+yaw),math.cos(h+yaw),up)).to_track_quat('-Z','Y').to_euler()
scene.collection.objects.link(eye)
scene.camera=eye
scene.view_settings.exposure=.47
sun=next(obj for obj in scene.objects if obj.type=='LIGHT')
az=h+yaw+.82
sun.rotation_euler=Vector((math.sin(az),math.cos(az),-1.15)).to_track_quat('-Z','Y').to_euler()
scene.render.engine='CYCLES'
scene.cycles.device='CPU'
scene.cycles.samples=int(args[5]) if len(args)>5 else 14
scene.cycles.use_denoising=True
scene.cycles.max_bounces=3
scene.cycles.transparent_max_bounces=10
scene.cycles.sample_clamp_indirect=3.0
scene.render.resolution_x=int(args[6]) if len(args)>6 else 1344
scene.render.resolution_y=round(scene.render.resolution_x*9/16)
scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG'
scene.render.filepath=str(P/'qa'/('blender-'+key+'.png'))
bpy.ops.render.render(write_still=True)

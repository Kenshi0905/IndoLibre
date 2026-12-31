# SPDX-License-Identifier: AGPL-3.0-or-later
"""Offline inspection of the packed project, independent of the browser."""
import bpy, json, sys, math
from pathlib import Path
from mathutils import Vector
P=Path(__file__).resolve().parents[1]
scene=bpy.context.scene
points=json.loads((P/'sites.json').read_bytes())['path']
def at(s,offset=0,rise=1.58):
    for a,b in zip(points,points[1:]):
        x,y,z=a[:3]
        u,v=b[0]-x,b[2]-z
        length=math.hypot(u,v)
        if s<=length:
            return Vector((5700+x+(s*u+offset*v)/length,-1600-z-(s*v-offset*u)/length,y+(b[1]-y)*s/length+rise))
        s-=length
    raise ValueError(s)
assert len([o for o in scene.objects if o.name.startswith(('Shop ','Kiosk ','Home '))])==84
assert all(im.packed_file for im in bpy.data.images if im.source=='FILE' and im.name!='Render Result')
print('Reopened',len(scene.objects),'objects,',len(bpy.data.images),'images',flush=True)
scene.render.engine='CYCLES'
scene.cycles.use_denoising=True
scene.cycles.transparent_max_bounces=16
scene.cycles.max_bounces=5
scene.cycles.diffuse_bounces=2
scene.cycles.samples=22
scene.cycles.adaptive_threshold=.06
scene.render.resolution_x=1600
scene.render.resolution_y=900
scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG'
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
scene.view_settings.exposure=.55
scene.camera.animation_data_clear()
def show(key,s,d,ds,t,rise,fov):
    cam=scene.camera
    cam.location=at(s,d,rise)
    cam.rotation_euler=(at(s+ds,t,2.38)-cam.location).to_track_quat('-Z','Y').to_euler()
    cam.data.lens=fov
    scene.render.filepath=str(P/('qa/cycles-'+key+'.png'))
    bpy.ops.render.render(write_still=True)
poses=[('gate',621,1.78,14,-10,1.82,20),('street',998,1.7,12,8,1.65,26),('reserve',202,-1.2,25,0,1.78,24)]
args=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
for row in poses:
    if not args or row[0] in args:show(*row)

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Assemble the linked CDA/Cuttack Blender scene and check its dependencies.

Run with Blender in background mode. Reopen the saved master with this
script and `-- --verify` to check the links from their on-disk locations.
"""
import argparse
from collections import Counter
import json
from math import atan2, cos, sin
from pathlib import Path
import sys

import bpy
from mathutils import Vector

P=Path(__file__).resolve().parents[1]
ZONES=P/'zones'
TONPE=P.parent/'tonpe-km/Dr-Tonpe-Road.blend'
NAMES=[f'CDA-{i:02d}' for i in range(1,21)]
DETAILS={'Home ':39,'Shop ':40,'Kiosk ':7,'Reserve wire ':128,'Sandy verge ':10,
         'Market feeder ':6,'Junction chaat cart':1,'Enamel ':5}
SECTORS={1,2,6,7,8,9,10,11,12,13,14,15,18}


def group(name,parent=None):
    c=bpy.data.collections.new(name)
    if parent is not None:
        parent.children.link(c)
    return c


def library(name,parent,collection=None):
    filename=ZONES/(name+'.blend')
    requested=collection or name
    with bpy.data.libraries.load(str(filename),link=True) as (src,dst):
        assert requested in src.collections,(filename,requested,src.collections)
        dst.collections=[requested]
    content=dst.collections[0]
    assert content and content.library and not content.is_missing,filename
    parent.children.link(content)
    return content


def tonpe(parent):
    # Survey layers, trees, lighting and cameras are already in the master.
    # Link the individual authored meshes rather than the original scene.
    with bpy.data.libraries.load(str(TONPE),link=True) as (src,dst):
        selected=[name for name in src.objects if name.startswith(tuple(DETAILS))]
        assert {s:sum(n.startswith(s) for n in selected) for s in DETAILS}==DETAILS
        dst.objects=selected
    for obj in dst.objects:
        assert obj.type=='MESH' and not obj.is_missing
        parent.objects.link(obj)


def daylight(scene,parent):
    world=bpy.data.worlds.new('Mahanadi basin · daylight')
    world.use_nodes=True
    scene.world=world
    nodes,links=world.node_tree.nodes,world.node_tree.links
    sky=next(n for n in nodes if n.type=='BACKGROUND')
    sky.inputs['Strength'].default_value=.71
    direction=nodes.new('ShaderNodeTexCoord')
    direction.location=(-1090,0)
    axis=nodes.new('ShaderNodeSeparateXYZ')
    axis.location=(-855,0)
    links.new(direction.outputs['Generated'],axis.inputs[0])
    haze=nodes.new('ShaderNodeValToRGB')
    haze.location=(-650,0)
    links.new(axis.outputs['Z'],haze.inputs[0])
    haze.color_ramp.elements[0].color=(1.76,2.01,2.28,1.)
    haze.color_ramp.elements[1].color=(.19,.43,.92,1.)
    haze.color_ramp.elements.new(.41).color=(.49,.91,1.57,1.)
    mix=nodes.new('ShaderNodeMixRGB')
    mix.location=(-330,120)
    mix.inputs[1].default_value=(.61,.73,.9,1.)
    paths=nodes.new('ShaderNodeLightPath')
    paths.location=(-650,285)
    links.new(paths.outputs['Is Camera Ray'],mix.inputs[0])
    links.new(haze.outputs['Color'],mix.inputs[2])
    links.new(mix.outputs[0],sky.inputs['Color'])
    sun=bpy.data.lights.new('Mid-morning · CDA','SUN')
    sun.energy=3.62
    sun.angle=.057
    sun.color=(1.,.929,.838)
    obj=bpy.data.objects.new(sun.name,sun)
    obj.location=(0,0,64)
    obj.rotation_euler=(.44,-.55,.56)
    parent.objects.link(obj)


def cameras(scene,routes,parent):
    for route in routes:
        key,frame=route['key'],route['sector']
        spawn=route['spawn']
        x,y,z,h=[spawn[k] for k in ('x','y','z','heading')]
        (x0,z0),(x1,z1)=route['points'][:2]
        assert cos(atan2(x1-x0,z0-z1)-h)>.999
        data=bpy.data.cameras.new(key)
        data.lens=23.5
        data.clip_start=.065
        data.clip_end=2800
        data.display_size=.52
        cam=bpy.data.objects.new(route['name'],data)
        cam['route_key']=key
        cam['spawn_heading']=h
        cam.location=(x+5700,-z-1600,y+1.79)
        cam.rotation_euler=Vector((sin(h),cos(h),.047)).to_track_quat('-Z','Y').to_euler()
        parent.objects.link(cam)
        mark=scene.timeline_markers.new(key,frame=frame)
        mark.camera=cam
        mark.select=False
    scene.frame_start=min(r['sector'] for r in routes)
    scene.frame_end=max(r['sector'] for r in routes)
    scene.frame_current=6
    scene.camera=scene.timeline_markers['cda06'].camera


def viewport(scene):
    cam=scene.camera
    heading=cam['spawn_heading']
    forward=Vector((sin(heading),cos(heading),0.))
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type!='VIEW_3D':
                continue
            view=area.spaces.active
            view.clip_start=.12
            view.clip_end=14500
            view.lens=35
            view.region_3d.view_perspective='PERSP'
            view.region_3d.view_location=cam.location+forward*25+Vector((0.,0.,.86))
            view.region_3d.view_distance=29
            view.region_3d.view_rotation=(forward+Vector((0.,0.,-.36))).to_track_quat('-Z','Y')
            view.shading.type='SOLID'
            view.shading.light='STUDIO'
            view.shading.color_type='VERTEX'
            view.overlay.show_floor=False
            view.overlay.show_axis_x=False
            view.overlay.show_axis_y=False
            view.overlay.show_extras=False
            view.overlay.show_relationship_lines=False


def verify(scene,routes,layout,libraries,relative):
    expected={name+'.blend' for name in [*NAMES,*libraries,'Context']}|{TONPE.name}
    linked={Path(bpy.path.abspath(lib.filepath)).name:lib for lib in bpy.data.libraries}
    assert set(linked)==expected,(set(linked)-expected,expected-set(linked))
    for lib in linked.values():
        if relative:
            assert lib.filepath.startswith('//'),lib.filepath
        file=Path(bpy.path.abspath(lib.filepath)).resolve()
        assert file.exists() and file==(TONPE if file.name==TONPE.name else ZONES/file.name),file
    atlas=P/'assets/atlas.webp'
    checked=set()
    for im in bpy.data.images:
        if not im.library or im.packed_file:
            continue
        f=Path(bpy.path.abspath(im.filepath,library=im.library)).resolve()
        assert f.is_file(),(im.filepath,f)
        if f==atlas:
            assert im.filepath.replace(chr(92),'/')=='//../assets/atlas.webp',im.filepath
            checked.add(Path(bpy.path.abspath(im.library.filepath)).stem)
    assert set(NAMES+['Amenities'])<=checked,checked
    survey=bpy.data.collections['City context']
    stats=json.loads(survey['survey_statistics'])
    assert survey['source_revision']==layout['revision'] and stats['blocks']==221
    assert len(survey.all_objects)==sum(stats[k] for k in ('tiles','trees','originalTrees','verge'))+stats.get('cdaVerge',0)
    assert len(bpy.data.collections['Dr Tonpe Road · details'].objects)==sum(DETAILS.values())
    for name in NAMES:
        c=bpy.data.collections[name]
        assert len(c.objects)==len(layout['parts'][name]),name
    assert all(not obj.is_missing for obj in scene.objects)
    assert len(scene.timeline_markers)==len(routes)
    for r in routes:
        mark=scene.timeline_markers[r['key']]
        assert mark.frame==r['sector'] and mark.camera['route_key']==r['key']
        p=r['spawn']
        delta=mark.camera.location-Vector((p['x']+5700,-p['z']-1600,p['y']+1.79))
        assert delta.length<.001
    summary=Counter(o.type for o in scene.objects)
    print('CDA master:',dict(summary),'libraries',len(linked),'atlases',len(checked),
          'route views',len(routes),'static tiles',stats['tiles'],flush=True)


def make(output,routes,layout,libraries):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version=0
    scene=bpy.context.scene
    scene.name='CDA · Cuttack'
    scene['engine_origin']=[-5700,0,-1600]
    scene['source_revision']=layout['revision']
    scene['navigation']='Sector numbers are camera marker frames. Switch to camera view with NumPad 0.'
    # Assemble off-scene until all links are in place to avoid repeated
    # dependency-graph updates for the 22,000 shared vegetation instances.
    zones=group('CDA · frontage libraries')
    for name in NAMES:
        library(name,zones)
    for name in libraries:
        library(name,zones)
    pilot=group('Dr Tonpe Road · details')
    tonpe(pilot)
    scene.collection.children.link(zones)
    scene.collection.children.link(pilot)
    rig=group('Route views and daylight',scene.collection)
    daylight(scene,rig)
    cameras(scene,routes,rig)
    viewport(scene)
    scene.render.resolution_x=1920
    scene.render.resolution_y=1080
    scene.render.resolution_percentage=100
    scene.render.engine='CYCLES'
    scene.cycles.samples=48
    scene.cycles.use_denoising=True
    scene.render.filepath='//qa/CDA-'
    library('Context',scene.collection,'City context')
    verify(scene,routes,layout,libraries,False)
    for lib in bpy.data.libraries:
        lib.filepath=bpy.path.relpath(lib.filepath,start=str(P))
    result=bpy.ops.wm.save_as_mainfile(filepath=str(output),compress=True,relative_remap=False)
    assert result=={'FINISHED'}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--verify',action='store_true')
    parser.add_argument('--trial',action='store_true')
    parser.add_argument('--library',action='append',default=[])
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    output=P/('master-check.blend' if args.trial else 'CDA-Cuttack.blend')
    routes=json.loads((P/'routes.json').read_bytes())
    layout=json.loads((P/'layout.json').read_bytes())
    assert {r['sector'] for r in routes}==SECTORS and len(routes)==len(SECTORS)
    libraries=['Amenities',*args.library]
    if args.verify:
        assert Path(bpy.data.filepath).resolve()==output
        verify(bpy.context.scene,routes,layout,libraries,True)
    else:
        make(output,routes,layout,libraries)

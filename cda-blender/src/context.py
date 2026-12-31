# SPDX-License-Identifier: AGPL-3.0-or-later
"""Create zones/Context.blend after node src/context.mjs.

All meshes are for the editor only. Link the collection "City context" at
the origin of the CDA master. The web version streams its own source tiles.
"""
import importlib.util
import json
from math import cos, sin, tau
from pathlib import Path
import sys

import bpy
import numpy as np

P=Path(__file__).resolve().parents[1]
DATA=P/'cache/context'
SURFACE=P.parent/'public/surface/cuttack'
TONPE=P.parent/'tonpe-km'
OUTPUT=P/'zones/Context.blend'
sys.dont_write_bytecode=True


def collection(name,parent=None):
    c=bpy.data.collections.new(name)
    if parent is not None:
        parent.children.link(c)
    return c


def image(kind):
    path=TONPE/'assets/botany.webp' if kind=='botany' else SURFACE/(kind+'-albedo.webp')
    i=bpy.data.images.load(str(path),check_existing=True)
    if not i.packed_file:
        i.pack()
    return i


def material(name,kind,tint,coloured):
    m=bpy.data.materials.new('Context · '+name)
    m.diffuse_color=(*tint,1.)
    m.use_nodes=True
    nodes,links=m.node_tree.nodes,m.node_tree.links
    shader=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    shader.inputs['Roughness'].default_value=.27 if name=='Water' else .84
    shader.inputs['Base Color'].default_value=(*tint,1.)
    channels=[]
    if kind:
        t=nodes.new('ShaderNodeTexImage')
        t.image=image(kind)
        t.location=(-960,195)
        channels.append(t.outputs['Color'])
        if kind=='botany':
            links.new(t.outputs['Alpha'],shader.inputs['Alpha'])
    if coloured:
        v=nodes.new('ShaderNodeVertexColor')
        v.layer_name='Paint'
        v.location=(-960,-125)
        channels.append(v.outputs['Color'])
    if channels:
        colour=channels[0]
        for i,value in enumerate(channels[1:]+([None] if tuple(tint)!=(1,1,1) else [])):
            blend=nodes.new('ShaderNodeMixRGB')
            blend.blend_type='MULTIPLY'
            blend.inputs[0].default_value=1
            blend.location=(-690+240*i,200)
            links.new(colour,blend.inputs[1])
            if value is None:
                blend.inputs[2].default_value=(*tint,1.)
            else:
                links.new(value,blend.inputs[2])
            colour=blend.outputs[0]
        links.new(colour,shader.inputs['Base Color'])
    return m


def survey(tile_id,tile,source,pool,materials):
    # Retain original indexed topology and seams. Stream one tile at a time
    # with contiguous arrays, avoiding millions of Python vertex tuples.
    parts=tile['parts']
    nv=sum(p['vertices'] for p in parts)
    nt=sum(p['triangles'] for p in parts)
    vertices=np.empty((nv,3),np.float32)
    coords=np.zeros((nv,2),np.float32)
    indices=np.empty(nt*3,np.int32)
    paints=np.ones((nv,4),np.float32)
    slots=[]
    face_material=np.empty(nt,np.int32)
    a=b=0
    for p in parts:
        n,m=p['vertices'],p['triangles']
        x,y,z=np.fromfile(source,'<f4',count=n*3).reshape(n,3).T
        xyz=vertices[a:a+n]
        xyz[:,0]=x
        xyz[:,1]=-z
        xyz[:,2]=y+p['lift']
        indices[b*3:(b+m)*3]=np.fromfile(source,'<i4',count=m*3)+a
        tex=coords[a:a+n]
        if p['uv']:
            tex[:]=np.fromfile(source,'<f4',count=n*2).reshape(n,2)
        elif p['map']=='grass':
            tex[:,0]=(x+tile['x'])/12.5
            tex[:,1]=(z+tile['z'])/12.5
        elif p['map']:
            scale=5. if p['map']=='gravel' else 2.5
            tex[:,0]=(x+tile['x']+.52*y)/scale
            tex[:,1]=(z+tile['z']+.86*y)/scale
        tex[:,1]=1.-tex[:,1]
        if p['colors']:
            paints[a:a+n,:3]=np.fromfile(source,'u1',count=n*3).reshape(n,3)/255.
        else:
            # Solid viewport mode has no texture sampling. Approximate the
            # albedos there, leaving the survey shader inputs unchanged.
            sample={'asphalt':(.098,.103,.115),'grass':(.179,.282,.089),
                    'brick':(.63,.39,.259),'plaster':(.78,.726,.68),
                    'balcony':(.615,.607,.58),'gravel':(.43,.41,.38),
                    'concrete':(.64,.64,.64)}.get(p['map'],(1.,1.,1.))
            paints[a:a+n,:3]=np.multiply(sample,p['tint'])
        key=(p['name'],p['map'],tuple(p['tint']),p['colors'])
        if key not in materials:
            materials[key]=material(*key)
        if key not in slots:
            slots.append(key)
        face_material[b:b+m]=slots.index(key)
        a+=n
        b+=m
    assert indices.max()<nv and indices.min()>=0 and np.isfinite(vertices).all()
    mesh=bpy.data.meshes.new('Survey · '+tile_id)
    for key in slots:
        mesh.materials.append(materials[key])
    mesh.vertices.add(nv)
    mesh.vertices.foreach_set('co',vertices.ravel())
    mesh.loops.add(nt*3)
    mesh.loops.foreach_set('vertex_index',indices)
    mesh.polygons.add(nt)
    mesh.polygons.foreach_set('loop_start',np.arange(0,nt*3,3,dtype=np.int32))
    mesh.polygons.foreach_set('material_index',face_material)
    mesh.uv_layers.new(name='Survey UV').data.foreach_set('uv',coords[indices].ravel())
    mesh.color_attributes.new(name='Paint',type='BYTE_COLOR',domain='POINT').data.foreach_set(
        'color',paints.ravel())
    mesh.color_attributes.active_color=mesh.color_attributes['Paint']
    mesh.update(calc_edges=True)
    obj=bpy.data.objects.new(mesh.name,mesh)
    obj.location=(tile['x']+5700,-tile['z']-1600,0)
    obj['survey_context']=True
    obj['source_tile']=tile_id
    pool.objects.link(obj)


def palm():
    """One bowed trunk and folded, drooping coconut palm fronds in unit space."""
    verts,faces,rgba=[],[],[]
    def quad(points,rgb):
        i=len(verts)
        verts.extend(points)
        faces.append((i,i+1,i+2,i+3))
        rgba.extend((*rgb,1.)*4)
    last=None
    for k in range(19):
        t=k/18
        r=.077-.036*t
        x,z=-.116*sin(t*3.14159),.051*sin(t*3.14159)
        ring=[(x+r*cos(a*tau/8),z+r*sin(a*tau/8),-.035+.888*t) for a in range(8)]
        if last:
            tone=.14+.033*(k%2)
            for j in range(8):
                quad((last[j-1],last[j],ring[j],ring[j-1]),(tone,tone*.79,tone*.57))
        last=ring
    for j in range(14):
        angle=j*2.39996
        x,z=cos(angle),-sin(angle)
        def point(t,w=0,droop=0):
            along=(.74+j*.018)*t
            y=.853+(.103-.004*j)*4*t*(1-t)-(.016*j-.029)*t-droop
            return along*x-z*w,along*z+x*w,y
        for i in range(9):
            a,b=i/9,(i+1)/9
            quad((point(a,-.018),point(b,-.012),point(b,.012),point(a,.018)),(.14,.22,.041))
            for s in (-1,1):
                span=s*(.067+.135*sin(tau*.5*a))
                shade=(.78+.11*(i%3))*(1.18-j*.025)
                quad((point(a),point(b),point(min(1,b+.11),span*.84,.055),
                      point(min(1,a+.14),span,.074)),(.084*shade,.204*shade,.034*shade))
    mesh=bpy.data.meshes.new('Coconut palm')
    mesh.from_pydata(verts,[],faces)
    mesh.materials.append(material('Coconut fronds','',(1,1,1),True))
    mesh.color_attributes.new(name='Paint',type='BYTE_COLOR',domain='CORNER').data.foreach_set('color',rgba)
    mesh.update()
    return mesh


def crowns():
    # Use only the pure mesh generator. crown.make would write a web library
    # into the previous project; no files are changed there.
    spec=importlib.util.spec_from_file_location('tonpe_crown',TONPE/'src/crown.py')
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    foliage=material('Neem and rain tree','botany',(1,1,1),True)
    meshes={'palm':palm()}
    for kind in ('canopy','tree','grove','shrub'):
        verts,rgba,uv,faces=module.kit('grove' if kind=='shrub' else kind)
        if kind=='shrub':
            leaves=[i for i in range(0,len(verts),4) if uv[i*2]<.5 or uv[i*2+1]>.5]
            verts=[(x,(y-.39)*1.45,z) for i in leaves for x,y,z in verts[i:i+4]]
            rgba=[v for i in leaves for v in rgba[i*4:(i+4)*4]]
            uv=[v for i in leaves for v in uv[i*2:(i+4)*2]]
            faces=faces[:len(leaves)]
        mesh=bpy.data.meshes.new('Reserve · '+kind)
        mesh.from_pydata([(x,-z,y) for x,y,z in verts],[],faces)
        mesh.uv_layers.new(name='Botany').data.foreach_set('uv',uv)
        mesh.color_attributes.new(name='Paint',type='BYTE_COLOR',domain='CORNER').data.foreach_set('color',rgba)
        mesh.materials.append(foliage)
        mesh.update()
        meshes[kind]=mesh
    return meshes


def phase(seed):
    n=int(seed)&0xffffffff
    n=((n^(n>>16))*0x7feb352d)&0xffffffff
    n=((n^(n>>15))*0x846ca68b)&0xffffffff
    return (n^(n>>16))/4294967296.


def plants(tile_id,rows,pool,meshes):
    group=collection('Trees · '+tile_id,pool)
    for i,(x,y,z,h,r,kind,seed,protected) in enumerate(rows):
        obj=bpy.data.objects.new(f'{kind} {tile_id} {i:04}',meshes[kind])
        obj.location=(x+5700,-z-1600,y)
        t=phase(seed)
        if kind=='tree' and not protected and t<.41:
            r*=.74
        obj.scale=(r,r*(.84+.16*((t*47)%1)),h)
        obj.rotation_euler.z=t*tau
        obj.display_type='BOUNDS'
        obj.display_bounds_type='BOX'
        group.objects.link(obj)


def make():
    data=json.loads((DATA/'layout.json').read_bytes())
    stats,tiles=data['stats'],data['tiles']
    assert data['origin']==[-5700,0,-1600] and len(tiles)==50
    assert (DATA/'geometry.bin').stat().st_size==stats['bytes']
    assert data['revision']==json.loads((P/'layout.json').read_bytes())['revision']
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.name='CDA · Survey library'
    root=collection('City context')
    root['engine_origin']=data['origin']
    root['source_revision']=data['revision']
    root['survey_statistics']=json.dumps(stats)
    surfaces=collection('Survey · streets, buildings and utilities',root)
    vegetation=collection('Vegetation · linked crowns',root)
    materials,meshes={},crowns()
    with (DATA/'geometry.bin').open('rb') as source:
        for i,(key,tile) in enumerate(tiles.items(),1):
            survey(key,tile,source,surfaces,materials)
            plants(key,tile['trees'],vegetation,meshes)
            if i%10==0:
                print('CDA survey',i,'of',len(tiles),flush=True)
        assert source.tell()==stats['bytes']
    assert sum(len(o.data.polygons) for o in surfaces.objects)==stats['triangles']
    total=sum(len(group.objects) for group in vegetation.children)
    assert total==stats['trees']+stats['originalTrees']+stats['verge']+stats['cdaVerge']
    assert all(im.packed_file for im in bpy.data.images if im.source=='FILE')
    scene.collection.children.link(root)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.clip_end=18000
                area.spaces.active.region_3d.view_distance=1300
    bpy.context.preferences.filepaths.save_version=0
    OUTPUT.parent.mkdir(exist_ok=True)
    result=bpy.ops.wm.save_as_mainfile(filepath=str(OUTPUT),compress=True)
    assert result=={'FINISHED'}
    print(OUTPUT,len(tiles),'tiles,',stats['triangles'],'triangles,',total,'plants,',
          len(bpy.data.images),'packed images',flush=True)


if __name__=='__main__':
    make()

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Attach the static Dr Tonpe Road survey to the editable Blender project.

The production browser already streams these meshes. This collection is for
authoring, alignment and inspection only. Export the new details separately.
"""
from array import array
import json
from pathlib import Path
import sys
import bpy

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'assets'
SURFACES = ROOT.parent / 'public' / 'surface' / 'cuttack'


def _material(layer, images):
    name, kind = layer['name'], layer['map']
    label = 'Survey · ' + name + (' · ' + kind if kind else '')
    material = bpy.data.materials.new(label)
    material.use_nodes = True
    tree = material.node_tree
    shader = next(n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Roughness'].default_value = .79 if kind == 'road' else .88
    tint = (*layer['tint'], 1.)
    material.diffuse_color = tint
    shader.inputs['Base Color'].default_value = tint
    if kind:
        if kind not in images:
            path = ASSETS/'road.webp' if kind == 'road' else ASSETS/'soil.webp' if kind=='grass' else SURFACES/(kind+'-albedo.webp')
            image = bpy.data.images.load(str(path), check_existing=True)
            if not image.packed_file:
                image.pack()
            images[kind] = image
        texture = tree.nodes.new('ShaderNodeTexImage')
        texture.image = images[kind]
        texture.extension = 'REPEAT'
        texture.location = (-770, 220)
        mult = tree.nodes.new('ShaderNodeMixRGB')
        mult.blend_type = 'MULTIPLY'
        mult.inputs[0].default_value = 1.
        mult.inputs[2].default_value = tint
        mult.location = (-435, 200)
        tree.links.new(texture.outputs[0], mult.inputs[1])
        tree.links.new(mult.outputs[0], shader.inputs['Base Color'])
    return material


def make(scene, sites):
    """Link the clipped survey and return original plus new world-space plants."""
    data = json.loads((ASSETS/'context.json').read_bytes())
    if data['revision'] != sites['revision'] or data['origin'] != [-5700,0,-1600]:
        raise ValueError('Context and street plan disagree. Run node src/context.mjs.')
    size = sum(layer['triangles'] for layer in data['layers'])*60
    if (ASSETS/'context.bin').stat().st_size != size:
        raise ValueError('Incomplete street geometry. Run node src/context.mjs.')
    collection = bpy.data.collections.new('Dr Tonpe Road · Original city context')
    collection['source'] = 'IndoLibre LOD0 / ' + data['revision']
    collection['strip_width_metres'] = 2*data['halfWidth']
    collection['engine_origin'] = data['origin']
    scene.collection.children.link(collection)
    materials, images = {}, {}
    with (ASSETS/'context.bin').open('rb') as source:
        for layer in data['layers']:
            # Per-corner UVs preserve tile cuts, opposing facade seams and
            # edge markings. Weld positions within each material independently.
            raw = array('f')
            raw.fromfile(source, layer['triangles']*15)
            if sys.byteorder != 'little':
                raw.byteswap()
            vertices, faces, uv, lookup = [], [], array('f'), {}
            for j in range(0,len(raw),15):
                indices = []
                # The simulation crosses two coplanar physical decks at
                # intersections. Separate only the Blender display surfaces
                # to prevent light rays from self-intersecting the duplicate.
                lift=0.
                if layer['name']=='Track_Surface_Road_100':
                    def across(k):
                        a=504.207-raw[k]
                        b=178.527+raw[k+1]
                        return abs(a*.366318509-b*.930489522-.008-.001405*max(0.,a*.930489522+b*.366318509-813.))
                    offsets=[across(k) for k in (j,j+5,j+10)]
                    if all(v<3.56 for v in offsets) and sum(v>3.42 for v in offsets)>=2:
                        lift=.005
                for k in (j,j+5,j+10):
                    point = raw[k],raw[k+1],raw[k+2]+lift
                    index = lookup.get(point)
                    if index is None:
                        index = lookup[point] = len(vertices)
                        vertices.append(point)
                    indices.append(index)
                if len(set(indices)) < 3:
                    continue
                faces.append(indices)
                for k in (j+3,j+8,j+13):
                    uv.extend((raw[k],raw[k+1]))
            if not faces:
                continue
            key = layer['name'],layer['map'],tuple(layer['tint'])
            if key not in materials:
                materials[key] = _material(layer,images)
            mesh = bpy.data.meshes.new('Survey · '+layer['name'])
            mesh.from_pydata(vertices, [], faces)
            mesh.materials.append(materials[key])
            layer_uv = mesh.uv_layers.new(name='UVMap')
            layer_uv.data.foreach_set('uv',uv)
            mesh.update()
            obj = bpy.data.objects.new(mesh.name,mesh)
            obj['source_mesh'] = layer['name']
            obj['survey_context'] = True
            collection.objects.link(obj)
    return data['vegetation']+[row[:7] for row in sites['trees']]

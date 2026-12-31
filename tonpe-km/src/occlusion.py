# SPDX-License-Identifier: AGPL-3.0-or-later
"""Short-range architectural contact shading for the Blender export.

Call bake(layers) once, after scene assembly and before combining the chunks.
Only the linear Paint RGB values on the authored facades are modified. Keep
the direct light, long tree shadows and time of day in the realtime renderer.
"""
from array import array
from functools import lru_cache
from math import cos, sin, sqrt
from time import perf_counter

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


RANGE = 3.15
TARGETS = ('Home ', 'Shop ', 'Kiosk ')
UP = Vector((0., 0., 1.))
FILL = Vector((-.21, .25, .945)).normalized()


@lru_cache(maxsize=2048)
def _hemisphere(x, y, z, count):
    """Cosine-weighted golden-angle sequence tied to the world vertical."""
    normal = Vector((x, y, z)).normalized()
    tangent = (UP.cross(normal) if abs(normal.z)<.99
               else Vector((1., 0., 0.)).cross(normal)).normalized()
    bitangent = normal.cross(tangent)
    samples = []
    for i in range(count):
        r2 = (i+.5)/count
        theta = i*2.399963229728653
        direction = (normal*sqrt(1-r2) + tangent*(sqrt(r2)*cos(theta)) +
                     bitangent*(sqrt(r2)*sin(theta)))
        # Diffuse skylight enters from above. A weaker ground contribution
        # leaves detail under concrete slab edges and behind railings.
        weight = .34 + .95*max(0.,direction.z) + .27*max(0.,direction.dot(FILL))**3
        samples.append((direction,weight))
    scale = 1/sum(weight for _,weight in samples)
    return tuple((ray,weight*scale) for ray,weight in samples)


def _scene_index(objects):
    positions, tris, anchors = [], [], {}
    for obj in objects:
        if obj.type!='MESH':
            continue
        mesh = obj.data
        offset = len(positions)
        anchors[obj] = offset
        matrix = obj.matrix_world
        positions.extend(matrix @ vertex.co for vertex in mesh.vertices)
        mesh.calc_loop_triangles()
        tris.extend((offset+a,offset+b,offset+c) for a,b,c in
                    (tri.vertices for tri in mesh.loop_triangles))
    return BVHTree.FromPolygons(positions,tris,all_triangles=True),positions,anchors


def bake(layers):
    """Bake contact shading on unjoined storefronts; return a short audit."""
    start = perf_counter()
    bpy.context.view_layer.update()
    authored = list(dict.fromkeys(obj for layer in layers.values() for obj in layer))
    targets = [obj for obj in authored if obj.name.startswith(TARGETS)]
    if not targets:
        raise ValueError('Run occlusion.bake(layers) before joining the house and shop meshes.')
    survey = [o for o in bpy.context.scene.objects if o.get('survey_context')]
    tree, positions, anchors = _scene_index(authored+survey)
    cast = tree.ray_cast
    loops = rays = 0
    total = 0.

    def shade(origin, directions):
        blocked = 0.
        for direction,weight in directions:
            dist = cast(origin,direction,RANGE)[3]
            if dist is not None:
                # Continuous falloff to zero at the search radius. A nearby
                # porch casts a deeper contact tone than the house next door.
                blocked += weight*(1.-dist/RANGE)/(1.+.65*dist)
        return blocked

    for obj in targets:
        mesh = obj.data
        paint = mesh.color_attributes.get('Paint')
        if not paint or paint.domain!='CORNER':
            raise ValueError('Expected Paint face corners on '+obj.name)
        values = array('f',[0.])*(4*len(mesh.loops))
        paint.data.foreach_get('color',values)
        offset = anchors[obj]
        normal_matrix = obj.matrix_world.to_3x3().inverted_safe().transposed()
        for polygon in mesh.polygons:
            if polygon.area < 1.e-10:
                continue
            normal = (normal_matrix @ polygon.normal).normalized()
            corners = [positions[offset+i] for i in polygon.vertices]
            # Bias outward by millimetres and slightly toward the face
            # interior. Grilles are open geometry, not a solid occluder.
            centre = sum(corners,Vector()) / len(corners)
            # Give wall panels the most samples. Millimetre-scale fittings
            # have many more vertices per metre and need fewer rays each.
            narrow = polygon.area < .018
            count = 9 if narrow else (16 if polygon.area < .38 else 24)
            samples = _hemisphere(round(normal.x,4),round(normal.y,4),round(normal.z,4),count)
            lift = normal*(.0017 if narrow else .003)
            mid = shade(centre+lift,samples)
            rays += count
            blend = .38 if narrow else .18
            for index,corner in zip(polygon.loop_indices,corners):
                to_centre = centre-corner
                t = min(.10,.027/max(1.e-6,to_centre.length))
                local = shade(corner+lift+to_centre*t,samples)
                rays += count
                ambient = (1.-blend)*local+blend*mid
                # Existing Paint carries foundation shading and painted
                # highlights. Keep a light floor, with cooler recesses.
                loss = min(.365,.47*ambient)
                k = index*4
                values[k] *= 1.-loss
                values[k+1] *= 1.-loss*.95
                values[k+2] *= 1.-loss*.86
                total += 1.-loss
                loops += 1
        paint.data.foreach_set('color',values)
        mesh.update()
    _hemisphere.cache_clear()
    stats = dict(objects=len(targets),corners=loops,rays=rays,
                 mean_gain=round(total/max(1,loops),4),seconds=round(perf_counter()-start,2))
    print('Architectural ambient occlusion',stats,flush=True)
    return stats

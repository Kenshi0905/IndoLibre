"""Single vertex-colour draw for distant 500 m tiles, with stitched ground."""
from collections import defaultdict
from math import floor
if __package__:
    from .glb import GLB
else:
    from glb import GLB


def write(batch, features, path):
    vertices, colours, indices = [], [], []
    def add(verts, faces, tint):
        n = len(vertices)
        vertices.extend(verts)
        indices.extend(n+i for i in faces)
        colours.extend([tint[:3]]*len(verts))

    # Preserve all stitched terrain edges and the river silhouettes already
    # present in the medium mesh. Reuse its graded terrain under highways.
    for key,(verts, faces, _, tint, _) in batch.groups.items():
        if key == "Terrain" or key == "Water" or key.startswith(("Green_","Track_Surface_")):
            add(verts,faces,tint)

    # Only the far model aggregates city blocks. Each 20 m cell uses the
    # highest point of its occupants and their clipped extent, with gaps
    # between blocks for the underlying street colour to show through.
    ox,_,oz = batch.origin
    cells = defaultdict(list)
    for f in features:
        if f["kind"] != "building":
            continue
        xx,yy,zz = zip(*f["points"])
        x0,x1 = max(0,min(xx)-ox), min(500,max(xx)-ox)
        z0,z1 = max(0,min(zz)-oz), min(500,max(zz)-oz)
        if x0>=x1 or z0>=z1:
            continue
        cells[floor((x0+x1)/40),floor((z0+z1)/40)].append(
            (x0,x1,z0,z1,f["_footing"],min(yy)+f["height"]))
    for (i,j),bounds in cells.items():
        x,x1,z,z1,y,top = zip(*bounds)
        u,v,w,r = min(x),max(x1),min(z),max(z1)
        a,b = min(y),max(top)
        if b<=a:
            continue
        floor_ring = [(u,a,w),(u,a,r),(v,a,r),(v,a,w)]
        top_ring = [(x,b,z) for x,_,z in floor_ring]
        shade = (.53,.47,.36) if (i+j)%3 else (.46,.49,.48)
        add(floor_ring+top_ring,[k for h in range(4) for k in
            (h,(h+1)%4,4+h,4+h,(h+1)%4,4+(h+1)%4)],shade)
        add(top_ring,[0,1,2,2,3,0],(.52,.48,.43))
    mesh = GLB()
    mesh.mesh("Skyline",vertices,indices,(1,1,1),normals=False,double_sided=True)
    mesh.doc["meshes"][0]["primitives"][0]["attributes"]["COLOR_0"] = mesh._attribute(colours,3)
    mesh.write(path)

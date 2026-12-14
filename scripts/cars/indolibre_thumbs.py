"""Offline orthographic thumbnails of the generated models, for the car picker.

This small software renderer handles translation-only nodes and solid materials.
Use LibreCorsa's car-thumbs script for imported assets and custom liveries.
"""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def render(g, path):
    doc = g.doc
    w, h = 1024, 512
    img = np.zeros((h, w, 4), np.uint8)
    depth = np.full((h, w), -np.inf)

    def read(index):
        a = doc["accessors"][index]
        offset = doc["bufferViews"][a["bufferView"]]["byteOffset"]
        dtype = {5126:"<f4", 5123:"<u2", 5125:"<u4"}[a["componentType"]]
        n = a["count"] * (3 if a["type"] == "VEC3" else 1)
        return np.frombuffer(g.data, dtype=dtype, count=n, offset=offset).reshape(-1,3)

    def unit(vec):
        return np.array(vec)/np.linalg.norm(vec)
    look = unit([.82,.30,.59])
    right = unit(np.cross((0,1,0), look))
    down = np.cross(right, look)
    view = np.array([right,down,look]).T
    key = unit([-.3,1,.6])
    soft = unit([1,.35,-.75])
    shadow = Image.new("RGBA", (w,h))
    ImageDraw.Draw(shadow).ellipse((70,247,w-72,452),fill=(1,7,15,128))
    shadow = shadow.filter(ImageFilter.GaussianBlur(19))

    def draw(node, translation):
        n = doc["nodes"][node]
        pos = translation + n.get("translation", [0,0,0])
        for child in n.get("children",[]):
            draw(child, pos)
        if "mesh" not in n:
            return
        prim = doc["meshes"][n["mesh"]]["primitives"][0]
        material = doc["materials"][prim["material"]]
        pbr = material["pbrMetallicRoughness"]
        paint = np.array(pbr["baseColorFactor"][:3])
        faces = read(prim["indices"])
        vertices = read(prim["attributes"]["POSITION"]) + pos
        normals = read(prim["attributes"]["NORMAL"])[faces[:,0]]
        screen = (vertices - (0,.788,0)) @ view * 182 + (w/2,h/2,0)
        bright = .23 + .94*np.maximum(0, normals@key) + .42*np.maximum(0, normals@soft)
        gloss = (.99 - pbr["roughnessFactor"]) * np.maximum(0, normals@unit(key+look))**32
        colors = np.clip(bright[:,None]*paint+gloss[:,None]+material.get("emissiveFactor",0),0,1)
        colors = (255*colors**(1/2.2)).astype(np.uint8)
        for tri, color in zip(screen[faces], colors):
            (x,y,z), (x1,y1,z1), (x2,y2,z2) = tri
            det = (x1-x)*(y2-y)-(x2-x)*(y1-y)
            if det >= -1e-6:
                continue
            x0,y0 = np.maximum([0,0],tri[:,:2].min(0).astype(int))
            xmax,ymax = np.minimum([w,h],tri[:,:2].max(0).astype(int)+1)
            region = np.s_[y0:ymax,x0:xmax]
            dy,dx = np.ogrid[y0:ymax,x0:xmax]
            u = ((dx-x)*(y2-y)-(dy-y)*(x2-x))/det
            v = ((dy-y)*(x1-x)-(dx-x)*(y1-y))/det
            d = z + (z1-z)*u + (z2-z)*v
            visible = (u>=0)&(v>=0)&(u+v<=1)&(d>depth[region])
            depth[region][visible] = d[visible]
            img[region][visible] = [*color,255]
    draw(0,np.zeros(3))
    shadow.alpha_composite(Image.fromarray(img))
    shadow.resize((512,256), Image.Resampling.LANCZOS).save(path,quality=93)

"""Small deterministic glTF 2.0 writer for generated IndoLibre assets.

An index returned by mesh/node is a node ID, including when used as a parent.
All arrays are tightly packed and each attribute gets its own buffer view so
meshopt can encode them without re-quantizing metric positions or collider data.
"""
from __future__ import annotations

import json
import math
import struct
import sys
from array import array
from itertools import chain
from pathlib import Path


def _bytes(values):
    if sys.byteorder != "little":
        values.byteswap()
    return values.tobytes()


def _normals(vertices, indices):
    out = [[0., 0., 0.] for _ in vertices]
    for start in range(0, len(indices), 3):
        i, j, k = indices[start:start+3]
        a, b, c = vertices[i], vertices[j], vertices[k]
        ux, uy, uz = (b[t]-a[t] for t in range(3))
        vx, vy, vz = (c[t]-a[t] for t in range(3))
        x, y, z = uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx
        for n in (out[i], out[j], out[k]):
            n[0] += x
            n[1] += y
            n[2] += z
    for i, n in enumerate(out):
        length = math.hypot(*n)
        out[i] = tuple(v/length for v in n) if length else (0., 1., 0.)
    return out


class GLB:
    def __init__(self):
        self.doc = {
            "asset": {"version": "2.0", "generator": "IndoLibre"},
            "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
            "materials": [], "accessors": [], "bufferViews": [],
        }
        self.data = bytearray()
        self._materials = {}

    def node(self, name, *, extras=None, translation=None, rotation=None, parent=None):
        n = {"name": name}
        if extras:
            n["extras"] = extras
        if translation is not None:
            n["translation"] = list(translation)
        if rotation is not None:
            n["rotation"] = list(rotation)
        index = len(self.doc["nodes"])
        if parent is None:
            self.doc["scenes"][0]["nodes"].append(index)
        else:
            self.doc["nodes"][parent].setdefault("children", []).append(index)
        self.doc["nodes"].append(n)
        return index

    def _view(self, payload, target=None):
        self.data.extend(bytes(-len(self.data) % 4))
        view = {"buffer": 0, "byteOffset": len(self.data), "byteLength": len(payload)}
        if target:
            view["target"] = target
        self.data.extend(payload)
        self.doc["bufferViews"].append(view)
        return len(self.doc["bufferViews"])-1

    def texture(self, png):
        """Append an embedded PNG. Default glTF repeat wrapping is intentional."""
        images = self.doc.setdefault("images", [])
        textures = self.doc.setdefault("textures", [])
        images.append({"bufferView": self._view(png), "mimeType": "image/png"})
        textures.append({"source": len(images)-1})
        return len(textures)-1

    def _attribute(self, vectors, size, bounds=False):
        values = array("f", chain.from_iterable(vectors))
        if len(values) != size*len(vectors) or not all(map(math.isfinite, values)):
            raise ValueError("Invalid vertex attribute")
        acc = {"bufferView": self._view(_bytes(values), 34962), "componentType": 5126,
               "count": len(vectors), "type": f"VEC{size}"}
        if bounds:
            acc["min"] = [min(values[i::size]) for i in range(size)]
            acc["max"] = [max(values[i::size]) for i in range(size)]
        self.doc["accessors"].append(acc)
        return len(self.doc["accessors"])-1

    def _indices(self, indices):
        short = max(indices) < 65535
        payload = _bytes(array("H" if short else "I", indices))
        acc = {"bufferView": self._view(payload, 34963), "componentType": 5123 if short else 5125,
               "count": len(indices), "type": "SCALAR"}
        self.doc["accessors"].append(acc)
        return len(self.doc["accessors"])-1

    def mesh(self, name, vertices, indices, color=(.3, .3, .3, 1.), *,
             extras=None, mode=4, translation=None, rotation=None, parent=None,
             normals=None, uvs=None, metallic=0., roughness=.9, double_sided=False,
             emissive=None, material_name=None, material_extras=None, texture=None,
             emissive_texture=None, position_accessor=None):
        """Write a mesh node. Color is linear RGB(A). Pass normals=False to omit."""
        vertices, indices = list(vertices), list(indices)
        if indices and hasattr(indices[0], "__iter__"):
            indices = list(chain.from_iterable(indices))
        if not indices or min(indices) < 0 or max(indices) >= len(vertices):
            raise ValueError(f"Empty or invalid indices for {name}")
        if (mode == 4 and len(indices) % 3) or (mode == 1 and len(indices) % 2):
            raise ValueError(f"Incomplete primitive for {name}")
        if position_accessor is None:
            position_accessor = self._attribute(vertices, 3, bounds=True)
        elif self.doc["accessors"][position_accessor]["count"] != len(vertices):
            raise ValueError(f"Mismatched position count for {name}")
        attrs = {"POSITION": position_accessor}
        if normals is None and mode == 4:
            normals = _normals(vertices, indices)
        for attr, values, size in (("NORMAL", normals, 3), ("TEXCOORD_0", uvs, 2)):
            if values is not None and values is not False:
                if len(values) != len(vertices):
                    raise ValueError(f"Mismatched {attr} length for {name}")
                attrs[attr] = self._attribute(values, size)
        rgba = list(color)
        if len(rgba) == 3:
            rgba.append(1.)
        pbr = {"baseColorFactor": rgba, "metallicFactor": metallic, "roughnessFactor": roughness}
        mat = {"name": material_name or name, "pbrMetallicRoughness": pbr}
        if rgba[3] < 1:
            mat["alphaMode"] = "BLEND"
        if double_sided:
            mat["doubleSided"] = True
        if emissive is not None:
            mat["emissiveFactor"] = list(emissive)
        if texture is not None:
            pbr["baseColorTexture"] = {"index": texture}
        if emissive_texture is not None:
            mat["emissiveTexture"] = {"index": emissive_texture}
        if material_extras:
            mat["extras"] = material_extras
        key = json.dumps(mat, sort_keys=True)
        if key not in self._materials:
            self._materials[key] = len(self.doc["materials"])
            self.doc["materials"].append(mat)
        prim = {"attributes": attrs, "indices": self._indices(indices),
                "mode": mode, "material": self._materials[key]}
        index = self.node(name, extras=extras, translation=translation, rotation=rotation, parent=parent)
        self.doc["nodes"][index]["mesh"] = len(self.doc["meshes"])
        self.doc["meshes"].append({"name": name, "primitives": [prim]})
        return index

    def write(self, path):
        doc = {k: v for k, v in self.doc.items() if v != []}
        if self.data:
            doc["buffers"] = [{"byteLength": len(self.data)}]
        header = json.dumps(doc, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        header += b" " * (-len(header) % 4)
        binary = bytes(self.data) + bytes(-len(self.data) % 4)
        size = 20 + len(header) + (8 + len(binary) if binary else 0)
        with Path(path).open("wb") as out:
            out.write(struct.pack("<4sIII4s", b"glTF", 2, size, len(header), b"JSON"))
            out.write(header)
            if binary:
                out.write(struct.pack("<I4s", len(binary), b"BIN\0"))
                out.write(binary)

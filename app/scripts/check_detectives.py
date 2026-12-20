"""Check exported models in Blender with --background --factory-startup --python-exit-code 1 --python scripts/check_detectives.py."""
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree


def check_asset(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
    # Welding duplicate seam vertices only affects this temporary import.
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=0.00009)
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    trees = {
        obj.name: BVHTree.FromPolygons(
            [obj.matrix_world @ v.co for v in obj.data.vertices],
            [list(p.vertices) for p in obj.data.polygons],
        )
        for obj in meshes
    }
    pending = [next(iter(trees))]
    reached = set(pending)
    while pending:
        current = trees[pending.pop()]
        for name, tree in trees.items():
            if name not in reached and current.overlap(tree):
                pending.append(name)
                reached.add(name)
    print(path.name, len(reached), "of", len(meshes), "parts connected in the rest pose")
    if len(reached) != len(meshes):
        raise ValueError(f"Disconnected geometry in {path.name}: {sorted(trees.keys() - reached)}")


media = Path(__file__).resolve().parents[1] / "public" / "media"
for role in ("reporter", "analyst", "detective"):
    check_asset(media / f"{role}.glb")

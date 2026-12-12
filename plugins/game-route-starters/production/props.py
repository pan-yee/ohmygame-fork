"""Blender 4.5 local static prop cleanup and optional isometric sprite export."""
import argparse
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def apply(obj, modifier):
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def simplify(obj, budget):
    obj.data.calc_loop_triangles()
    count = len(obj.data.loop_triangles)
    if count > budget:
        decimate = obj.modifiers.new("Triangle budget", "DECIMATE")
        decimate.ratio = budget / count
        decimate.use_collapse_triangulate = True
        apply(obj, decimate)


def export(obj, target):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(filepath=str(target), use_selection=True,
                              export_format="GLB", export_vertex_color="ACTIVE",
                              export_all_vertex_colors=False, export_animations=False)


def build(source, dest, budget, sprite):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source))
    scene = bpy.context.scene
    meshes = [item for item in scene.objects if item.type == "MESH"]
    if not meshes or bpy.data.actions or bpy.data.armatures or any(obj.data.shape_keys for obj in meshes):
        raise ValueError("Static props only. Preserve animated assets in a separate rig workflow.")
    bpy.ops.object.select_all(action="DESELECT")
    for item in meshes:
        world = item.matrix_world.copy()
        item.parent = None
        item.matrix_world = world
        item.select_set(True)
    obj = meshes[0]
    bpy.context.view_layer.objects.active = obj
    if len(meshes) > 1:
        bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    lo = Vector(map(min, zip(*obj.bound_box)))
    hi = Vector(map(max, zip(*obj.bound_box)))
    center = Vector(((lo.x + hi.x)/2, (lo.y + hi.y)/2, lo.z))
    for vertex in obj.data.vertices:
        vertex.co -= center
    scale = max(hi - lo)
    if scale <= 0:
        raise ValueError("Degenerate mesh")
    bevel = obj.modifiers.new("Micro bevel", "BEVEL")
    bevel.width = scale * 0.0015
    bevel.segments = 2
    bevel.limit_method = "ANGLE"
    bevel.angle_limit = math.radians(40)
    apply(obj, bevel)
    simplify(obj, budget)
    if not obj.data.uv_layers:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=0.02)
        bpy.ops.object.mode_set(mode="OBJECT")
    if not obj.data.materials:
        obj.data.materials.append(bpy.data.materials.new("Matte"))
    for material in obj.data.materials:
        material.use_nodes = True
        node = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        for name, value in [("Metallic", 0.65 if node.inputs["Metallic"].default_value > 0.5 else 0.0),
                            ("Roughness", 0.84)]:
            if not node.inputs[name].is_linked:
                node.inputs[name].default_value = value
    for image in bpy.data.images:
        if max(image.size) > 1024:
            image.scale(*[max(1,round(n*1024/max(image.size))) for n in image.size])
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.render.bake.target = "VERTEX_COLORS"
    colors = obj.data.color_attributes
    layer = colors.new(name="VertexAO", type="FLOAT_COLOR", domain="CORNER")
    colors.active_color = layer
    bpy.ops.object.bake(type="AO")
    dest.mkdir(parents=True, exist_ok=True)
    export(obj, dest / (source.stem + ".glb"))
    if sprite:
        scene.world = bpy.data.worlds.new("Studio fill")
        scene.world.color = (0.35, 0.35, 0.35)
        scene.render.film_transparent = True
        scene.render.resolution_x = scene.render.resolution_y = 512
        scene.render.resolution_percentage = 100
        scene.render.image_settings.color_mode = "RGBA"
        scene.view_settings.view_transform = "AgX"
        bpy.ops.object.light_add(type="SUN", rotation=(math.radians(55),0,math.radians(-35)))
        bpy.context.object.data.energy = 3
        bpy.ops.object.camera_add(location=(2*scale,-2*scale,2.3*scale))
        cam = bpy.context.object
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = scale * 1.9
        cam.rotation_euler = (Vector((0,0,(hi.z-lo.z)*0.5))-cam.location).to_track_quat("-Z","Y").to_euler()
        scene.camera = cam
        scene.render.filepath = str(dest / (source.stem + ".png"))
        bpy.ops.render.render(write_still=True)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    obj.data.calc_loop_triangles()
    simplify(obj, max(100, min(budget, len(obj.data.loop_triangles))//3))
    export(obj, dest / (source.stem + "-lod1.glb"))


parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
parser.add_argument("destination", type=Path)
parser.add_argument("--budget", type=int, default=5000)
parser.add_argument("--sprite", action="store_true")
args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
if args.destination.resolve() == args.source.parent.resolve() or args.budget < 300:
    raise ValueError("Choose a separate destination and a budget >= 300")
build(args.source.resolve(), args.destination.resolve(), args.budget, args.sprite)

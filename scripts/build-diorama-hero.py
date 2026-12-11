"""Build and Cycles-bake the diorama waystone reference asset in Blender 4.5."""

import argparse
import json
from pathlib import Path
import sys

import bpy


def material(name, color, metallic=0, roughness=0.84):
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    nodes = value.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    ao = nodes.new("ShaderNodeVertexColor")
    ao.layer_name = "BakedAO"
    value.node_tree.links.new(ao.outputs["Color"], shader.inputs["Base Color"])
    return value


def part(name, surface, width, segments=3):
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(surface)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel = obj.modifiers.new("Micro bevel", "BEVEL")
    bevel.width = width
    bevel.segments = segments
    return obj


def block(name, center, size, surface, edge=0.025):
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    bpy.context.object.scale = size
    return part(name, surface, edge)


def ring(name, radius, depth, z, surface):
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=radius, depth=depth, location=(0, 0, z))
    return part(name, surface, 0.018)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--exporter", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--spec", type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 32
    scene.cycles.seed = 17
    scene.world = bpy.data.worlds.new("Bake world")

    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    stone, stone_light, bronze, jade = [
        material(entry["name"], entry["color"], entry["metallic"], entry["roughness"])
        for entry in spec["materials"]
    ]

    parts = [
        ring("Faceted foot", 0.88, 0.16, 0.08, stone),
        ring("Stepped plinth", 0.72, 0.16, 0.22, stone_light),
        block("Recessed back panel", (0, 0.16, 0.83), (0.72, 0.24, 1.04), stone),
        block("Left upright", (-0.39, -0.04, 0.86), (0.24, 0.44, 1.18), stone_light),
        block("Right upright", (0.39, -0.04, 0.86), (0.24, 0.44, 1.18), stone_light),
        block("Upper lintel", (0, -0.035, 1.48), (1.13, 0.49, 0.18), stone_light),
        block("Bronze crest band", (0, -0.06, 1.60), (0.82, 0.39, 0.09), bronze),
        block("Central jade inset", (0, -0.025, 0.95), (0.33, 0.17, 0.4), jade, 0.04),
        block("Lower inscription rail", (0, -0.13, 0.55), (0.55, 0.12, 0.055), bronze, 0.01),
    ]
    # Keep the editable structural parts and their original Bevel modifiers.
    source_collection = bpy.data.collections.new("Editable parts")
    scene.collection.children.link(source_collection)
    baked_collection = bpy.data.collections.new("Baked export")
    scene.collection.children.link(baked_collection)
    copies = []
    for obj in parts:
        for collection in list(obj.users_collection):
            collection.objects.unlink(obj)
        source_collection.objects.link(obj)
        copy = obj.copy()
        copy.data = obj.data.copy()
        baked_collection.objects.link(copy)
        copies.append(copy)
        bpy.context.view_layer.objects.active = copy
        for modifier in list(copy.modifiers):
            bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.ops.object.select_all(action="DESELECT")
    for copy in copies:
        copy.select_set(True)
    bpy.context.view_layer.objects.active = copies[0]
    bpy.ops.object.join()
    joined = bpy.context.object
    joined.name = "Waystone"
    scene.cursor.location = (0, 0, 0)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    source_collection.hide_render = True
    source_collection.hide_viewport = True
    attribute = joined.data.color_attributes.new(name="BakedAO", type="FLOAT_COLOR", domain="CORNER")
    joined.data.color_attributes.active_color = attribute
    scene.render.bake.target = "VERTEX_COLORS"
    bpy.ops.object.bake(type="AO")

    args.source.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.source.resolve()))
    import runpy
    sys.argv = [str(args.exporter), "--", "--output", str(args.output), "--collection", baked_collection.name]
    runpy.run_path(str(args.exporter), run_name="__main__")


if __name__ == "__main__":
    main()

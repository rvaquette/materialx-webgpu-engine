"""Export a Blender scene to a new USD directory using Blender's USD exporter."""

import argparse
from pathlib import Path
import sys

import bpy


def warn_materials():
    for material in bpy.data.materials:
        if not material.node_tree:
            continue
        nodes = material.node_tree.nodes
        if sum(node.type == "BSDF_PRINCIPLED" for node in nodes) > 1:
            print(
                f"Warning: material {material.name!r} has multiple Principled BSDF nodes; "
                "Blender may export the wrong one.",
                file=sys.stderr,
            )
        unsupported = sorted({
            node.type for node in nodes
            if node.type in {"BUMP", "TEX_NOISE", "TEX_VORONOI"}
            and any(socket.is_linked for socket in node.outputs)
        })
        if unsupported:
            print(
                f"Warning: material {material.name!r} uses {', '.join(unsupported)}; "
                "the USD material may require baking or reconstruction.",
                file=sys.stderr,
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Input .blend file")
    parser.add_argument("output", type=Path, help="Output .usd, .usda or .usdc file in a new directory")
    parser.add_argument("--animation", action="store_true", help="Export the scene's animation frame range")
    if "--" not in sys.argv:
        parser.error("Pass converter arguments after Blender's -- separator")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])

    source = args.source.resolve()
    output = args.output.resolve()
    if source.suffix.lower() != ".blend" or not source.is_file():
        parser.error(f"Input is not an existing .blend file: {source}")
    if output.suffix.lower() not in {".usd", ".usda", ".usdc"}:
        parser.error("Output must have a .usd, .usda or .usdc extension")
    if output.parent.exists():
        parser.error(f"Output directory must not already exist: {output.parent}")
    if not output.parent.parent.is_dir():
        parser.error(f"Output directory's parent does not exist: {output.parent.parent}")

    result = bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False)
    if "FINISHED" not in result:
        raise RuntimeError(f"Blender could not open {source}: {result}")
    warn_materials()
    output.parent.mkdir()
    try:
        result = bpy.ops.wm.usd_export(
            filepath=str(output),
            export_animation=args.animation,
            export_subdivision="TESSELLATE",
            evaluation_mode="RENDER",
            export_normals=True,
            export_textures_mode="NEW",
            relative_paths=True,
        )
        if "FINISHED" not in result or not output.is_file() or output.stat().st_size == 0:
            raise RuntimeError(f"Blender did not produce a USD file: {result}")
    except Exception:
        print(f"Export failed; inspect or remove the incomplete directory: {output.parent}", file=sys.stderr)
        raise
    print(f"Exported: {output}")
    print("Review Blender's export warnings: procedural materials and some shader inputs may not be preserved.")


if __name__ == "__main__":
    main()

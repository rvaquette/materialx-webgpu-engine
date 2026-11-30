"""Local, offline TripoSR adapter. Paths are supplied only by the local server."""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import time


def progress(phase, completed):
    print("MX_PROGRESS " + json.dumps({"phase": phase, "completed": completed}), flush=True)


def digest(path):
    sha = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            sha.update(chunk)
    return sha.hexdigest()


def prepare_image(path):
    import numpy as np
    from PIL import Image

    with Image.open(path) as source:
        if source.format != "PNG" or source.mode != "RGBA" or source.size != (512, 512):
            raise ValueError("Expected a masked 512 x 512 RGBA PNG.")
        rgba = np.asarray(source, dtype=np.float32) / 255.0
    if not np.any(rgba[:, :, 3] > 0):
        raise ValueError("The object mask is empty.")
    if not np.any(rgba[:, :, 3] == 0):
        raise ValueError("The object crop must have a transparent margin.")
    alpha = rgba[:, :, 3:4]
    return Image.fromarray(np.rint((rgba[:, :, :3] * alpha + 0.5 * (1 - alpha)) * 255).astype(np.uint8))


def textured_mesh(mesh, baked):
    import numpy as np
    import trimesh
    from PIL import Image

    mapping = np.asarray(baked["vmapping"])
    vertices = np.asarray(mesh.vertices)[mapping]
    faces = np.asarray(baked["indices"]).reshape(-1, 3)
    uvs = np.asarray(baked["uvs"])
    colors = np.asarray(baked["colors"])
    if not len(vertices) or not len(faces) or len(faces) > 500_000:
        raise ValueError("Empty or over-budget reconstructed mesh.")
    if (vertices.shape != (len(vertices), 3) or uvs.shape != (len(vertices), 2)
            or not np.isfinite(vertices).all() or not np.isfinite(uvs).all()
            or not np.isfinite(colors).all() or faces.min() < 0 or faces.max() >= len(vertices)):
        raise ValueError("Invalid reconstructed geometry or texture.")
    # The upstream bake's first row is the OpenGL bottom row.
    texture = Image.fromarray(np.rint(np.clip(colors, 0, 1) * 255).astype(np.uint8)).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=texture, baseColorFactor=[255, 255, 255, 255],
        metallicFactor=0.0, roughnessFactor=1.0, alphaMode="OPAQUE",
    )
    result = trimesh.Trimesh(
        vertices=vertices, faces=faces, vertex_normals=np.asarray(mesh.vertex_normals)[mapping],
        visual=trimesh.visual.TextureVisuals(uv=uvs, material=material), process=False,
    )
    result.apply_transform(trimesh.transformations.rotation_matrix(-np.pi / 2, [1, 0, 0]))
    extent = result.extents.max()
    if not np.isfinite(extent) or extent < 1e-6:
        raise ValueError("Degenerate reconstructed mesh.")
    result.apply_translation(-result.bounds.mean(axis=0))
    result.apply_scale(1.8 / extent)
    return result


def probe(root):
    if sys.version_info < (3, 10):
        raise RuntimeError("Python 3.10 or later is required; use a dedicated environment.")
    sys.path.insert(0, str(root))
    modules = ["torch", "numpy", "PIL", "trimesh", "omegaconf", "einops",
               "transformers", "rembg", "onnxruntime", "imageio", "torchmcubes", "xatlas", "moderngl", "tsr"]
    missing = [name for name in modules if importlib.util.find_spec(name) is None]
    if missing:
        raise RuntimeError("Missing Python dependencies: " + ", ".join(missing))


def run(root, directory):
    progress("Chargement des bibliotheques Python et extensions", 0)
    probe(root)
    import numpy as np
    progress("Chargement de PyTorch", 0)
    import torch
    import trimesh
    import moderngl
    from omegaconf import OmegaConf
    progress("Chargement des dependances TripoSR", 0)
    from tsr.system import TSR
    from tsr.bake_texture import bake_texture

    started = time.monotonic()
    request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
    device = request["device"]
    resolution = request["mcResolution"]
    if resolution not in (64, 128, 256):
        raise ValueError("Unsupported extraction resolution.")
    if device == "cuda:0" and not torch.cuda.is_available():
        raise RuntimeError("CUDA requested but unavailable; no implicit CPU fallback.")
    progress("Verification des recadrages et du contexte OpenGL", 0)
    images = [prepare_image(directory / (obj["id"] + ".png")) for obj in request["objects"]]
    # Fail before loading a large checkpoint if the bake context is unavailable.
    context = moderngl.create_context(standalone=True)
    context.release()
    model_dir = Path(request["model"])
    progress("Verification des poids locaux", 0)
    weights_hash = digest(model_dir / "model.ckpt")
    if weights_hash != request["weightsSha256"]:
        raise ValueError("The checkpoint SHA-256 does not match the configured trusted weights.")
    cfg = OmegaConf.load(model_dir / "config.yaml")
    OmegaConf.resolve(cfg)
    expected_classes = {
        "image_tokenizer_cls": "tsr.models.tokenizers.image.DINOSingleImageTokenizer",
        "tokenizer_cls": "tsr.models.tokenizers.triplane.Triplane1DTokenizer",
        "backbone_cls": "tsr.models.transformer.transformer_1d.Transformer1D",
        "post_processor_cls": "tsr.models.network_utils.TriplaneUpsampleNetwork",
        "decoder_cls": "tsr.models.network_utils.NeRFMLP",
        "renderer_cls": "tsr.models.nerf_renderer.TriplaneNeRFRenderer",
    }
    if any(cfg.get(key) != value for key, value in expected_classes.items()):
        raise ValueError("Unexpected model configuration classes.")
    progress("Chargement de TripoSR (cache DINO requis)", 0)
    torch.manual_seed(1)
    model = TSR(cfg)
    model.load_state_dict(torch.load(model_dir / "model.ckpt", map_location="cpu", weights_only=True, mmap=True), assign=True)
    model.renderer.set_chunk_size(2048)
    model.to(device).eval()
    scene = trimesh.Scene()
    provenance = []
    with torch.inference_mode():
        for index, obj in enumerate(request["objects"]):
            object_id = obj["id"]
            if not object_id.isascii() or not object_id.replace("_", "a").isalnum():
                raise ValueError("Invalid object identifier.")
            path = directory / (object_id + ".png")
            image = images[index]
            progress("Inference : " + object_id, index)
            codes = model([image], device=device)
            progress("Extraction du maillage (" + str(resolution) + ") : " + object_id, index)
            mesh = model.extract_mesh(codes, has_vertex_color=False, resolution=resolution)[0]
            if not len(mesh.faces) or len(mesh.faces) > 500_000:
                raise ValueError("Empty or over-budget extracted mesh: " + object_id)
            progress("Cuisson de la texture : " + object_id, index)
            baked = bake_texture(mesh, model, codes[0], 512)
            output = textured_mesh(mesh, baked)
            # Presentation layout only: image-relative scene pose is not inferred by TripoSR.
            output.apply_translation([(index - (len(request["objects"]) - 1) / 2) * 2.4, 0, 0])
            output.metadata = {"selection": object_id, "label": obj["label"],
                               "appearance": "generated RGB atlas, not measured PBR"}
            scene.add_geometry(output, node_name=object_id, geom_name=object_id)
            provenance.append({"id": object_id, "label": obj["label"], "inputSha256": digest(path)})
            progress("Objet texture disponible : " + object_id, index + 1)
            del mesh, codes, baked, output
    scene.metadata = {"reconstruction": {
        "backend": "TripoSR", "commit": request["commit"], "weightsSha256": weights_hash,
        "configSha256": digest(model_dir / "config.yaml"), "device": device,
        "mcResolution": resolution, "textureResolution": 512, "chunkSize": 2048,
        "numbaJit": os.environ.get("NUMBA_DISABLE_JIT") != "1",
        "torch": torch.__version__, "numpy": np.__version__, "python": sys.version.split()[0],
        "elapsedSeconds": time.monotonic() - started, "objects": provenance,
        "placement": "presentation row, not reconstructed scene pose",
    }}
    progress("Assemblage du GLB avec textures incorporees", len(provenance))
    (directory / "scene.glb").write_bytes(scene.export(file_type="glb"))


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--probe":
            probe(Path(sys.argv[2]))
            print(json.dumps({"dependencies": True, "python": sys.version.split()[0]}))
        elif len(sys.argv) == 4 and sys.argv[1] == "--run":
            run(Path(sys.argv[2]), Path(sys.argv[3]))
        else:
            raise ValueError("Usage: reconstruction-triposr.py --probe ROOT | --run ROOT DIRECTORY")
    except Exception as error:
        print(type(error).__name__ + ": " + str(error), file=sys.stderr, flush=True)
        sys.exit(1)

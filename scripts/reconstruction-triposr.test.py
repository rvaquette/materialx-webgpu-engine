import importlib.util
from io import BytesIO
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image
import trimesh

spec = importlib.util.spec_from_file_location(
    "worker", Path(__file__).resolve().parents[1] / "tools" / "reconstruction-triposr.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class TripoSRAdapterTests(unittest.TestCase):
    def test_preparation_discards_hidden_rgb_and_rejects_empty_masks(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "crop.png"
            pixels = np.zeros((512, 512, 4), dtype=np.uint8)
            pixels[:, :, :3] = [255, 0, 0]
            pixels[200:300, 200:300] = [0, 255, 0, 255]
            Image.fromarray(pixels).save(path)
            image = worker.prepare_image(path)
            self.assertEqual(image.getpixel((0, 0)), (128, 128, 128))
            self.assertEqual(image.getpixel((256, 256)), (0, 255, 0))
            pixels[:, :, 3] = 0
            Image.fromarray(pixels).save(path)
            with self.assertRaisesRegex(ValueError, "empty"):
                worker.prepare_image(path)

    def test_uv_remapping_and_rgb_atlas_survive_real_glb_roundtrip(self):
        mesh = trimesh.Trimesh(vertices=[[0, 0, 0], [1, 0, 0], [0, 1, 1]],
                               faces=[[0, 1, 2]], process=False)
        baked = {
            "vmapping": np.array([2, 0, 1, 2]),
            "indices": np.array([[1, 2, 0]]),
            "uvs": np.array([[0, 1], [0, 0], [1, 0], [1, 1]]),
            "colors": np.array([[[1, 0, 0, 1], [0, 1, 0, 1]],
                                [[0, 0, 1, 1], [1, 1, 0, 1]]]),
        }
        result = worker.textured_mesh(mesh, baked)
        scene = trimesh.Scene()
        scene.add_geometry(result, node_name="objet1", geom_name="objet1")
        data = scene.export(file_type="glb")
        self.assertEqual(data[:4], b"glTF")
        restored = trimesh.load(BytesIO(data), file_type="glb", process=False)
        actual = restored.geometry["objet1"]
        np.testing.assert_array_equal(actual.faces, baked["indices"])
        np.testing.assert_allclose(actual.visual.uv, baked["uvs"])
        self.assertEqual(actual.visual.material.baseColorTexture.getpixel((0, 0)), (0, 0, 255, 255))
        self.assertAlmostEqual(actual.extents.max(), 1.8, places=5)
        self.assertEqual(actual.visual.material.metallicFactor, 0)


if __name__ == "__main__":
    unittest.main()

import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch


MODULE_PATH = Path(__file__).with_name("blend-to-usd.py")


class BlenderExportTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source.blend"
        self.source.touch()
        self.output = self.root / "export" / "scene.usda"
        self.calls = []
        self.blender = types.SimpleNamespace(
            data=types.SimpleNamespace(materials=[]),
            ops=types.SimpleNamespace(wm=types.SimpleNamespace(
                open_mainfile=self.open_file,
                usd_export=self.export,
            )),
        )
        spec = importlib.util.spec_from_file_location("blend_to_usd", MODULE_PATH)
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"bpy": self.blender}):
            spec.loader.exec_module(self.module)

    def export(self, **kwargs):
        self.calls.append(("export", kwargs))
        Path(kwargs["filepath"]).write_text("#usda 1.0\n", encoding="utf-8")
        return {"FINISHED"}

    def open_file(self, **kwargs):
        self.calls.append(("open", kwargs))
        return {"FINISHED"}

    def run_converter(self, *arguments):
        with patch.object(sys, "argv", ["blender", "--", *map(str, arguments)]):
            self.module.main()

    def test_exports_render_geometry_and_optional_animation(self):
        self.run_converter(self.source, self.output, "--animation")
        self.assertTrue(self.output.is_file())
        self.assertEqual(self.calls[0][0], "open")
        options = self.calls[1][1]
        self.assertTrue(options["export_animation"])
        self.assertEqual(options["export_subdivision"], "TESSELLATE")
        self.assertEqual(options["evaluation_mode"], "RENDER")
        self.assertTrue(options["relative_paths"])

    def test_existing_directory_is_never_overwritten(self):
        self.output.parent.mkdir()
        self.output.write_text("existing", encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_converter(self.source, self.output)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "existing")
        self.assertEqual(self.calls, [])

    def test_failed_export_is_not_reported_as_success(self):
        self.blender.ops.wm.usd_export = lambda **kwargs: {"CANCELLED"}
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(RuntimeError):
            self.run_converter(self.source, self.output)

    def test_failed_open_does_not_create_output(self):
        self.blender.ops.wm.open_mainfile = lambda **kwargs: {"CANCELLED"}
        with self.assertRaises(RuntimeError):
            self.run_converter(self.source, self.output)
        self.assertFalse(self.output.parent.exists())


if __name__ == "__main__":
    unittest.main()

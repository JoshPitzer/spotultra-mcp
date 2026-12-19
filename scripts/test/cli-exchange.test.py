"""Check the standalone CLI exchange snapshot against a reviewed corpus."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


MCP = Path(__file__).resolve().parents[2]
CORPUS = Path(os.getenv("SPOTULTRA_TEST_CORPUS_ROOT") or MCP.parent / "spotultra-corpus")
OUTPUT = Path("packages/servers/cli/config/shared/exchange.json")


class Exchange(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.script = self.root / "scripts/cli-exchange.py"
        self.script.parent.mkdir()
        shutil.copyfile(MCP / "scripts/cli-exchange.py", self.script)
        self.output = self.root / OUTPUT
        self.output.parent.mkdir(parents=True)
        self.cli = self.root / "corpus/cli"
        for file in ("exchange/tools.yaml", "exchange/layout.yaml", "exchange/kinds.yaml", "profiling-kit/notebook.yaml"):
            target = self.cli / file
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(CORPUS / "cli" / file, target)

    def invoke(self, mode, *, success=True):
        result = subprocess.run(
            [sys.executable, str(self.script), mode, "--corpus", str(self.cli.parent)],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode == 0, success, result.stderr)

    def test_projection_is_current_and_check_never_rewrites_it(self):
        self.invoke("build")
        snapshot = self.output.read_bytes()
        self.assertEqual(snapshot, (MCP / OUTPUT).read_bytes())
        self.invoke("check")
        self.output.write_bytes(snapshot + b" ")
        self.invoke("check", success=False)
        self.assertEqual(self.output.read_bytes(), snapshot + b" ")

    def test_unsafe_layout_and_incompatible_protocol_cannot_replace_the_snapshot(self):
        self.invoke("build")
        snapshot = self.output.read_bytes()
        for file, before, after in [
            ("layout", "model: [model, properties.json]", "model: [.., properties.json]"),
            ("layout", "run: run", "run: run\\elsewhere"),
            ("layout", "report: [report, properties.json]", "report: [model, properties.json]"),
            ("tools", "run_id: run_id", "run_id: different"),
            ("tools", "workspace: workspace", "workspace: workspace\n  workspace: workspace"),
            ("tools", "failed: failed", "failed: completed"),
            ("kinds", "report: Report", "report: constructor"),
        ]:
            with self.subTest(file=file, before=before):
                path = self.cli / "exchange" / (file + ".yaml")
                original = path.read_text(encoding="utf-8")
                self.assertIn(before, original)
                path.write_text(original.replace(before, after, 1), encoding="utf-8")
                self.invoke("build", success=False)
                self.assertEqual(self.output.read_bytes(), snapshot)
                path.write_text(original, encoding="utf-8")


if __name__ == "__main__":
    unittest.main()

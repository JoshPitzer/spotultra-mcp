import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1]
VERSION = "0.12.3"


class ReviewedReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.root = self.base / "repository"
        self.scripts = self.root / "scripts"
        self.scripts.mkdir(parents=True)
        for source in SCRIPTS.glob("*.py"):
            shutil.copyfile(source, self.scripts / source.name)
        (self.root / "tooling").mkdir()
        shutil.copyfile(SCRIPTS.parent / "tooling/release-identity.json",
                        self.root / "tooling/release-identity.json")
        package = self.root / "packages/spotultra-mcp/package.json"
        package.parent.mkdir(parents=True)
        package.write_text(json.dumps({"version": VERSION}))
        (self.root / "pyproject.toml").write_text(f'[project]\nversion = "{VERSION}"\n')
        self.artifacts = self.base / "reviewed"
        self.artifacts.mkdir()
        self.publish = self.base / "dist"
        self.cwd = self.base / "unrelated"
        self.cwd.mkdir()
        self.files = []

    def manifest(self, component):
        names = ([f"spotultra-mcp-{VERSION}.tgz"] if component == "mcp" else
                 [f"spotultra-{VERSION}.tar.gz", f"spotultra-{VERSION}-py3-none-any.whl"])
        self.files = []
        for name in names:
            data = name.encode()
            (self.artifacts / name).write_bytes(data)
            self.files.append({"component": component, "version": VERSION,
                               "filename": name, "bytes": len(data),
                               "sha256": hashlib.sha256(data).hexdigest()})
        self.document = {"sources": {f"spotultra-{component}": {"commit": "reviewed-commit"}},
                         "packages": self.files + [{"component": "other"}]}
        self.save_manifest()

    def save_manifest(self):
        (self.artifacts / "RELEASE-MANIFEST.json").write_text(json.dumps(self.document))

    def execute(self, component="mcp", mode="run", tag="v" + VERSION, git_failure=None):
        argv = [str(self.scripts / "verify-reviewed-release.py"), "--component", component,
                "--artifacts", str(self.artifacts), "--publish-dir", str(self.publish)]
        if tag is not None:
            argv.extend(["--tag", tag])
        self.stdout = io.StringIO()
        self.git_calls = []
        self.copy_calls = []
        copyfile = shutil.copyfile

        def git(command, **kwargs):
            self.git_calls.append((command, kwargs))
            if len(self.git_calls) == git_failure:
                raise subprocess.CalledProcessError(1, command)

        def copy(source, destination):
            self.copy_calls.append((source, destination))
            return copyfile(source, destination)

        previous = Path.cwd()
        try:
            os.chdir(self.cwd)
            with patch.object(sys, "argv", argv), patch("subprocess.run", side_effect=git), \
                    patch("shutil.copyfile", side_effect=copy), contextlib.redirect_stdout(self.stdout):
                if mode == "import":
                    spec = importlib.util.spec_from_file_location("release_entry", argv[0])
                    module = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(module)
                    return vars(module)
                return runpy.run_path(argv[0], run_name="__main__")
        finally:
            os.chdir(previous)

    def test_components_execute_directly_and_on_import_from_another_directory(self):
        for component in ("mcp", "cli"):
            for mode in ("run", "import"):
                with self.subTest(component=component, mode=mode):
                    self.manifest(component)
                    namespace = self.execute(component, mode)
                    self.assertTrue(callable(namespace["verify_artifact"]))
                    paths = (["packages/spotultra-mcp", "tooling/build.json", "scripts/bundle.mjs"]
                             if component == "mcp" else ["src", "setup.py", "pyproject.toml", "README.md",
                                                         "LICENSE", "NOTICE", "release-corpus.json"])
                    self.assertEqual(self.git_calls, [
                        (["git", "merge-base", "--is-ancestor", "reviewed-commit", "HEAD"],
                         {"cwd": self.root, "check": True}),
                        (["git", "diff", "--quiet", "reviewed-commit", "HEAD", "--", *paths],
                         {"cwd": self.root, "check": True})])
                    self.assertEqual(self.copy_calls, [(self.artifacts / item["filename"],
                                                       self.publish / item["filename"]) for item in self.files])
                    self.assertEqual(self.stdout.getvalue(), "".join(
                        f'Reviewed artifact verified: {item["filename"]}\n' for item in self.files))
                    for item in self.files:
                        self.assertEqual((self.publish / item["filename"]).read_bytes(),
                                         (self.artifacts / item["filename"]).read_bytes())
                    shutil.rmtree(self.publish)

    def test_tag_validation_precedes_metadata_and_git(self):
        self.manifest("mcp")
        for tag, message in (("", "A beta release tag is required."),
                             ("v0.0.1", "A beta release tag is required."),
                             ("v0.01.2", "A beta release tag is required."),
                             ("v0.12.3\n", "A beta release tag is required."),
                             ("v1.0.0", "A beta release tag is required."),
                             ("v0.1٢.٣", "Tag differs from package identity."),
                             ("v0.12.4", "Tag differs from package identity.")):
            with self.subTest(tag=tag), self.assertRaisesRegex(AssertionError, message):
                self.execute(tag=tag)
            self.assertEqual(self.git_calls, [])
            self.assertFalse(self.publish.exists())

    def test_tag_defaults_to_environment(self):
        self.manifest("mcp")
        with patch.dict(os.environ, {"GITHUB_REF_NAME": "v" + VERSION}):
            self.execute(tag=None)
        self.assertEqual(len(self.copy_calls), 1)

    def test_cli_flags_and_help(self):
        for arguments in ([], ["--component", "unknown"], ["--help"]):
            with self.subTest(arguments=arguments), patch.object(sys, "argv", ["verify-reviewed-release.py", *arguments]), \
                    contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()), \
                    self.assertRaises(SystemExit) as error:
                runpy.run_path(str(self.scripts / "verify-reviewed-release.py"), run_name="__main__")
            self.assertEqual(error.exception.code, 0 if arguments == ["--help"] else 2)

    def test_git_failures_prevent_directory_creation(self):
        self.manifest("mcp")
        for failure in (1, 2):
            with self.subTest(failure=failure), self.assertRaises(subprocess.CalledProcessError):
                self.execute(git_failure=failure)
            self.assertEqual(len(self.git_calls), failure)
            self.assertFalse(self.publish.exists())

    def test_expected_filenames_checked_before_directory_creation(self):
        self.manifest("mcp")
        self.files[0]["filename"] = "unexpected.tgz"
        self.save_manifest()
        with self.assertRaises(AssertionError):
            self.execute()
        self.assertEqual(len(self.git_calls), 2)
        self.assertFalse(self.publish.exists())

    def test_nonempty_publish_directory_rejected(self):
        self.manifest("mcp")
        self.publish.mkdir()
        (self.publish / "existing").write_text("keep")
        with self.assertRaisesRegex(AssertionError, "Publish directory must be empty."):
            self.execute()
        self.assertEqual((self.publish / "existing").read_text(), "keep")
        self.assertEqual(self.copy_calls, [])

    def test_artifact_validation_preserves_partial_copy_order(self):
        for failure in ("version", "missing", "bytes", "sha256", "directory"):
            with self.subTest(failure=failure):
                self.manifest("cli")
                item = self.files[1]
                if failure == "missing":
                    (self.artifacts / item["filename"]).unlink()
                elif failure == "directory":
                    (self.artifacts / item["filename"]).unlink()
                    (self.artifacts / item["filename"]).mkdir()
                else:
                    item[failure] = {"version": "0.12.4", "bytes": 0, "sha256": "bad"}[failure]
                self.save_manifest()
                with self.assertRaises(AssertionError):
                    self.execute("cli")
                self.assertEqual(len(self.copy_calls), 1)
                self.assertEqual(len(list(self.publish.iterdir())), 1)
                shutil.rmtree(self.publish)
                for path in self.artifacts.iterdir():
                    if path.is_dir():
                        path.rmdir()


if __name__ == "__main__":
    unittest.main()

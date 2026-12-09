"""Verify and copy the exact reviewed release files before registry publication."""

import argparse
import json
import os
import re
import runpy
import shutil
import subprocess
from pathlib import Path


_helpers = runpy.run_path(str(Path(__file__).resolve().with_name("release_verification.py")))
verify_artifact = _helpers["verify_artifact"]
component_metadata = _helpers["component_metadata"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--component", choices=["mcp", "cli"], required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--publish-dir", type=Path, required=True)
    parser.add_argument("--tag", default=os.environ.get("GITHUB_REF_NAME", ""))
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    identity = json.loads((root / "tooling/release-identity.json").read_text())
    assert re.fullmatch(re.escape(identity["tagPrefix"]) + identity["versionPattern"], args.tag), "A beta release tag is required."
    version, repository, paths, expected = component_metadata(args.component, root)
    assert args.tag == identity["tagPrefix"] + version, "Tag differs from package identity."
    manifest = json.loads((args.artifacts / "RELEASE-MANIFEST.json").read_text())
    source = manifest["sources"][repository]["commit"]
    subprocess.run(
        ["git", "merge-base", "--is-ancestor", source, "HEAD"], cwd=root, check=True
    )
    subprocess.run(
        ["git", "diff", "--quiet", source, "HEAD", "--", *paths], cwd=root, check=True
    )
    files = [item for item in manifest["packages"] if item["component"] == args.component]
    assert {item["filename"] for item in files} == expected
    args.publish_dir.mkdir(exist_ok=True)
    assert not any(args.publish_dir.iterdir()), "Publish directory must be empty."
    for item in files:
        path = verify_artifact(item, version, args.artifacts)
        shutil.copyfile(path, args.publish_dir / path.name)
        print("Reviewed artifact verified:", path.name)


main()

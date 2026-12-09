import hashlib
import json
import tomllib


def verify_artifact(item, version, artifacts):
    assert item["version"] == version
    path = artifacts / item["filename"]
    assert path.name == item["filename"] and path.is_file()
    assert path.stat().st_size == item["bytes"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == item["sha256"], path.name
    return path


def component_metadata(component, root):
    if component == "mcp":
        package = json.loads((root / "packages/spotultra-mcp/package.json").read_text())
        version = package["version"]
        repository = "spotultra-mcp"
        paths = ["packages/spotultra-mcp", "tooling/build.json", "scripts/bundle.mjs"]
        expected = {f"spotultra-mcp-{version}.tgz"}
    else:
        version = tomllib.loads((root / "pyproject.toml").read_text())["project"]["version"]
        repository = "spotultra-cli"
        paths = [
            "src",
            "setup.py",
            "pyproject.toml",
            "README.md",
            "LICENSE",
            "NOTICE",
            "release-corpus.json",
        ]
        expected = {f"spotultra-{version}-py3-none-any.whl", f"spotultra-{version}.tar.gz"}
    return version, repository, paths, expected

import hashlib
import json


def verify_artifact(item, version, artifacts):
    assert item["version"] == version
    path = artifacts / item["filename"]
    assert path.name == item["filename"] and path.is_file()
    assert path.stat().st_size == item["bytes"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == item["sha256"], path.name
    return path


def component_metadata(root):
    package = json.loads((root / "packages/spotultra-mcp/package.json").read_text())
    identity = json.loads((root / "tooling/release-identity.json").read_text())
    version = package["version"]
    expected = {f"{identity['packageName']}-{version}.tgz"}
    return version, identity["repository"], identity["reviewedPaths"], expected

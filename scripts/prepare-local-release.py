"""Regenerate a local-only release directory from committed guide sources and a built MCP tarball."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import zipfile


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--packages-dir', type=Path, required=True)
    parser.add_argument('--archive', type=Path, required=True)
    args = parser.parse_args()
    root = args.packages_dir.resolve()
    archive = args.archive.resolve()
    repository = Path(__file__).resolve().parents[1]
    with tarfile.open(archive) as package:
        metadata = json.load(package.extractfile('package/package.json'))
        assert metadata['name'] == 'spotultra-mcp'
        assert package.extractfile('package/verify-auth.mjs').read()
        assert package.extractfile('package/dist/cli.mjs').read() == (repository / 'packages/spotultra-mcp/dist/cli.mjs').read_bytes()
    name = f"spotultra-mcp-{metadata['version']}.tgz"
    assert archive.name == name
    destination = root / name
    if destination.exists():
        assert digest(destination) == digest(archive), 'Do not reuse a released version with different bytes.'
    manifest_path = root / 'releases/current/manifest.json'
    manifest = json.loads(manifest_path.read_text())
    mcp = next(item for item in manifest['packages'] if item['component'] == 'mcp')
    superseded = mcp['filename']
    revision = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=repository, check=True, capture_output=True, text=True).stdout.strip()
    mcp.update(filename=name, version=metadata['version'], bytes=archive.stat().st_size, sha256=digest(archive), source_revision=revision)
    mcp.pop('azure', None)
    for entry in manifest['packages']:
        if entry['component'] != 'mcp':
            assert digest(root / entry['filename']) == entry['sha256']
    owners = ['install.md', 'platforms/windows.md', 'platforms/macos.md', 'clients/codex.md', 'clients/claude-code.md']
    for relative in owners + ['UPDATE-GITHUB-GIST.md']:
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(repository / 'docs/install' / relative, root / relative)
    for group in manifest['guides'].values():
        for entry in group.values():
            entry['url'] = entry['path']
            entry['sha256'] = digest(root / entry['path'])
    manifest['distribution'] = {'kind': 'local_packages', 'publication': 'Local build only. Use the included verified packages and guides; Azure/Gist publication is pending.'}
    manifest['bundle'] = {'path': 'spotultra-windows-install.zip', 'checksum_path': 'BUNDLE-SHA256.txt', 'publication': 'local-only'}
    encoded = json.dumps(manifest, indent=2) + '\n'
    manifest_path.write_text(encoded)
    (root / 'BUILD-MANIFEST.json').write_text(encoded)
    if archive != destination:
        shutil.copyfile(archive, destination)
    for platform in ['MACOS', 'WINDOWS']:
        path = root / f'INSTALL-{platform}.md'
        content = path.read_text()
        content = re.sub(r'(\[Shared installation guide\]\()[^)]+(\))', r'\g<1>install.md\2', content)
        content = re.sub(r'(\[Selected platform guide\]\()[^)]+(\))', lambda match: match[1] + f'platforms/{platform.lower()}.md' + match[2], content)
        path.write_text(content)
    files = [item['filename'] for item in manifest['packages']] + owners + ['INSTALL-WINDOWS.md', 'INSTALL-MACOS.md', 'BUILD-MANIFEST.json', 'releases/current/manifest.json']
    (root / 'SHA256SUMS.txt').write_text(''.join(digest(root / relative) + '  ' + relative + '\n' for relative in sorted(files)))
    files.append('SHA256SUMS.txt')
    bundle = root / 'spotultra-windows-install.zip'
    with zipfile.ZipFile(bundle, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
        for relative in sorted(files):
            info = zipfile.ZipInfo(relative)
            info.external_attr = 0o644 << 16
            output.writestr(info, (root / relative).read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(bundle) as output:
        assert output.testzip() is None and set(output.namelist()) == set(files)
        for relative in files:
            assert output.read(relative) == (root / relative).read_bytes()
    (root / 'BUNDLE-SHA256.txt').write_text(digest(bundle) + '  ' + bundle.name + '\n')
    if superseded != name:
        assert Path(superseded).name == superseded and superseded.startswith('spotultra-mcp-') and superseded.endswith('.tgz')
        (root / superseded).unlink(missing_ok=True)
    print(json.dumps({'mcp_version': metadata['version'], 'source_revision': revision, 'sha256': digest(destination), 'bundle_sha256': digest(bundle), 'zip_members': len(files), 'publication': 'local-only'}, indent=2))


if __name__ == '__main__':
    main()

# Use npm ci to verify the npm tarball against the committed SHA-512 hash.
# Keep the tool outside the application workspace, including on Windows.
set -euo pipefail
tool_dir="$RUNNER_TEMP/spotultra-npm"
mkdir -p "$tool_dir"
cp .github/npm/package.json .github/npm/package-lock.json "$tool_dir/"
cd "$tool_dir"
npm ci --ignore-scripts --no-audit --no-fund
node -p 'require("node:path").resolve("node_modules", ".bin")' >> "$GITHUB_PATH"

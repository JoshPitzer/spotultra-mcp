# Release SpotUltra MCP and CLI

SpotUltra MCP and CLI are installed and operated by an AI assistant. Public README files direct people to https://www.spotultra.com/try-now/; keep that entry point and do not duplicate the setup request or command sequence in these repositories. The installation guides are maintained in the `spotultra-website` repository (`web/src/try-now.njk`, `web/install.md` and `web/setup/`) and served from https://www.spotultra.com/install.md. They resolve the current npm and PyPI versions at install time, so a routine release does not change them.

## Release identities

| Component | Registry name | Workflow | GitHub environment |
| --- | --- | --- | --- |
| SpotUltra MCP | npm: `spotultra-mcp` | `publish-npm.yml` | `npm` |
| SpotUltra CLI | PyPI: `spotultra` | `publish-pypi.yml` | `pypi` |
| SpotUltra corpus | npm: `spotultra-corpus` | `publish-npm.yml` in `spotultra-corpus` | `npm` |

The current published versions are the ones the registries report: `npm view spotultra-mcp version`, `npm view spotultra-corpus version` and https://pypi.org/project/spotultra/. Each repository's `CHANGELOG.md` records what every version changed. Source edits do not publish a release. Each component stays below 1.0 during beta. A release that breaks compatibility with the other component, or with data an earlier version stored, raises the minor version (`0.1.x` to `0.2.0`); any other release raises the patch version. Each component is versioned on its own: a component gets a new version only when it changes, so an MCP release does not move the CLI's version, and a CLI or corpus release does not move the MCP's. When one release does need a matching release of the other component, its `CHANGELOG.md` entry names the version to use. The publishing environments permit tags of each beta minor version in use, so a publishing run dispatched from a tag needs that minor version's tag pattern in the `npm` or `pypi` environment first. A run dispatched from `main` needs none. A changed distribution receives a new version; never replace already distributed bytes under a reused version.

The MCP and the operations corpus ship together. A change that needs both is made in both repositories and released together, and an installation updates both. Publish the corpus first: setup installs it from npm. The corpus follows its own [release steps](https://github.com/JoshPitzer/spotultra-corpus/blob/main/CONTRIBUTING.md#publish-a-version).

## Source and artifact review

Commit the intended CLI and corpus source changes before building. The CLI build uses the exact committed corpus revision containing every referenced notebook cell, including `transport_batch.py` and `spark_datasets.py`; a dirty checkout's HEAD does not include its pending edits. The CLI records that revision in `release-corpus.json`, and the publishing workflow builds from that file alone. The optional `corpus_ref` input is only a check: the run stops if it differs from the pin. The pinned corpus commit must be on GitHub. Contributor CI uses the separate `SPOTULTRA_CI_CORPUS_REF` variable.

Review package names, versions, README copy, license and notices, dependency declarations, public source contents and archive contents before publishing. The shipped SQL Server adapter requires the declared PyArrow runtime dependency. Release verification checks its resolution on the supported Python and OS combinations, verifies the complete committed source build and runs the test suites. Static checks are not runtime acceptance.

## Publish an npm release

These are the steps to publish `spotultra-mcp`, in order. The sections after this one explain the controls they satisfy. The CLI follows the release steps in the `spotultra-cli` repository. The examples use `0.1.6`; substitute the new version.

1. **Record the release and bump the version.** In `CHANGELOG.md`, move the **Unreleased** entries under a new `## 0.1.6 — <YYYY-MM-DD>` heading. Set the version in both `packages/spotultra-mcp/package.json` and the lockfile:

   ```sh
   npm version 0.1.6 --workspace packages/spotultra-mcp --no-git-tag-version
   node scripts/check-npm-release.mjs
   ```

   The check fails if `package-lock.json` disagrees with the package version.

2. **Merge the release commit into `main`.** Complete the "Before you push" checklist in `CONTRIBUTING.md`, commit as `Release 0.1.6` in the same pull request as the changes it releases, confirm that Source checks and Contributor CI pass on the pull request, and merge it. They run once: the ruleset requires the branch to be up to date with `main`, so the merge commit holds the files they tested. Contributor CI also packs the application and installs it on macOS and Windows, so a packaging fault shows before the merge.

3. **Run the build-only workflow on that commit.** Leave `publish` unselected:

   ```sh
   gh workflow run publish-npm.yml --ref main
   gh run list --workflow publish-npm.yml --limit 1
   gh run watch <run-id>
   ```

   The build, both smoke tests and the provenance job must pass. Note the run's commit (`headSha` in `gh run view <run-id> --json headSha`); it must be the release commit from step 2.

4. **Download and review the built archive.** This archive is the exact file that will be published; publication does not rebuild it.

   ```sh
   gh run download <run-id> --name npm-release --dir release
   gh run download <run-id> --name release-provenance --dir release
   tar -tzf release/spotultra-mcp-0.1.6.tgz
   ```

   Review the file list, `package.json`, README, license and notices as described under "Source and artifact review".

5. **Write the release manifest and checksums** next to the archive. `RELEASE-MANIFEST.json` names the reviewed source commit and the archive's exact size and SHA-256 hash; the publishing job refuses to publish if any of them differ. Use the commit from step 3:

   ```sh
   cd release
   python3 - 0.1.6 <commit> <<'EOF'
   import hashlib, json, pathlib, sys
   version, commit = sys.argv[1:]
   path = pathlib.Path(f"spotultra-mcp-{version}.tgz")
   data = path.read_bytes()
   manifest = {
       "format_version": 1,
       "channel": "beta",
       "packages": [{
           "component": "mcp", "version": version, "kind": "npm_tarball",
           "filename": path.name, "bytes": len(data),
           "sha256": hashlib.sha256(data).hexdigest(), "license": "Apache-2.0",
       }],
       "sources": {"spotultra-mcp": {"repository": "JoshPitzer/spotultra-mcp", "commit": commit}},
   }
   pathlib.Path("RELEASE-MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n")
   EOF
   shasum -a 256 spotultra-mcp-0.1.6.tgz > SHA256SUMS.txt
   cd ..
   ```

6. **Create the tag and GitHub release.** With the maintainer's approval of the concrete release, create the `v0.1.6` tag on the release commit and attach the reviewed files and signed provenance. Use the version's `CHANGELOG.md` section, without its heading, as the notes:

   ```sh
   gh release create v0.1.6 --target <commit> --prerelease \
     --title "SpotUltra MCP 0.1.6 beta" --notes-file <notes.md> \
     release/spotultra-mcp-0.1.6.tgz release/RELEASE-MANIFEST.json release/SHA256SUMS.txt release/provenance.intoto.jsonl
   ```

   The tag must be `v` followed by the package version, and it is never moved or recreated afterwards.

7. **Run the publishing workflow.** With the maintainer's approval, dispatch it from `main` with the tag selected:

   ```sh
   gh workflow run publish-npm.yml --ref main -f release_tag=v0.1.6 -f publish=true
   ```

   The job checks that the tag matches the package version, that the manifest's commit is an ancestor of `main` with no later changes under `packages/spotultra-mcp`, `tooling/build.json` or `scripts/bundle.mjs`, and that the archive's name, size and hash match the manifest. It then publishes that archive to npm under `latest` using OIDC. If something was pushed to those paths since the release commit, dispatch from the tag instead (`--ref v0.1.6`).

8. **Verify and withdraw.** npm reports that the package "may take a few minutes to become available"; until then `npm view` still shows the old version and `npm pack` fails. Once it is available, confirm `npm view spotultra-mcp version` reports `0.1.6` and that the registry's archive is byte-identical to the reviewed one:

   ```sh
   npm pack spotultra-mcp@0.1.6 --pack-destination /tmp/npm-check
   shasum -a 256 /tmp/npm-check/spotultra-mcp-0.1.6.tgz release/spotultra-mcp-0.1.6.tgz
   ```

   Then withdraw the superseded versions and note each in `CHANGELOG.md`, as described under "Withdraw a version".

## Test signing without publishing

To verify signing when the current version is already on npm, run `gh workflow run publish-npm.yml --ref main -f verify_only=true -f publish=false`. The job builds, packs, smoke-tests and signs the archive. It skips the npm availability check and disables publication even if both options are selected. Keep verification artifacts separate from releases. Use the normal build above for a new version.

## Publishing controls

After both smoke tests pass on a build from `main`, a separate job signs the package digests using GitHub artifact attestations. Attach the resulting `provenance.intoto.jsonl` from that same run when creating the GitHub release. The publisher verifies every package against the signed bundle, workflow, source branch and exact tagged commit before uploading. If verification fails, stop and check the build run and release assets. Never substitute a bundle from another build.

The release workflows are manually dispatched. A build-only run prepares and checks candidates; it does not publish or run test suites. A publishing run is dispatched from `main` or a release tag, with the reviewed `v0.x.y` release selected in `release_tag` and `publish` explicitly selected. The publishing environment permits `main` and beta tags. Release tags are immutable, including when a workflow needs a deployment-only repair. The run downloads the reviewed GitHub release assets, verifies their exact SHA-256 hashes and reviewed source ancestry, and publishes those same files using OIDC. Publication does not rebuild packages. Publisher jobs have `contents: read` and `id-token: write` scoped to that job. Creating a tag does not start publication or suites.

Release tags, publishing runs, package publication and changes to registry publishing permissions each require the maintainer's approval of the concrete release. Installed copies of the MCP and CLI and the live website guides are not changed as part of preparing a release.

## Registry and GitHub configuration

Both registry accounts are named `spotultra`, and the GitHub owner is `JoshPitzer`. The source repositories are `spotultra-mcp` and `spotultra-cli`.

The `npm` and `pypi` GitHub environments and both trusted publishers are configured. PyPI project `spotultra` trusts owner `JoshPitzer`, repository `spotultra-cli`, workflow filename `publish-pypi.yml` and environment `pypi`. npm package `spotultra-mcp` trusts owner `JoshPitzer`, repository `spotultra-mcp`, workflow filename `publish-npm.yml` and environment `npm`. Renaming a publishing workflow file or environment breaks this trust, so update the registry settings with that change. Publishing does not use long-lived registry tokens.

The repositories are public with private vulnerability reporting, secret scanning, push protection, Dependabot alerts and Dependabot security updates enabled. The `Protect main` ruleset blocks force pushes to and deletion of `main`. Keep these settings enabled.

Keep the Apache-2.0 package metadata, the complete Apache 2.0 license text and the copyright notices consistent. Preserve third-party licenses and attribution notices.

## Contributor automation

`source-checks.yml` runs the static source, configuration and package identity checks on pull requests and manual runs. `contributor-ci.yml` (Contributor CI) builds each repository and runs its checks and test suites on pull requests and manual runs, on Linux, macOS and Windows. On macOS and Windows it also installs the packed application. Both are separate from publishing.

Contributor CI tests against the corpus commit in the `SPOTULTRA_CI_CORPUS_REF` repository variable, never the moving corpus `main`. Set it to a full 40-character commit when the code needs a newer corpus, before opening the pull request, and review code and corpus compatibility together. It is separate from the release pin. Fork pull requests receive no repository secrets or publishing permissions; never change the trigger to `pull_request_target`. Keep default workflow tokens read-only and Actions references pinned to full commit SHAs.

`.github/dependabot.yml` opens weekly version-update pull requests for the package dependencies and GitHub Actions, alongside Dependabot security updates. Review and merge them like any other change; auto-merge is not enabled.

The `Protect main` ruleset accepts changes only through a pull request that is up to date with `main` and has passed Source checks and Contributor CI on all three systems. Neither workflow runs again on `main`. Keep both rules: without them, `main` could hold a combination that was never tested.

## After a release

Verify the registry versions and the exact published artifacts (step 8 above). The release's `CHANGELOG.md` entry was committed with the release in step 1. Then withdraw the versions it supersedes, as described below. A routine release needs no website change; update the guides in `spotultra-website` only when installation steps, requirements or supported platforms change.

## Withdraw a version

During beta only the latest version of each component stays installable by default. After a new release is verified, withdraw every earlier version that is not already withdrawn. Withdraw a version immediately, without waiting for a replacement, when it has a security defect, fails to install or carries incorrect license terms.

Withdraw; never delete. Unpublishing from npm or deleting a release from PyPI permanently retires that version number, breaks installs pinned to it and removes the record of what was distributed. A withdrawn version stays downloadable when requested exactly.

| Registry | How to withdraw | How to check |
| --- | --- | --- |
| npm | `npm deprecate spotultra-mcp@<version> "<reason>"`, signed in to the `spotultra` npm account with two-factor authentication | `npm view spotultra-mcp@<version> deprecated` prints the reason |
| PyPI | On pypi.org, open the `spotultra` project's **Manage** → **Releases**, choose **Options** → **Yank** on the version and enter the reason | `https://pypi.org/pypi/spotultra/json` lists the version's files with `yanked: true` and the reason |

For a superseded version, use the reason `Superseded; install <new version> or later`. For a defect, name the defect briefly and the version that corrects it. Withdrawing a version does not change the registry's `latest` version, which the installation guides read. Note each withdrawal under the withdrawn version in `CHANGELOG.md`, with the date and reason.

To reverse a mistaken withdrawal, run `npm deprecate spotultra-mcp@<version> ""` on npm, or choose **Un-yank** on PyPI.

References: [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), [PyPI trusted publishers](https://docs.pypi.org/trusted-publishers/), [npm deprecate](https://docs.npmjs.com/cli/commands/npm-deprecate), [npm unpublish policy](https://docs.npmjs.com/policies/unpublish), [PyPI yanking](https://docs.pypi.org/project-management/yanking/).

import { link, mkdir, opendir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ArtifactSource, OperationArtifactStore } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { digestHex, randomHex } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { artifactCodes, fail, privatePath, publishBytes, readBytes, removeDirectory, syncDirectory } from "./artifact-io.js";
import { storageConfig } from "./config.js";
import { localRoot, privateDirectory } from "./files.js";

const { artifacts, files } = storageConfig;
const { layout } = artifacts;
const bindingName = pattern(artifacts.patterns.binding_name);
const unsafeFilename = pattern(artifacts.patterns.unsafe_filename);
const mediaTypeName = pattern(artifacts.patterns.media_type);
const sha256Hex = pattern(shared.patterns.sha256_hex);
function filename(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && basename(value) === value && value !== shared.paths.current_segment && value !== shared.paths.parent_segment && !unsafeFilename.test(value);
}

function mediaType(value: unknown): value is string {
  return typeof value === "string" && mediaTypeName.test(value);
}

function owner(context: InvocationContext): string {
  if (!context || typeof context.tenant_id !== "string" || context.tenant_id.length === 0 || typeof context.account_id !== "string" || context.account_id.length === 0) fail(artifactCodes.owner_invalid);
  return digestHex(JSON.stringify([context.tenant_id, context.account_id]));
}

function parse(bytes: Buffer): unknown {
  try { return JSON.parse(new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(bytes)); }
  finally { bytes.fill(0); }
}

export function createLocalOperationArtifactStore(runtimeRoot: string): OperationArtifactStore {
  const root = localRoot(join(runtimeRoot, artifacts.directory));

  async function scope(context: InvocationContext): Promise<string> {
    const directory = join(root, owner(context));
    await privateDirectory(directory, root);
    return directory;
  }

  async function room(directory: string): Promise<void> {
    let count = 0;
    for await (const entry of await opendir(directory)) {
      if (entry.name.startsWith(artifacts.hidden_prefix)) continue;
      count += 1;
      if (count >= artifacts.max_files) fail(artifactCodes.capacity_exceeded);
    }
  }

  async function read(binding: string, context: InvocationContext, signal?: AbortSignal): Promise<ArtifactSource> {
    let bytes: Buffer | undefined;
    try {
      signal?.throwIfAborted();
      if (!bindingName.test(binding)) fail(artifactCodes.source_unavailable);
      const inputs = join(await scope(context), layout.inputs_directory);
      await privatePath(inputs);
      const directory = join(inputs, binding);
      await privatePath(directory);
      const manifest = parse(await readBytes(join(directory, layout.manifest_file), artifacts.manifest_max_bytes, signal));
      if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) fail(artifactCodes.source_unavailable);
      const metadata = manifest as Record<string, unknown>;
      if (!filename(metadata.filename) || !mediaType(metadata.media_type) || typeof metadata.sha256 !== "string" || !sha256Hex.test(metadata.sha256)
        || typeof metadata.bytes !== "number" || !Number.isSafeInteger(metadata.bytes) || metadata.bytes < 0 || metadata.bytes > artifacts.max_bytes) fail(artifactCodes.source_unavailable);
      bytes = await readBytes(join(directory, layout.content_file), metadata.bytes, signal);
      if (bytes.byteLength !== metadata.bytes || digestHex(bytes) !== metadata.sha256) fail(shared.codes.artifact_source_changed);
      await privatePath(directory);
      const current = parse(await readBytes(join(directory, layout.manifest_file), artifacts.manifest_max_bytes, signal));
      if (JSON.stringify(current) !== JSON.stringify(manifest)) fail(shared.codes.artifact_source_changed);
      signal?.throwIfAborted();
      return Object.freeze({ binding, filename: metadata.filename, media_type: metadata.media_type, sha256: metadata.sha256, bytes });
    } catch (error) {
      bytes?.fill(0);
      signal?.throwIfAborted();
      if (error instanceof ApiOperationsError && error.code === shared.codes.artifact_source_changed) throw error;
      fail(artifactCodes.source_unavailable);
    }
  }

  async function write(value: Parameters<OperationArtifactStore["write"]>[0], context: InvocationContext, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
    let directory: string | undefined;
    let snapshot: Buffer | undefined;
    let manifestBytes: Buffer | undefined;
    try {
      signal?.throwIfAborted();
      if (!value || !(value.bytes instanceof Uint8Array) || value.bytes.byteLength > artifacts.max_bytes || !filename(value.filename) || !mediaType(value.media_type)
        || typeof value.operation_id !== "string" || value.operation_id.length === 0 || typeof value.contract_sha256 !== "string" || !sha256Hex.test(value.contract_sha256)) fail(artifactCodes.sink_failed);
      snapshot = Buffer.from(value.bytes);
      const outputs = join(await scope(context), layout.outputs_directory);
      await privateDirectory(outputs, root);
      await room(outputs);
      const id = randomHex(artifacts.id_bytes);
      const candidate = join(outputs, id);
      await mkdir(candidate, { mode: files.private_directory_mode });
      directory = candidate;
      await privatePath(directory);
      const metadata = Object.freeze({ artifact_id: id, filename: value.filename, media_type: value.media_type.toLowerCase(), sha256: digestHex(snapshot), bytes: snapshot.byteLength, operation_id: value.operation_id, contract_sha256: value.contract_sha256 });
      manifestBytes = Buffer.from(JSON.stringify(metadata));
      if (manifestBytes.byteLength > artifacts.manifest_max_bytes) fail(artifactCodes.sink_failed);
      await publishBytes(join(directory, layout.content_file), snapshot, signal);
      await privatePath(directory);
      const pending = join(directory, `${artifacts.pending_prefix}${randomHex(artifacts.id_bytes)}`);
      try {
        await publishBytes(pending, manifestBytes, signal);
        signal?.throwIfAborted();
        await link(pending, join(directory, layout.manifest_file));
      } finally { await unlink(pending).catch(() => undefined); }
      await syncDirectory(directory);
      signal?.throwIfAborted();
      return metadata;
    } catch (error) {
      const absent = directory === undefined || await removeDirectory(directory, [layout.manifest_file, layout.content_file]);
      if (!absent) fail(artifactCodes.cleanup_failed);
      signal?.throwIfAborted();
      if (error instanceof ApiOperationsError && error.code === artifactCodes.capacity_exceeded) throw error;
      return fail(artifactCodes.sink_failed);
    } finally { snapshot?.fill(0); manifestBytes?.fill(0); }
  }

  return Object.freeze({ read, write });
}

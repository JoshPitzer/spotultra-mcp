import { resolve } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { fill } from "../configuration/text.js";
import type { AuthoredCredentialAdapter } from "../credentials/authored.js";
import { availableDataPaths } from "../data/setup.js";
import { corpusAvailable, corpusInstallStep } from "../data/corpus.js";
import { dataConfig } from "../data/config.js";
import type { Spool } from "../data/spool.js";
import { hostPrivateServer, type HostWire, type PrivateServerHandle } from "../hosting/private-http.js";
import { programFor } from "../shared/launcher.js";
import { authoredInput, type AuthoredServerInput, type AuthoredServerPackage, type StartedAuthoredServer } from "./authored.js";
import { compositionConfig } from "./config.js";

const { codes } = compositionConfig.errors;

export interface StartedServer {
  readonly server: StartedAuthoredServer;
  readonly host: PrivateServerHandle;
  readonly credential: string;
}

export interface HostedServer {
  readonly package: AuthoredServerPackage;
  readonly metadata: ApplicationConfiguration["settings"]["authored_servers"][string];
  initializing?: Promise<StartedServer>;
  started?: StartedServer;
}

interface HostedServerStarterInput {
  readonly configuration: ApplicationConfiguration;
  readonly credentials: AuthoredCredentialAdapter;
  readonly stopped: () => boolean;
  readonly dataRequired: () => Promise<GatewayError | undefined>;
  readonly waitLimit: AuthoredServerInput["wait_limit"];
  readonly spool: Spool | undefined;
  readonly hostWire: HostWire;
  readonly credential: () => string;
}

export function createHostedServerStarter({ configuration, credentials: { invocationFor, credentialsFor }, stopped, dataRequired, waitLimit, spool, hostWire, credential }: HostedServerStarterInput): (entry: HostedServer) => Promise<StartedServer> {
  const failures = configuration.settings.authored_composition.errors;
  const hostSettings = configuration.settings.authored_host;
  const refusal = (error: { readonly code: string; readonly message: string }): GatewayError => new GatewayError(error.code, error.message);
  const unknownCall = (): never => { throw refusal(dataConfig.spool.unknown_call); };

  return async function start(entry: HostedServer): Promise<StartedServer> {
    if (stopped()) throw refusal(failures.closing);
    const corpusRoot = configuration.corpus_root;
    const corpusMessages = configuration.settings.corpus.messages;
    if (corpusRoot === undefined || configuration.corpus_source === "installed" && !await corpusAvailable(configuration)) {
      throw new GatewayError(codes.corpus_root_unconfigured, corpusInstallStep(configuration, programFor(configuration)));
    }
    if (!await corpusAvailable(configuration)) {
      throw new GatewayError(codes.corpus_root_missing, fill(corpusMessages.root_missing, { path: corpusRoot, source: configuration.settings.corpus.sources[configuration.corpus_source ?? "option"] }));
    }
    const selected = entry.package;
    entry.initializing ??= (async () => {
      let server: StartedAuthoredServer | undefined;
      let host: PrivateServerHandle | undefined;
      try {
        const paths = await availableDataPaths(configuration.data_home, selected.key, configuration.settings.data);
        if (paths === undefined) throw await dataRequired() ?? new GatewayError(codes.data_folder_required, fill(configuration.settings.data_messages.home_required, { program: programFor(configuration) }));
        server = await selected.start(authoredInput(selected, paths, corpusRoot, invocationFor(selected), credentialsFor(selected), failures.takes_invalid, waitLimit, spool === undefined ? undefined : { sha256: (value) => spool.facts(value)?.sha256, owns: spool.owns, claim: spool.claim, release: spool.release, check_max_bytes: configuration.settings.stdio.spool.check_max_bytes }, "instructions" in entry.metadata && entry.metadata.instructions !== undefined ? resolve(configuration.package_root, entry.metadata.instructions) : undefined));
        if (stopped()) throw refusal(failures.closing);
        const key = credential();
        const activeServer = server;
        host = await hostPrivateServer({ createServer: () => activeServer.createServer(), credential: key, settings: hostSettings, wire: hostWire, ...(spool === undefined ? {} : { call: (id, run) => spool.within(id === undefined ? undefined : spool.find(id) ?? unknownCall(), run) }) });
        if (stopped()) throw refusal(failures.closing);
        entry.started = { server, host, credential: key };
        return entry.started;
      } catch (error) {
        await Promise.allSettled([...(host ? [host.close()] : []), ...(server ? [server.close()] : [])]);
        if (error instanceof GatewayError) throw error;
        const reason = selected.reason(error);
        if (reason !== undefined) {
          throw new GatewayError(failures.start_failed.code, fill(failures.start_failed.message, { message: reason.message }), { cause: reason.code, corpus_root: corpusRoot });
        }
        throw new GatewayError(failures.start_failed_host.code, failures.start_failed_host.message, { cause: failures.start_failed_host.cause });
      }
    })().catch((error: unknown) => {
      delete entry.initializing;
      throw error;
    });
    return entry.initializing;
  };
}

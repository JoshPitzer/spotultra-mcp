export { createUpstreamProvider } from "./clients/provider.js";
import { lifecycleConfig as lifecycle } from "./lifecycle/config.js";
import { streamableHttpConfig } from "./transports/streamable-http/config.js";

export { streamableHttpConfig };
export const lifecycleConfig = { ...lifecycle, pool: streamableHttpConfig.session };
export type { UpstreamProviderInput } from "./clients/provider.js";
export type { PrivateRequestAuthorizer } from "./transports/streamable-http/fetch.js";

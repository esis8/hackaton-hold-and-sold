import { BlockfrostProvider, type IFetcher } from "@meshsdk/core";

/** The application relays this path to the configured Preprod provider from its server process. */
export const preprodProxyPath = "/api/cardano/preprod";

export function createPreprodProxyProvider(): IFetcher {
  return new BlockfrostProvider(preprodProxyPath);
}

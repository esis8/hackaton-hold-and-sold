import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReservationSettingsRef } from "hold-and-sold-off-chain";

export function marketplaceRelay(
  root: string, settings: ReservationSettingsRef, apiKey: string, mode: string,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => Promise<void>;

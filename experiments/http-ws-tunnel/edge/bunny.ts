import { createProbeGateway, readConfig } from "./gateway.ts";
import { SUBPROTOCOL } from "../protocol/mod.ts";

interface BunnyRequest extends Request {
  upgradeWebSocket(
    options: { protocol: string },
  ): { socket: WebSocket; response: Response };
}

export function bunnyProbeHandler(waitUntil: (work: Promise<unknown>) => void) {
  return createProbeGateway(readConfig((name) => Deno.env.get(name)), {
    upgrade: (request) =>
      (request as BunnyRequest).upgradeWebSocket({ protocol: SUBPROTOCOL }),
    waitUntil,
  }).handle;
}

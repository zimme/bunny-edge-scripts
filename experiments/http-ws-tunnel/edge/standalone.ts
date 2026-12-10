import * as BunnySDK from "@bunny.net/edgescript-sdk";
import { bunnyProbeHandler } from "./bunny.ts";

// Bunny provides this runtime global on the hosted platform.
declare const Bunny: { v1: { waitUntil(work: Promise<unknown>): void } };

BunnySDK.net.http.serve(bunnyProbeHandler((work) => Bunny.v1.waitUntil(work)));

/// <reference path="./bunny-sdk.d.ts" />

import * as BunnySDK from "@bunny.net/edgescript-sdk";
import {
  createEdgeScriptsGitOpsHandler,
  readGitOpsConfigFromEnv,
} from "./reconciler.ts";

const config = readGitOpsConfigFromEnv({
  get(name: string) {
    return Deno.env.get(name);
  },
});

BunnySDK.net.http.serve(createEdgeScriptsGitOpsHandler({ config }));

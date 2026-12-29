import {
  BunnyApiClient,
  createGitOpsHandler,
  type EnvReader,
  type Fetcher,
  fetchOciArtifact,
  type GitOpsCoreConfig,
  isValidRepo,
  type SeenDeliveries,
  type SubrequestBudget,
  SubrequestBudgetExhaustedError,
} from "./core.ts";
import {
  type IacManifest,
  type ManagedScriptSpec,
  validateIacManifest,
} from "./manifest.ts";

/** Bunny Edge Script variable used to track the deployed OCI manifest digest. */
export const MANAGED_DIGEST_VAR = "GITOPS_ARTIFACT_DIGEST";

/** Runtime configuration for the Bunny Edge Scripts GitOps reconciler. */
export interface EdgeScriptsGitOpsConfig extends GitOpsCoreConfig {
  /** Bunny API key with permission to manage only the allow-listed scripts. */
  bunnyApiKey: string;
  /** Explicit allow-list of Bunny Edge Script IDs that may be modified. */
  allowedScriptIds: number[];
  /** Script ID of the GitOps deployer itself (never allowed to self-modify). */
  selfScriptId: number;
}

/** Edge Script variable representation returned by the Bunny API. */
export interface BunnyScriptVariable {
  /** Numeric Bunny variable ID when already persisted on the script. */
  Id?: number;
  /** Environment variable name. */
  Name: string;
  /** Stored variable value. */
  DefaultValue?: string | null;
  /** Whether Bunny marks the variable as required. */
  Required?: boolean;
}

/** Edge Script metadata and variables returned by `GET /compute/script/{id}`. */
export interface BunnyScriptDetails {
  /** Numeric Bunny Edge Script ID. */
  Id: number;
  /** Script display name in Bunny. */
  Name?: string;
  /** Edge Script variables returned on newer Bunny API payloads. */
  EdgeScriptVariables?: BunnyScriptVariable[] | null;
  /** Edge Script variables returned on legacy Bunny API payloads. */
  ScriptVariables?: BunnyScriptVariable[] | null;
}

interface ScriptReconcilePlan {
  script: ManagedScriptSpec;
  scriptId: number;
  needsCodeUpdate: boolean;
  varsToUpsert: Array<[string, string]>;
  varsToDelete: Array<{ name: string; id: number }>;
  needsPublish: boolean;
  plannedSubrequests: number;
}

function parsePositiveInt(value: string | undefined, name: string): number {
  const trimmed = value?.trim() ?? "";
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a safe positive integer.`);
  }
  return parsed;
}

function parseScriptIdList(value: string | undefined): number[] {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    throw new Error("GITOPS_ALLOWED_SCRIPT_IDS is required.");
  }
  const ids = trimmed.split(",").map((part) =>
    parsePositiveInt(part, "GITOPS_ALLOWED_SCRIPT_IDS")
  );
  return [...new Set(ids)];
}

/** Reads and validates GitOps deployer configuration from environment variables. */
export function readGitOpsConfigFromEnv(
  env: EnvReader,
): EdgeScriptsGitOpsConfig {
  const bunnyApiKey = env.get("BUNNY_API_KEY")?.trim() ?? "";
  if (!bunnyApiKey) {
    throw new Error("Missing required BUNNY_API_KEY secret.");
  }
  const webhookSecret = env.get("GITHUB_WEBHOOK_SECRET")?.trim() ?? "";
  if (webhookSecret.length < 16) {
    throw new Error("GITHUB_WEBHOOK_SECRET must be at least 16 characters.");
  }
  const repo = env.get("GITOPS_REPO")?.trim() ?? "";
  if (!isValidRepo(repo)) {
    throw new Error("GITOPS_REPO must be a valid owner/repo value.");
  }
  const selfScriptId = parsePositiveInt(
    env.get("GITOPS_SELF_SCRIPT_ID"),
    "GITOPS_SELF_SCRIPT_ID",
  );
  const allowedScriptIds = parseScriptIdList(
    env.get("GITOPS_ALLOWED_SCRIPT_IDS"),
  );
  if (allowedScriptIds.includes(selfScriptId)) {
    throw new Error(
      "GITOPS_ALLOWED_SCRIPT_IDS must never include GITOPS_SELF_SCRIPT_ID.",
    );
  }
  const allowInsecureHttp =
    (env.get("GITOPS_ALLOW_INSECURE_HTTP")?.trim().toLowerCase() ?? "false") ===
      "true";
  const githubReadToken = env.get("GITHUB_READ_TOKEN")?.trim() || undefined;
  const manifestPath = env.get("GITOPS_MANIFEST_PATH")?.trim() || undefined;
  const tagPrefix = env.get("GITOPS_TAG_PREFIX")?.trim() || undefined;
  const apiBaseUrl = env.get("GITOPS_API_BASE_URL")?.trim() || undefined;

  return {
    bunnyApiKey,
    webhookSecret,
    repo,
    selfScriptId,
    allowedScriptIds,
    allowInsecureHttp,
    githubReadToken,
    manifestPath,
    tagPrefix,
    apiBaseUrl,
  };
}

/** Reconciles all scripts declared in an IaC manifest against Bunny Edge Scripting. */
export async function reconcileEdgeScripts(options: {
  manifest: IacManifest;
  config: EdgeScriptsGitOpsConfig;
  bunnyClient: BunnyApiClient;
  fetcher: Fetcher;
  budget: SubrequestBudget;
  tag: string;
}): Promise<string[]> {
  const { manifest, config, bunnyClient, fetcher, budget, tag } = options;
  const allowedSet = new Set(config.allowedScriptIds);

  // Enforce self-modification and allow-list guards before any API request.
  if (allowedSet.has(config.selfScriptId)) {
    throw new Error("Deployer script cannot include its own ID in allow-list.");
  }
  for (const script of manifest.scripts) {
    if (script.script_id === null) {
      throw new Error(
        `Script "${script.name}" has script_id: null; run --initial-setup first.`,
      );
    }
    if (script.script_id === config.selfScriptId) {
      throw new Error(
        `Refusing to self-modify deployer script ID ${config.selfScriptId}.`,
      );
    }
    if (!allowedSet.has(script.script_id)) {
      throw new Error(
        `Script "${script.name}" (ID ${script.script_id}) is not in GITOPS_ALLOWED_SCRIPT_IDS.`,
      );
    }
  }

  // Read-phase preflight: one GET /compute/script/{id} per script.
  if (manifest.scripts.length > budget.remaining) {
    throw new SubrequestBudgetExhaustedError(
      `Insufficient subrequest budget to inspect ${manifest.scripts.length} scripts.`,
    );
  }

  const plans: ScriptReconcilePlan[] = [];
  for (const script of manifest.scripts) {
    const scriptId = script.script_id!;
    const details = await bunnyClient.request<BunnyScriptDetails>(
      "GET",
      `/compute/script/${scriptId}`,
      budget,
    );
    const existingVars = new Map<string, BunnyScriptVariable>();
    for (
      const variable of details?.EdgeScriptVariables ??
        details?.ScriptVariables ?? []
    ) {
      existingVars.set(variable.Name, variable);
    }

    const desiredVars: Record<string, string> = {
      ...script.variables,
      [MANAGED_DIGEST_VAR]: script.digest,
    };
    const needsCodeUpdate =
      existingVars.get(MANAGED_DIGEST_VAR)?.DefaultValue !== script.digest;

    const varsToUpsert: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(desiredVars)) {
      const current = existingVars.get(name);
      if (current?.DefaultValue !== value) {
        varsToUpsert.push([name, value]);
      }
    }

    const varsToDelete: Array<{ name: string; id: number }> = [];
    for (const [name, current] of existingVars) {
      if (Object.hasOwn(desiredVars, name)) {
        continue;
      }
      if (current.Id !== undefined) {
        varsToDelete.push({ name, id: current.Id });
      }
    }

    const needsPublish = needsCodeUpdate || varsToUpsert.length > 0 ||
      varsToDelete.length > 0;
    // Worst-case GHCR pull (token + manifest + blob + cross-origin redirect) + /code = 5.
    const plannedSubrequests = (needsCodeUpdate ? 5 : 0) +
      varsToUpsert.length +
      varsToDelete.length +
      (needsPublish ? 1 : 0);

    plans.push({
      script,
      scriptId,
      needsCodeUpdate,
      varsToUpsert,
      varsToDelete,
      needsPublish,
      plannedSubrequests,
    });
  }

  // Write-phase preflight before any OCI fetch or Bunny mutation.
  const totalPlannedSubrequests = plans.reduce(
    (sum, plan) => sum + plan.plannedSubrequests,
    0,
  );
  if (totalPlannedSubrequests > budget.remaining) {
    throw new SubrequestBudgetExhaustedError(
      `Insufficient subrequest budget to reconcile ${plans.length} scripts (need ${totalPlannedSubrequests}, remaining ${budget.remaining}).`,
    );
  }

  const actions: string[] = [];

  for (const plan of plans) {
    const { script, scriptId } = plan;
    if (!plan.needsPublish) {
      actions.push(`unchanged ${script.name} (${scriptId})`);
      continue;
    }

    let manifestDigest = script.digest;
    if (plan.needsCodeUpdate) {
      const ociArtifact = await fetchOciArtifact(
        {
          artifact: script.artifact,
          digest: script.digest,
          token: config.githubReadToken,
        },
        fetcher,
        budget,
      );
      manifestDigest = ociArtifact.manifestDigest;

      await bunnyClient.request(
        "POST",
        `/compute/script/${scriptId}/code`,
        budget,
        { Code: ociArtifact.content },
      );
      actions.push(`uploaded ${script.name} (${scriptId}) ${script.version}`);
    }

    for (const [name, value] of plan.varsToUpsert) {
      await bunnyClient.request(
        "PUT",
        `/compute/script/${scriptId}/variables`,
        budget,
        {
          Name: name,
          Required: false,
          DefaultValue: value,
        },
      );
      actions.push(`set variable ${name} on ${script.name}`);
    }

    for (const variable of plan.varsToDelete) {
      await bunnyClient.request(
        "DELETE",
        `/compute/script/${scriptId}/variables/${variable.id}`,
        budget,
      );
      actions.push(`deleted variable ${variable.name} on ${script.name}`);
    }

    await bunnyClient.request(
      "POST",
      `/compute/script/${scriptId}/publish`,
      budget,
      {
        Note: `GitOps ${tag}: ${script.version} (${manifestDigest})`,
      },
    );
    actions.push(`published ${script.name} (${scriptId}) for ${tag}`);
  }

  return actions;
}

/** Creates a Bunny Edge Script HTTP handler wired to {@link reconcileEdgeScripts}. */
export function createEdgeScriptsGitOpsHandler(options: {
  config: EdgeScriptsGitOpsConfig;
  fetcher?: Fetcher;
  seenDeliveries?: SeenDeliveries;
}): (request: Request) => Promise<Response> {
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const bunnyClient = new BunnyApiClient({
    apiKey: options.config.bunnyApiKey,
    apiBaseUrl: options.config.apiBaseUrl,
    allowInsecureHttp: options.config.allowInsecureHttp,
    fetcher,
  });

  return createGitOpsHandler<IacManifest>({
    config: options.config,
    validateManifest: validateIacManifest,
    fetcher,
    seenDeliveries: options.seenDeliveries,
    reconcile: ({ manifest, tag, fetcher: activeFetcher, budget }) =>
      reconcileEdgeScripts({
        manifest,
        config: options.config,
        bunnyClient,
        fetcher: activeFetcher,
        budget,
        tag,
      }),
  });
}

/**
 * Pull-based GitHub webhook and GHCR OCI v1.1 GitOps core and Bunny Edge Script reconciler.
 *
 * @module
 */
export {
  BunnyApiClient,
  BunnyApiError,
  constantTimeEqual,
  createGitOpsHandler,
  extractDeployTag,
  fetchGitHubFile,
  fetchOciArtifact,
  isValidCommitSha,
  isValidGhcrArtifact,
  isValidRepo,
  isValidSha256Digest,
  isVersionTag,
  PayloadTooLargeError,
  redactSecrets,
  resolveCommitSha,
  SeenDeliveries,
  sha256Hex,
  SubrequestBudget,
  SubrequestBudgetExhaustedError,
  verifyGitHubSignature,
} from "./core.ts";

export type {
  BunnyApiRequestOptions,
  EnvReader,
  Fetcher,
  FetchOciArtifactOptions,
  GitOpsCoreConfig,
  GitOpsHandlerOptions,
  OciArtifactResult,
  ReconcileResult,
  SeenDeliveriesOptions,
} from "./core.ts";

export {
  isForbiddenSecretVariableName,
  validateIacManifest,
} from "./manifest.ts";
export type { IacManifest, ManagedScriptSpec } from "./manifest.ts";

export {
  createEdgeScriptsGitOpsHandler,
  MANAGED_DIGEST_VAR,
  readGitOpsConfigFromEnv,
  reconcileEdgeScripts,
} from "./reconciler.ts";
export type {
  BunnyScriptDetails,
  BunnyScriptVariable,
  EdgeScriptsGitOpsConfig,
} from "./reconciler.ts";

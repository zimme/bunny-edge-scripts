export const DNS_RECORD_TYPE_A: 0;
export const DNS_RECORD_TYPE_AAAA: 1;

export type DdnsRecordType =
  | typeof DNS_RECORD_TYPE_A
  | typeof DNS_RECORD_TYPE_AAAA;

/** Fetch-compatible function used for Bunny DNS API requests. */
export type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type BunnyDnsRecord = {
  Id: number;
  Type: number;
  Ttl?: number | null | undefined;
  Value?: string | null | undefined;
  Name?: string | null | undefined;
  Weight?: number | null | undefined;
  Priority?: number | null | undefined;
  Port?: number | null | undefined;
  Flags?: number | null | undefined;
  Tag?: string | null | undefined;
  PullZoneId?: number | null | undefined;
  ScriptId?: number | null | undefined;
  Accelerated?: boolean | null | undefined;
  AcceleratedPullZoneId?: number | null | undefined;
  MonitorType?: number | null | undefined;
  GeolocationLatitude?: number | null | undefined;
  GeolocationLongitude?: number | null | undefined;
  EnviromentalVariables?:
    | {
      Name: string;
      Value: string;
    }[]
    | null
    | undefined;
  LatencyZone?: string | null | undefined;
  SmartRoutingType?: number | null | undefined;
  Disabled?: boolean | null | undefined;
  Comment?: string | null | undefined;
  AutoSslIssuance?: boolean | null | undefined;
};

export type BunnyDnsZone = {
  Id: number;
  Domain: string;
  Records?: BunnyDnsRecord[] | null | undefined;
};

/** Policy for hostnames with multiple existing records of one address family. */
export type MultiRecordMode = "reject" | "update-all";

/** Hostname and zone rules, evaluated as intersecting allow lists with deny precedence. */
export type HostnamePolicy = {
  allowAllHosts?: boolean | undefined;
  allowedHosts: string[];
  deniedHosts: string[];
  allowedZones: string[];
  deniedZones: string[];
};

/** Basic Auth identity and additional scope for one DDNS client. */
export type DdnsClientConfig = {
  username: string;
  sharedSecrets: string[];
  allowAllHosts?: boolean | undefined;
  allowedHosts: string[];
  deniedHosts: string[];
  allowedZones: string[];
  deniedZones: string[];
};

/** Validated runtime configuration for the DDNS handler. */
export type RuntimeConfig = {
  apiBaseUrl: string;
  bunnyApiKey: string;
  /** Bunny DNS zone IDs; omit to discover zones account-wide. */
  zoneIds?: number[] | undefined;
  clients: DdnsClientConfig[];
  allowedHosts: string[];
  deniedHosts: string[];
  allowedZones: string[];
  deniedZones: string[];
  allowAllHosts: boolean;
  autoCreate: boolean;
  defaultTtl: number;
  allowInsecureHttp: boolean;
  multiRecordMode: MultiRecordMode;
  maxHostnames: number;
  maxMutations: number;
  managedComment: string;
};

/** Minimal environment-variable reader supported by Bunny Edge Scripting. */
export type EnvReader = {
  get: (name: string) => string | undefined;
};

/** Dependencies and configuration accepted by the DDNS handler factory. */
export type HandlerOptions = {
  config: RuntimeConfig;
  fetcher?: Fetcher | undefined;
};

export type BasicCredentials = {
  username: string;
  password: string;
};

export type RequestedAddress = {
  ip: string;
  type: DdnsRecordType;
};

export type DdnsCode =
  | "good"
  | "nochg"
  | "nohost"
  | "notfqdn"
  | "badip"
  | "badauth"
  | "badagent"
  | "numhost"
  | "!yours"
  | "dnserr"
  | "911";

export type DdnsLine = {
  code: DdnsCode;
  detail?: string | undefined;
};

export type PlannedAction =
  | {
    kind: "none";
    address: RequestedAddress;
  }
  | {
    kind: "create";
    address: RequestedAddress;
    name: string;
  }
  | {
    kind: "update";
    address: RequestedAddress;
    records: BunnyDnsRecord[];
  };

export type HostPlan = {
  hostname: string;
  zone: BunnyDnsZone;
  actions: PlannedAction[];
};

export type BunnyListResponse = {
  Items?: BunnyDnsZone[] | null | undefined;
  CurrentPage?: number | undefined;
  TotalItems?: number | undefined;
  HasMoreItems?: boolean | undefined;
};

export type ParsedHostnames =
  | {
    kind: "ok";
    values: string[];
  }
  | {
    kind: "error";
    code: DdnsCode;
  };

export type ParsedRequestedAddresses =
  | {
    kind: "ok";
    values: RequestedAddress[];
  }
  | {
    kind: "error";
    code: DdnsCode;
  };

export type PlannedHostnameUpdate =
  | {
    kind: "ok";
    value: HostPlan;
  }
  | {
    kind: "error";
    line: DdnsLine;
  };

export type ZoneCandidate = {
  zone: BunnyDnsZone;
  domain: string;
};

export function createHandler(
  options: HandlerOptions,
): (request: Request) => Promise<Response>;

/** Creates a secure DynDNS-compatible Bunny Edge Script request handler. */
export function createBunnyDdnsHandler(
  options: HandlerOptions,
): (request: Request) => Promise<Response>;

export function readConfigFromEnv(env: EnvReader): RuntimeConfig;

/** Reads and validates DDNS configuration from Bunny environment values. */
export function readBunnyDdnsConfigFromEnv(env: EnvReader): RuntimeConfig;

export function normalizeHostname(hostname: string): string | undefined;

export function classifyIpAddress(ip: string): RequestedAddress | undefined;

export function isHostnameAllowed(
  hostname: string,
  zone: BunnyDnsZone,
  config: HostnamePolicy,
): boolean;

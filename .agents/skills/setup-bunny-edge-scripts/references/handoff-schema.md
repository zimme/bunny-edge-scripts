# Sanitized Handoff Schema

Always omit API keys, `DDNS_CLIENTS` secrets, webhook secrets, GitHub PATs, and
raw command output. Include only:

- `repo`: GitHub `owner/repo` and visibility.
- `deployer_script_id` and `deployer_hostname`.
- `managed_scripts`: array of `{ name, script_id, version, digest }`.
- `scoped_key_id`: numeric or string ID (never the key value).
- `webhook_registered`: boolean.
- `client_deliveries`: array of
  `{ client, sink, destination, secretShown: false }`.
- `pending_manual_items`: any remaining DNS, TLS, router, or dashboard steps.

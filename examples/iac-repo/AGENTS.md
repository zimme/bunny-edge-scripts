# AGENTS.md

Declarative Bunny Edge Scripts IaC repository managed via pull-based GitOps.

## Allowed Commands

- Offline validation:
  `bunny-edge-scripts --validate bunny-edge-scripts.json --json`
- Non-secret variable diff/apply (requires approval):
  `bunny-edge-scripts --deploy bunny-edge-scripts.json --plan --bunny-profile <profile> --json`
- Upgrade deployer script only (requires approval):
  `bunny-edge-scripts --update-gitops --deployer-script-id <id> --bunny-profile <profile> --json`
- Provision or rotate a DDNS client secret via a fixed sink:
  `bunny-edge-scripts --provision-ddns-client --script-id <id> --username <name> --bunny-profile <profile> --sink <file|ssh|pass|op|keychain|terminal>`

## Boundaries

- Never commit Bunny API keys, `DDNS_CLIENTS` secrets, webhook secrets, or
  tokens to Git or GitHub Actions secrets.
- Never use Terraform, OpenTofu, remote state buckets, or secret-echoing shell
  commands.
- Day-1+ code and digest updates deploy on pushed CalVer (`YYYY.MM.DD`) or
  SemVer tags.
- Load `.agents/skills/setup-bunny-edge-scripts/SKILL.md` for the full setup and
  operations workflow.

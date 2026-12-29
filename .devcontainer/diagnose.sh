#!/usr/bin/env bash
set -u

printf '%s\n' '--- host resources ---'
df -h . || true
if command -v free >/dev/null 2>&1; then
  free -m || true
elif command -v vm_stat >/dev/null 2>&1; then
  vm_stat || true
fi

printf '%s\n' '--- Compose state ---'
docker compose -f .devcontainer/compose.yaml ps --all || true
docker compose -f .devcontainer/compose.yaml logs --no-color --tail=100 development || true

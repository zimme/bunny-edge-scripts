#!/bin/sh
set -eu

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
repo_dir=$(CDPATH='' cd -- "$script_dir/.." && pwd -P)
env_file="$script_dir/.env"

# Keep same-named worktrees isolated while letting Compose and the Dev Container
# adapter share this single development service.
if [ -z "${COMPOSE_PROJECT_NAME:-}" ] &&
  ! grep -Eq '^[[:space:]]*COMPOSE_PROJECT_NAME=' "$env_file" 2>/dev/null; then
  if command -v sha256sum >/dev/null 2>&1; then
    path_hash=$(printf '%s' "$repo_dir" | sha256sum | cut -c 1-12)
  elif command -v shasum >/dev/null 2>&1; then
    path_hash=$(printf '%s' "$repo_dir" | shasum -a 256 | cut -c 1-12)
  else
    path_hash=$(printf '%s' "$repo_dir" | git hash-object --stdin | cut -c 1-12)
  fi

  if [ -s "$env_file" ] && [ -n "$(tail -c 1 "$env_file")" ]; then
    printf '\n' >> "$env_file"
  fi
  printf 'COMPOSE_PROJECT_NAME=bunny-edge-scripts-%s\n' "$path_hash" >> "$env_file"
fi

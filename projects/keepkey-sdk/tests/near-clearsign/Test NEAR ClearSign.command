#!/bin/zsh
set -eu
cd "$(dirname "$0")/../.."
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v bun >/dev/null; then
  echo 'Bun is required for this test.'
  exit 1
fi
exec bun --no-env-file --install=disable tests/near-clearsign/hardware.ts --hardware

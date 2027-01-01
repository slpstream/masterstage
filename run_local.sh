#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8085}"

if ! command -v php >/dev/null 2>&1; then
  echo "Error: PHP (>= 8.1) is required to run the local MasterStage UI. See INSTALL.md." >&2
  exit 1
fi

if [[ -z "${MASTERSTAGE_NODE_BIN:-}" ]]; then
  if command -v node >/dev/null 2>&1; then
    MASTERSTAGE_NODE_BIN="$(command -v node)"
  else
    NVM_NODE="$(ls -1d "${HOME}/.nvm/versions/node/"v2[2-9]*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
    if [[ -n "${NVM_NODE}" && -x "${NVM_NODE}" ]]; then
      MASTERSTAGE_NODE_BIN="${NVM_NODE}"
    else
      echo "Error: Node.js (>= 22.19.0) not found. Install Node 22+ or set MASTERSTAGE_NODE_BIN. See INSTALL.md." >&2
      exit 1
    fi
  fi
  export MASTERSTAGE_NODE_BIN
fi

echo "MasterStage Local UI -> http://127.0.0.1:${PORT}/ (localhost-only)"
cd "${ROOT_DIR}"
PHP_CLI_SERVER_WORKERS=4 exec php -S "127.0.0.1:${PORT}" -t web web/router.php

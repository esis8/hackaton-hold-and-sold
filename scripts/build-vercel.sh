#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Credentials belong to server functions at runtime only.
unset DEMETER_API_KEY MARKETPLACE_REDIS_REST_URL MARKETPLACE_REDIS_REST_TOKEN KV_REST_API_URL KV_REST_API_TOKEN
unset BLOB_READ_WRITE_TOKEN BLOB_STORE_ID VERCEL_OIDC_TOKEN
tools="$(mktemp -d)"
archive="aiken-x86_64-unknown-linux-musl"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 2 --max-time 90 "https://github.com/aiken-lang/aiken/releases/download/v1.1.24/$archive.tar.gz" \
  -o "$tools/aiken.tar.gz"
echo "c378acccdaf9533f3375ea623c948d3dcb21f7e8c5ecbb741162c53653470b13  $tools/aiken.tar.gz" | sha256sum --check -
tar -xzf "$tools/aiken.tar.gz" -C "$tools" --no-same-owner --strip-components=1 "$archive/aiken"
"$tools/aiken" --version
(cd on-chain && "$tools/aiken" build)
cp on-chain/plutus.json blueprint/plutus.json

npm --prefix scripts ci --include=optional --no-audit --no-fund
npm --prefix off-chain ci --include=dev --no-audit --no-fund
npm --prefix off-chain run build
node --env-file=.env.example --experimental-strip-types scripts/build-marketplace.mjs
npm --prefix frontend ci --include=dev --no-audit --no-fund
npm --prefix frontend run typecheck

# The public deployment defaults are overridden by explicitly set environment variables.
cd frontend
node --env-file=../.env.example --experimental-strip-types scripts/build.ts


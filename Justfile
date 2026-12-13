default:
    @just --list

# --- On-chain (Aiken) ---
build-on-chain:
    @echo '{{BOLD + CYAN}}▶ on-chain · building · Aiken{{NORMAL}}'
    @just -f on-chain/Justfile build

test-on-chain:
    @echo '{{BOLD + CYAN}}▶ on-chain · testing · Aiken{{NORMAL}}'
    @just -f on-chain/Justfile test

# --- Off-chain (MeshJS) ---
build-off-chain:
    @echo '{{BOLD + CYAN}}▶ off-chain · building · MeshJS{{NORMAL}}'
    @just -f off-chain/Justfile build

test-off-chain:
    @echo '{{BOLD + CYAN}}▶ off-chain · testing · MeshJS{{NORMAL}}'
    @just -f off-chain/Justfile test

# --- Devnet (Yaci DevKit) ---
test-integration:
    @echo '{{BOLD + CYAN}}▶ devnet · integration test · Yaci DevKit{{NORMAL}}'
    @just -f devnet/Justfile test

# --- Frontend ---
build-frontend:
    @just -f frontend/Justfile build

test-frontend: build-on-chain build-off-chain
    @just -f frontend/Justfile test

frontend:
    @npm --prefix scripts ci --include=optional --no-fund --no-audit
    @just -f frontend/Justfile preprod

# --- Aggregate tasks ---
build: build-on-chain build-off-chain build-frontend
    @echo '{{BOLD + GREEN}}✓ Build complete{{NORMAL}}'

# Build the blueprint first (consumers read ../blueprint/plutus.json), then run
# each component's tests in role order. A fullstack `protocol` component is the
# blueprint producer, so it builds and tests first.
test: build-on-chain test-on-chain test-off-chain test-integration
    @echo '{{BOLD + BLACK + BG_GREEN}}  ✓  All tests passed  {{NORMAL}}'

clean:
    just -f on-chain/Justfile clean
    just -f off-chain/Justfile clean
    just -f devnet/Justfile clean
    just -f frontend/Justfile clean
    rm -f blueprint/plutus.json
    @echo '{{BOLD + GREEN}}✓ Clean complete{{NORMAL}}'

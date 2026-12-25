PROJECT_DIR := projects/keepkey-vault
override NPM_AUDIT := python3 -I -S scripts/audit_npm.py
export SCARF_ANALYTICS := false
# Keep release-only tooling selectable from an isolated Makefile while build
# inputs, .env and artifacts still resolve against the caller's working tree.
RELEASE_TOOLING_MAKEFILE ?= $(abspath $(firstword $(MAKEFILE_LIST)))
MACOS_UPDATE_MANIFEST_SCRIPT ?= $(dir $(RELEASE_TOOLING_MAKEFILE))scripts/regenerate-macos-update-manifests.py
VERSION := $(shell grep '"version"' $(PROJECT_DIR)/package.json | head -1 | sed 's/.*"version": "\(.*\)".*/\1/')
ARCH := $(shell uname -m)
DMG_NAME := KeepKey-Vault-$(VERSION)-$(ARCH).dmg
MACOS_DEPLOYMENT_TARGET ?= 13.0
STAMP_DIR := .make
SUBMODULES_STAMP := $(STAMP_DIR)/submodules.stamp
PROTO_INSTALL_STAMP := $(STAMP_DIR)/proto-install.stamp
HDWALLET_INSTALL_STAMP := $(STAMP_DIR)/hdwallet-install.stamp
HDWALLET_BUILD_STAMP := $(STAMP_DIR)/hdwallet-build.stamp
VAULT_INSTALL_STAMP := $(STAMP_DIR)/vault-install.stamp
HDWALLET_BUILD_INPUTS := $(shell find modules/hdwallet/packages -type f \( -name '*.ts' -o -name '*.tsx' -o -name 'package.json' -o -name 'tsconfig.json' \))
PROTO_BUILD_STAMP := $(STAMP_DIR)/proto-build.stamp
PROTO_BUILD_INPUTS := $(shell find modules/proto-tx-builder/src -type f \( -name '*.ts' -o -name '*.js' \) 2>/dev/null) modules/proto-tx-builder/tsconfig.json
DEVICE_PROTOCOL_BUILD_STAMP := $(STAMP_DIR)/device-protocol-build.stamp
DEVICE_PROTOCOL_INPUTS := $(shell find modules/device-protocol -maxdepth 1 -name '*.proto' -o -name 'package.json' -o -name 'package-lock.json' 2>/dev/null) scripts/protobufjs-cli/package.json scripts/protobufjs-cli/package-lock.json
ZCASH_CLI_STAMP := $(STAMP_DIR)/zcash-cli.stamp
# Electrobun 2.x: our fork (modules/electrobun, keepkey/2.x) built as a Hutch devkit.
# HUTCH_ELECTROBUN_DEVKIT_ROOT makes Hutch use it instead of downloading upstream's.
# CI builds the devkit in its own job (Linux on ubuntu-22.04) and passes it in:
#   make install ELECTROBUN_DEVKIT_PREBUILT=1 HUTCH_ELECTROBUN_DEVKIT_ROOT=/abs/devkit
# Without PREBUILT the root must be the devkit built here; release builds refuse PREBUILT.
# The devkit is rebuilt whenever the fork commit, the macOS floor, that mode or the root changes.
ELECTROBUN_DEVKIT_BUILT := $(abspath modules/electrobun/package/dist)
ELECTROBUN_DEVKIT_STAMP := $(STAMP_DIR)/electrobun-devkit.stamp
ELECTROBUN_DEVKIT_KEYFILE := $(STAMP_DIR)/electrobun-devkit.key
ELECTROBUN_DEVKIT_KEY = release macos=$(MACOS_DEPLOYMENT_TARGET) fork=$(shell git -C modules/electrobun rev-parse HEAD 2>/dev/null) prebuilt=$(ELECTROBUN_DEVKIT_PREBUILT) root=$(HUTCH_ELECTROBUN_DEVKIT_ROOT)
HUTCH_ELECTROBUN_DEVKIT_ROOT ?= $(ELECTROBUN_DEVKIT_BUILT)
export HUTCH_ELECTROBUN_DEVKIT_ROOT
export PATH := $(HOME)/.hutch/bin:$(PATH)
# Hutch's per-platform names: artifacts/stable-<os>-<arch>-keepkey-vault.app.tar.zst
ELECTROBUN_ARCH := $(if $(filter x86_64,$(ARCH)),x64,$(ARCH))
ZCASH_CLI_SOURCES := $(shell find $(PROJECT_DIR)/zcash-cli/src -name '*.rs' 2>/dev/null) $(PROJECT_DIR)/zcash-cli/Cargo.toml $(PROJECT_DIR)/zcash-cli/Cargo.lock $(PROJECT_DIR)/scripts/write-zcash-nu7-manifest.ts $(PROJECT_DIR)/src/bun/zcash-nu7-binary.ts

# Auto-load .env if present (only export signing-related vars to sub-processes)
ifneq (,$(wildcard .env))
include .env
export ELECTROBUN_DEVELOPER_ID ELECTROBUN_TEAMID
# Installs, compilers and Vite run code we did not write, so the Apple login goes only to the targets that use it.
sign-check notary-check dmg _sign-one-dmg: export ELECTROBUN_APPLEID := $(ELECTROBUN_APPLEID)
sign-check notary-check dmg _sign-one-dmg: export ELECTROBUN_APPLEIDPASS := $(ELECTROBUN_APPLEIDPASS)
endif

.PHONY: test-emu-device-state-7142 FORCE electrobun-devkit electrobun-macos-helpers release-devkit-guard verify-bundle release-sums monero-cli monero-emulator monero-emulator-signing monero-adapter firmware-token-table-717 clearsign-worker-test sync-asset-data clearsign-worker-rehearsal-guard clearsign-worker-rehearsal-deploy install dev dev-hmr build build-stable build-canary build-signed dmg clean help vault sign-check notary-check verify verify-entitlements publish release upload-dmg upload-all-dmgs sign-release sign-release-intel verify-arch audit-macos-bundle submodules modules-install modules-build device-protocol-build modules-clean audit build-zcash-cli build-zcash-cli-debug build-zcash-cli-intel test test-unit test-solana test-rest test-sign-gating test-zcash-cli test-emu test-emu-erc7730 test-emu-erc7730-717 test-emu-solana-lut test-emu-erc7730-typed test-emu-pin build-intel build-signed-intel preflight build-emulator build-emulator-windows build-emulator-macos-release build-emulator-release clean-emulator test-emu-python i18n-extract i18n-sync i18n-baseline test-i18n test-monero test-monero-stream typecheck

# --- Submodules (auto-init on fresh worktrees/clones) ---

$(STAMP_DIR):
	@mkdir -p $(STAMP_DIR)

$(SUBMODULES_STAMP): .gitmodules | $(STAMP_DIR)
	@git submodule update --init modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun
	@# Firmware pinning is outside Vault release scope. Fetch runtime/build modules only.
	@for mod in modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun; do \
		git -C "$$mod" fetch --all --prune 2>/dev/null || true; \
	done
	@touch $@

submodules: $(SUBMODULES_STAMP)
	@git -C modules/proto-tx-builder submodule update --init osmosis-frontend

# Every install checks the locks first. It reruns only when a lock or a pin changed.
NPM_AUDIT_STAMP := $(STAMP_DIR)/npm-audit.stamp
NPM_LOCKS := $(wildcard modules/*/yarn.lock modules/*/package-lock.json modules/electrobun/package/package-lock.json scripts/protobufjs-cli/package-lock.json $(PROJECT_DIR)/bun.lock)
$(NPM_AUDIT_STAMP): $(NPM_LOCKS) $(SUBMODULES_STAMP) | $(STAMP_DIR)
	git -C modules/proto-tx-builder submodule update --init osmosis-frontend
	$(NPM_AUDIT)
	@touch $@
$(DEVICE_PROTOCOL_BUILD_STAMP) $(PROTO_INSTALL_STAMP) $(HDWALLET_INSTALL_STAMP) $(ELECTROBUN_DEVKIT_STAMP) $(VAULT_INSTALL_STAMP): $(NPM_AUDIT_STAMP)

# --- Device Protocol Build ---

$(DEVICE_PROTOCOL_BUILD_STAMP): $(DEVICE_PROTOCOL_INPUTS) $(SUBMODULES_STAMP) | $(STAMP_DIR)
	@echo "=== device-protocol: installing + building ==="
	@# prepare invokes pbjs, which otherwise installs unpinned CLI dependencies.
	@# Seed its private module tree before allowing the two required install hooks.
	cd modules/device-protocol && npm ci --ignore-scripts --no-audit --no-fund
	cp scripts/protobufjs-cli/package*.json modules/device-protocol/node_modules/protobufjs/cli/
	cd modules/device-protocol/node_modules/protobufjs/cli && npm ci --ignore-scripts --no-audit --no-fund
	cd modules/device-protocol && npm rebuild grpc-tools protobufjs
	@# That hook downloads protoc without a checksum. protoc writes the code that talks to the device.
	@case "$$(uname -s)" in \
		Darwin) sum=5785f0d436d8654e8d125443bf08e4c840c85a1a7e0dbc1935914ede2e9dee2e ;; \
		Linux) sum=8aafd4723ad44d3495e05ad30dc8be3b4a1f890b9a28fe8f06d471ca10717a8f ;; \
	esac; echo "$$sum  modules/device-protocol/node_modules/grpc-tools/bin/protoc" | shasum -a 256 -c -
	@# Bin-link collision guard: BOTH the `pbjs` package (evanw's, a dep) and
	@# `protobufjs` (whose CLI the build:json flags actually belong to —
	@# `--keep-case -t json`) install a .bin/pbjs. Which one wins the link is
	@# an npm implementation detail that flipped under newer npm/Node, making
	@# build:json fail on `reserved` inside enums. Force the right target.
	cd modules/device-protocol && ln -sf ../protobufjs/bin/pbjs node_modules/.bin/pbjs
	cd modules/device-protocol && npm_config_offline=true npm run build
	@test -f modules/device-protocol/lib/messages_pb.js || (echo "ERROR: device-protocol build failed (messages_pb.js missing)"; exit 1)
	@touch $@

# --- Module Builds (hdwallet + proto-tx-builder from source) ---

$(PROTO_INSTALL_STAMP): modules/proto-tx-builder/package.json modules/proto-tx-builder/yarn.lock $(SUBMODULES_STAMP) | $(STAMP_DIR)
	@# Init the nested osmosis-frontend submodule (provides Cosmos/Osmosis proto codegen)
	cd modules/proto-tx-builder && git submodule update --init osmosis-frontend
	cd modules/proto-tx-builder && yarn install --frozen-lockfile --ignore-scripts
	@touch $@

$(PROTO_BUILD_STAMP): $(PROTO_BUILD_INPUTS) $(PROTO_INSTALL_STAMP) | $(STAMP_DIR)
	@echo "=== proto-tx-builder: building ==="
	cd modules/proto-tx-builder && yarn tsc -p .
	@test -f modules/proto-tx-builder/dist/index.js || (echo "ERROR: proto-tx-builder/dist/index.js missing after build"; exit 1)
	@touch $@

$(HDWALLET_INSTALL_STAMP): modules/hdwallet/package.json modules/hdwallet/packages/hdwallet-keepkey/package.json modules/hdwallet/yarn.lock $(DEVICE_PROTOCOL_BUILD_STAMP) | $(STAMP_DIR)
	node scripts/install-windows-hdwallet.mjs
	@touch $@

modules-install: $(PROTO_INSTALL_STAMP) $(HDWALLET_INSTALL_STAMP)

$(HDWALLET_BUILD_STAMP): modules/hdwallet/tsconfig.json $(HDWALLET_BUILD_INPUTS) $(HDWALLET_INSTALL_STAMP) | $(STAMP_DIR)
	cd modules/hdwallet && yarn tsc --build
	@touch $@

modules-build: $(HDWALLET_BUILD_STAMP) $(PROTO_BUILD_STAMP) $(DEVICE_PROTOCOL_BUILD_STAMP)

device-protocol-build: $(DEVICE_PROTOCOL_BUILD_STAMP)

modules-clean:
	cd modules/proto-tx-builder && rm -rf dist node_modules
	cd modules/hdwallet && yarn clean 2>/dev/null || (rm -rf packages/*/dist packages/*/tsconfig.tsbuildinfo node_modules)
	cd modules/device-protocol && rm -rf lib/*.js lib/*.ts lib/*.json node_modules 2>/dev/null || true
	rm -rf $(STAMP_DIR)

# --- Zcash CLI Sidecar (Rust) ---
# The stamp tracks source changes — rebuild + retest only when .rs or Cargo.toml change.
# FAIL FAST: cargo test runs BEFORE the binary is considered ready.

$(ZCASH_CLI_STAMP): $(ZCASH_CLI_SOURCES) | $(STAMP_DIR)
	@echo "=== Zcash CLI: testing ==="
	cd $(PROJECT_DIR)/zcash-cli && cargo test --locked
	@echo "=== Zcash CLI: building (release) ==="
	cd $(PROJECT_DIR)/zcash-cli && cargo build --locked --release
ifdef ELECTROBUN_DEVELOPER_ID
	@echo "Signing zcash-cli binary..."
	codesign --force --verbose --timestamp \
		--sign "Developer ID Application: $(ELECTROBUN_DEVELOPER_ID) ($(ELECTROBUN_TEAMID))" \
		--options runtime \
		$(PROJECT_DIR)/zcash-cli/target/release/zcash-cli
endif
	cd $(PROJECT_DIR) && bun scripts/write-zcash-nu7-manifest.ts zcash-cli/target/release/zcash-cli
	@touch $@

build-zcash-cli: $(ZCASH_CLI_STAMP)
	cd $(PROJECT_DIR) && bun scripts/write-zcash-nu7-manifest.ts zcash-cli/target/release/zcash-cli
	@echo "zcash-cli ready for Electrobun packaging:"
	@ls -lh $(PROJECT_DIR)/zcash-cli/target/release/zcash-cli

test-zcash-cli:
	cd $(PROJECT_DIR)/zcash-cli && cargo test --locked
	cd $(PROJECT_DIR)/zcash-cli && cargo test --locked --manifest-path tests/nu7-reference/Cargo.toml

.PHONY: test-emu-zcash-nu7
test-emu-zcash-nu7:
	@test -n "$(KK_EMU_DYLIB)" || { echo 'Set KK_EMU_DYLIB to the reviewed 7.17 alpha emulator'; exit 1; }
	cd $(PROJECT_DIR) && VAULT_API_URL=http://127.0.0.1:9 KK_EMU_DYLIB="$(KK_EMU_DYLIB)" bun test tests/emulator/14-zcash-nu7.test.ts

build-zcash-cli-debug:
	cd $(PROJECT_DIR)/zcash-cli && cargo test --locked
	cd $(PROJECT_DIR)/zcash-cli && cargo build --locked
	cd $(PROJECT_DIR) && bun scripts/write-zcash-nu7-manifest.ts zcash-cli/target/debug/zcash-cli

# Cross-compile zcash-cli for Intel Mac from Apple Silicon
build-zcash-cli-intel:
	@echo "=== Zcash CLI: cross-compiling for x86_64-apple-darwin ==="
	cd $(PROJECT_DIR)/zcash-cli && cargo build --locked --release --target x86_64-apple-darwin
ifdef ELECTROBUN_DEVELOPER_ID
	@echo "Signing zcash-cli (Intel) binary..."
	codesign --force --verbose --timestamp \
		--sign "Developer ID Application: $(ELECTROBUN_DEVELOPER_ID) ($(ELECTROBUN_TEAMID))" \
		--options runtime \
		$(PROJECT_DIR)/zcash-cli/target/x86_64-apple-darwin/release/zcash-cli
endif
	cd $(PROJECT_DIR) && bun scripts/write-zcash-nu7-manifest.ts zcash-cli/target/x86_64-apple-darwin/release/zcash-cli
	@echo "=== Intel zcash-cli ready at $(PROJECT_DIR)/zcash-cli/target/x86_64-apple-darwin/release/zcash-cli ==="

# --- Architecture Verification ---
# Verify that the binaries in the tar.zst match the expected architecture.
# Prevents mislabeled DMGs (e.g. ARM64 binaries in an x86_64-named DMG).
# Usage: make verify-arch                    (auto-detects from uname -m)
#        make verify-arch EXPECTED_ARCH=x86_64  (explicit override)
EXPECTED_ARCH ?= $(ARCH)

verify-arch:
	@echo "Verifying artifact architecture (expecting $(EXPECTED_ARCH))..."
	@TAR_ZST=$(PROJECT_DIR)/artifacts/stable-macos-$(if $(filter x86_64,$(EXPECTED_ARCH)),x64,$(EXPECTED_ARCH))-keepkey-vault.app.tar.zst; \
	if [ ! -f "$$TAR_ZST" ]; then echo "ERROR: $$TAR_ZST not found"; exit 1; fi; \
	TMPDIR=$$(mktemp -d); \
	trap 'rm -rf "$$TMPDIR"' EXIT; \
	zstd -d "$$TAR_ZST" -o "$$TMPDIR/app.tar" --force 2>/dev/null; \
	LAUNCHER=$$(tar tf "$$TMPDIR/app.tar" | grep "MacOS/launcher$$" | head -1); \
	BUN_BIN=$$(tar tf "$$TMPDIR/app.tar" | grep "MacOS/bun$$" | head -1); \
	if [ -z "$$LAUNCHER" ]; then echo "ERROR: No launcher binary found in archive"; exit 1; fi; \
	tar xf "$$TMPDIR/app.tar" -C "$$TMPDIR/" "$$LAUNCHER"; \
	if [ -n "$$BUN_BIN" ]; then tar xf "$$TMPDIR/app.tar" -C "$$TMPDIR/" "$$BUN_BIN"; fi; \
	FAIL=0; \
	for BIN in "$$TMPDIR/$$LAUNCHER" "$$TMPDIR/$$BUN_BIN"; do \
		[ -f "$$BIN" ] || continue; \
		ACTUAL=$$(lipo -archs "$$BIN" 2>/dev/null); \
		NAME=$$(basename "$$BIN"); \
		echo "  $$NAME: $$ACTUAL"; \
		if [ "$$ACTUAL" != "$(EXPECTED_ARCH)" ]; then \
			echo ""; \
			echo "ERROR: Architecture mismatch! $$NAME is $$ACTUAL but expected $(EXPECTED_ARCH)"; \
			FAIL=1; \
		fi; \
	done; \
	if [ "$$FAIL" = "1" ]; then \
		echo ""; \
		echo "The artifact contains binaries for the wrong architecture."; \
		echo "Electrobun 2.x builds only for the host architecture:"; \
		echo "  Intel (x86_64): native Intel CI runner (macos-15-intel), then make sign-release-intel"; \
		echo "  Apple Silicon (arm64): make build-signed on an Apple Silicon Mac"; \
		exit 1; \
	fi; \
	echo "Architecture verified: $(EXPECTED_ARCH)"

# Audit a fully assembled .app before it is signed or published.
# Usage: make audit-macos-bundle APP=/path/to/keepkey-vault.app EXPECTED_ARCH=x86_64
audit-macos-bundle:
	@test -n "$(APP)" || (echo "ERROR: pass APP=/path/to/keepkey-vault.app"; exit 2)
	./scripts/audit-macos-bundle.sh "$(APP)" "$(EXPECTED_ARCH)" "$(MACOS_DEPLOYMENT_TARGET)"

# --- Intel Mac Build (DEPRECATED) ---
# WARNING: arch -x86_64 does NOT make Bun/Electrobun produce x86_64 output, and
# Electrobun 2.x refuses to cross-compile macOS. CI builds Intel natively on
# macos-15-intel; sign that artifact locally with:
#   make sign-release-intel
INTEL_DMG_NAME := KeepKey-Vault-$(VERSION)-x86_64.dmg

build-intel:
	@echo ""
	@echo "ERROR: build-intel is DEPRECATED and does NOT produce x86_64 binaries."
	@echo ""
	@echo "Bun and Electrobun are ARM64-only on Apple Silicon. The arch -x86_64"
	@echo "wrapper has no effect — the output is still ARM64, just mislabeled."
	@echo ""
	@echo "For real Intel Mac builds:"
	@echo "  1. Push to a release/* branch or v* tag (CI creates draft release)"
	@echo "     Or trigger manually:  gh workflow run build.yml"
	@echo "  2. Sign the CI artifacts locally:  make sign-release"
	@echo ""
	@exit 1

build-signed-intel:
	@echo ""
	@echo "ERROR: build-signed-intel is DEPRECATED. See 'make build-intel' for details."
	@echo "Use:  make sign-release"
	@echo ""
	@exit 1

# --- Electrobun 2.x devkit ---
# Release flavour (zig ReleaseSmall) with the macOS floor, for every build: dev
# runs the same natives that ship. ELECTROBUN_MACOS_DEPLOYMENT_TARGET reaches the
# launcher, core, native wrapper and update manager; the three prebuilt helpers
# it downloads are macOS 14 unless electrobun-macos-helpers replaced them.
$(ELECTROBUN_DEVKIT_KEYFILE): FORCE | $(STAMP_DIR)
	@echo '$(ELECTROBUN_DEVKIT_KEY)' | cmp -s - $@ || echo '$(ELECTROBUN_DEVKIT_KEY)' > $@

$(ELECTROBUN_DEVKIT_STAMP): $(SUBMODULES_STAMP) $(ELECTROBUN_DEVKIT_KEYFILE) | $(STAMP_DIR)
ifndef ELECTROBUN_DEVKIT_PREBUILT
	@# A root left exported in the shell would make Hutch pack some other devkit.
	@test "$(HUTCH_ELECTROBUN_DEVKIT_ROOT)" = "$(ELECTROBUN_DEVKIT_BUILT)" || { \
		echo "ERROR: HUTCH_ELECTROBUN_DEVKIT_ROOT=$(HUTCH_ELECTROBUN_DEVKIT_ROOT), but this builds the devkit into"; \
		echo "  $(ELECTROBUN_DEVKIT_BUILT). Unset it, or pass ELECTROBUN_DEVKIT_PREBUILT=1 to use a devkit built elsewhere."; exit 1; }
	@command -v hutch >/dev/null || (echo "ERROR: Hutch not installed (~/.hutch/bin/hutch). See modules/electrobun docs/guides/hutch."; exit 1)
	cd modules/electrobun/package && hutch run install && \
		ELECTROBUN_MACOS_DEPLOYMENT_TARGET=$(MACOS_DEPLOYMENT_TARGET) hutch build.ts --release --core-only
	node scripts/verify-electrobun-devkit.mjs --record "$(HUTCH_ELECTROBUN_DEVKIT_ROOT)"
else
	node scripts/verify-electrobun-devkit.mjs "$(HUTCH_ELECTROBUN_DEVKIT_ROOT)"
endif
	@touch $@

electrobun-devkit: $(ELECTROBUN_DEVKIT_STAMP)

# Rebuild libasar/zig-zstd/bspatch for the macOS floor into the fork's vendors/,
# then force the devkit to rebuild with them. Release builds run this first.
electrobun-macos-helpers: $(SUBMODULES_STAMP)
	./scripts/build-electrobun-macos-helpers.sh $(MACOS_DEPLOYMENT_TARGET)
	@rm -f $(ELECTROBUN_DEVKIT_STAMP)

# Release builds pack only the devkit built here from the pinned fork.
release-devkit-guard:
	@test -z "$(ELECTROBUN_DEVKIT_PREBUILT)" || { echo "ERROR: release builds build their own devkit; unset ELECTROBUN_DEVKIT_PREBUILT."; exit 1; }
	@test "$(HUTCH_ELECTROBUN_DEVKIT_ROOT)" = "$(ELECTROBUN_DEVKIT_BUILT)" || { \
		echo "ERROR: HUTCH_ELECTROBUN_DEVKIT_ROOT=$(HUTCH_ELECTROBUN_DEVKIT_ROOT); release builds use only $(ELECTROBUN_DEVKIT_BUILT). Unset it."; exit 1; }

FORCE:

# --- Vault ---

$(VAULT_INSTALL_STAMP): $(PROJECT_DIR)/package.json $(PROJECT_DIR)/bun.lock $(PROJECT_DIR)/hutch.config.ts $(ELECTROBUN_DEVKIT_STAMP) $(PROTO_BUILD_STAMP) $(HDWALLET_BUILD_STAMP) $(DEVICE_PROTOCOL_BUILD_STAMP) | $(STAMP_DIR)
	cd $(PROJECT_DIR) && bun install --frozen-lockfile
	cd $(PROJECT_DIR) && rm -rf .hutch/devkit .hutch/devkit.lock && hutch electrobun sync
	@touch $@

install: $(VAULT_INSTALL_STAMP)

vault: install build-zcash-cli dev

# Monero (preview): verified monero-wallet-rpc + sidecar worker; stage a tested research emulator dylib.
monero-cli: install
	cd $(PROJECT_DIR) && { [ -n "$$(ls -A monero-cli/vendor 2>/dev/null)" ] || bun run monero:prepare; } && bun scripts/stage-monero-adapter.ts --if-available && bun run monero:build

monero-emulator: install
	@test -n "$(SOURCE)" || (echo "usage: make monero-emulator SOURCE=/path/to/libkkemu.dylib" && exit 1)
	cd $(PROJECT_DIR) && bun scripts/stage-monero-emulator.ts --source "$(SOURCE)"

# Research signing build (needs a reviewed monero-emulator-bundle/signing-manifest.json) and its host adapter. Dev-only.
monero-emulator-signing: install
	@test -n "$(SOURCE)" || (echo "usage: make monero-emulator-signing SOURCE=/path/to/libkkemu.dylib" && exit 1)
	cd $(PROJECT_DIR) && bun scripts/stage-monero-emulator.ts --signing --source "$(SOURCE)"

monero-adapter: install
	@test -n "$(SOURCE)" -a -n "$(SHA256)" || (echo "usage: make monero-adapter SOURCE=/path/to/monero-host-adapter SHA256=reviewed-sha256" && exit 1)
	cd $(PROJECT_DIR) && bun scripts/stage-monero-adapter.ts --source "$(SOURCE)" --sha256 "$(SHA256)"

dev: install build-zcash-cli
	cd $(PROJECT_DIR) && bun run dev

dev-hmr: install build-zcash-cli
	-lsof -ti :5177 | xargs kill -9 2>/dev/null || true
	-pkill -f "electrobun dev" 2>/dev/null || true
	cd $(PROJECT_DIR) && bun run dev:hmr

build: install build-zcash-cli
	cd $(PROJECT_DIR) && bun run build

# A separate recipe keeps install behind the audit even with parallel make.
build-stable build-canary: audit-npm-build
	$(MAKE) install build-zcash-cli
	cd $(PROJECT_DIR) && bun run build:$(patsubst build-%,%,$@)

# Read-only gate on the archive Hutch packed: update manifests match its bytes,
# postBuild pruning and camera copy reached it, emulator universal, zcash-cli per
# arch. Pruning itself runs in Hutch's postBuild hook (scripts/patch-bundle.ts).
# Add VERIFY_SIGNED=1 to also require the Developer ID signature and entitlements.
verify-bundle:
	cd $(PROJECT_DIR) && bun scripts/verify-release-bundle.ts stable $(if $(VERIFY_SIGNED),--signed)

# Full signed build: helpers for the macOS floor → devkit → hutch build (prune in
# postBuild, Developer ID signing) → verify archive → DMG → sign + notarize + staple.
# Force-clear stamps so the release always rebuilds from the pinned source:
#  - zcash-cli: so it gets re-signed with Developer ID (stamp may be stale from an unsigned build)
#  - module build stamps: the proto-tx-builder / hdwallet / device-protocol dist/ output is
#    gitignored and copied into the bundle via file: refs. The stamps track src mtimes, but a
#    submodule `git checkout` to a new pin does NOT reliably bump src mtimes past an existing
#    stamp — so make skips the rebuild and the bundle ships a STALE dist from a previous commit.
#    (This shipped the @cosmjs/stargate Freegrant/Feegrant fallback as a pre-fix build in v1.4.6/1.4.7,
#    breaking every Cosmos tx with "createFeegrantAminoConverters is not a function".)
#    Clearing the stamps forces modules-build from the pinned source before the vault install copies it.
# Nothing rewrites the archive after Hutch packs it: its update-v2.json pins the tar bytes.
build-signed: release-inputs audit-npm-build notary-check release-devkit-guard
	@rm -f $(ZCASH_CLI_STAMP) $(PROTO_BUILD_STAMP) $(HDWALLET_BUILD_STAMP) $(DEVICE_PROTOCOL_BUILD_STAMP)
	@node scripts/verify-certified-emulator.mjs
	$(MAKE) electrobun-macos-helpers
	$(MAKE) install build-zcash-cli
	cd $(PROJECT_DIR) && bun run build:stable
	$(MAKE) audit
	@# The devkit Hutch packed: the pinned fork commit, built from a clean tree.
	node scripts/verify-electrobun-devkit.mjs --release "$(HUTCH_ELECTROBUN_DEVKIT_ROOT)"
	$(MAKE) verify-bundle VERIFY_SIGNED=1
	@# Opt-in: make build-signed SMOKE_PACKAGED_PIN=1 (needs a GUI session; CI runs it on every macOS build).
	$(if $(SMOKE_PACKAGED_PIN),cd $(PROJECT_DIR) && bun scripts/smoke-packaged-pin.ts "artifacts/stable-macos-$(ELECTROBUN_ARCH)-keepkey-vault.app.tar.zst",@echo "Packaged PIN smoke skipped (SMOKE_PACKAGED_PIN=1 to run)")
	$(MAKE) dmg
	@echo ""
	@echo "=== Build complete ==="
	@echo "DMG: $(PROJECT_DIR)/artifacts/$(DMG_NAME)"
	@ls -lh $(PROJECT_DIR)/artifacts/$(DMG_NAME)

# Create the DMG from the fully extracted app (installs to /Applications as a
# plain app; full updates go through its bundled Resources/uninstall manager).
dmg: verify-arch release-devkit-guard
	@echo "Creating DMG from tar.zst artifact..."
	@# set -e: a failed sign, verify, notarize or staple step must stop the recipe.
	@# The DMG is built in a temp dir and reaches artifacts/ only once stapled, so a
	@# failed notarization never leaves a signed-but-unnotarized DMG to upload.
	@set -e; \
	TAR_ZST=$(PROJECT_DIR)/artifacts/stable-macos-$(ELECTROBUN_ARCH)-keepkey-vault.app.tar.zst; \
	if [ ! -f "$$TAR_ZST" ]; then echo "ERROR: $$TAR_ZST not found"; exit 1; fi; \
	DMG_FINAL="$$(pwd)/$(PROJECT_DIR)/artifacts/$(DMG_NAME)"; \
	rm -f "$$DMG_FINAL"; \
	STAGING=$$(mktemp -d); \
	DMG_DIR=$$(mktemp -d); \
	trap 'rm -rf "$$STAGING" "$$DMG_DIR"' EXIT; \
	echo "Extracting app from $$TAR_ZST..."; \
	zstd -d "$$TAR_ZST" -o "$$STAGING/app.tar" --force; \
	tar xf "$$STAGING/app.tar" -C "$$STAGING/"; \
	rm "$$STAGING/app.tar"; \
	APP=$$(find "$$STAGING" -name "*.app" -maxdepth 1 | head -1); \
	if [ -z "$$APP" ]; then echo "ERROR: No .app found after extraction"; exit 1; fi; \
	echo "Verifying extracted app..."; \
	$(NPM_AUDIT) --bundle "$$APP/Contents/Resources/app/node_modules" --report bundle-$(ARCH); \
	./scripts/audit-macos-bundle.sh "$$APP" "$(ARCH)" "$(MACOS_DEPLOYMENT_TARGET)"; \
	codesign --verify --deep --strict "$$APP" || { echo "ERROR: codesign verification failed"; exit 1; }; \
	DMG_OUT="$$DMG_DIR/$(DMG_NAME)"; \
	echo "Creating DMG..."; \
	./scripts/create-macos-dmg.sh "$$STAGING" "$$DMG_OUT" || exit 1; \
	echo "Signing DMG..."; \
	codesign --force --timestamp --sign "Developer ID Application: $$ELECTROBUN_DEVELOPER_ID ($$ELECTROBUN_TEAMID)" "$$DMG_OUT"; \
	codesign --verify --verbose=2 "$$DMG_OUT"; \
	echo "Notarizing DMG..."; \
	ZIP_TMP=$$(mktemp).zip; \
	(cd "$$(dirname "$$DMG_OUT")" && zip -q "$$ZIP_TMP" "$$(basename "$$DMG_OUT")"); \
	xcrun notarytool submit --apple-id "$$ELECTROBUN_APPLEID" --password "$$ELECTROBUN_APPLEIDPASS" --team-id "$$ELECTROBUN_TEAMID" --wait "$$ZIP_TMP"; \
	rm -f "$$ZIP_TMP"; \
	echo "Stapling notarization ticket..."; \
	xcrun stapler staple "$$DMG_OUT"; \
	xcrun stapler validate "$$DMG_OUT"; \
	codesign --verify --verbose=2 "$$DMG_OUT"; \
	spctl --assess --type open --context context:primary-signature --verbose=4 "$$DMG_OUT"; \
	mv "$$DMG_OUT" "$$DMG_FINAL"; \
	echo "DMG ready: $$DMG_FINAL"

# 7.17's token table (src/bun/firmware-token-table-717.json), generated the way
# fork alpha's lib/firmware/CMakeLists.txt builds it. FW_SRC = a keepkey-firmware
# checkout at the alpha commit, deps/python-keepkey initialised at its gitlink
# (the lists come from python-keepkey, so both commits go into _firmware).
# The Uniswap list has no profile, as in alpha since 2c79f0e51 (fw #1031).
firmware-token-table-717:
	@test -n "$(FW_SRC)" || { echo "usage: make firmware-token-table-717 FW_SRC=<keepkey-firmware checkout at fork/alpha>"; exit 1; }
	@FW=$(abspath $(FW_SRC)) && \
	FW_HEAD=$$(git -C $$FW log -1 --format='%H tree %T') && \
	PYK=$$(git -C $$FW submodule status deps/python-keepkey) && \
	case "$$PYK" in " "*) ;; *) echo "deps/python-keepkey is not at $$FW's gitlink: $$PYK"; exit 1;; esac && \
	PYK_HEAD=$$(git -C $$FW/deps/python-keepkey rev-parse HEAD) && \
	d=$$(mktemp -d) && E=$$FW/deps/python-keepkey/keepkeylib/eth && \
	python3 $$E/ethereum_tokens.py $$d/ethereum_tokens.def --profile priority-only && \
	python3 $$E/uniswap_tokens.py $$d/uniswap_tokens.def && \
	python3 $$FW/scripts/dedupe-token-def.py $$d/ethereum_tokens.def $$d/uniswap_tokens.def && \
	cd $(PROJECT_DIR) && FIRMWARE_COMMIT="$$FW_HEAD python-keepkey $$PYK_HEAD" bun scripts/gen-firmware-token-table.ts $$d firmware-token-table-717.json && \
	rm -rf $$d

# --- ClearSign Worker ---

clearsign-worker-test:
	cd $(PROJECT_DIR) && bun test clearsign-worker/src

# The in-repo Worker is the ALPHA rehearsal copy. It is never deployed to the
# production Worker (keepkey-clearsign, served from keepkey-clearsign-server).
# The guard refuses when wrangler.toml names the production Worker, or while
# the Worker code pins the alpha root, which it does today.
CLEARSIGN_PRODUCTION_WORKER := keepkey-clearsign
clearsign-worker-rehearsal-guard:
	@name=$$(sed -n 's/^name *= *"\(.*\)"/\1/p' $(PROJECT_DIR)/clearsign-worker/wrangler.toml); \
	if [ -z "$$name" ] || [ "$$name" = "$(CLEARSIGN_PRODUCTION_WORKER)" ]; then \
		echo "clearsign-worker-rehearsal-deploy: refusing: wrangler.toml names the production Worker ($(CLEARSIGN_PRODUCTION_WORKER))" >&2; exit 1; fi; \
	if grep -rlE 'ALPHA_ROOT_PUBLIC_KEY|02de9231b2094433235532fb1932e324a2c7304195e12e610c675cccbbd606dae7' $(PROJECT_DIR)/clearsign-worker/src --include='*.ts' --exclude='*.test.ts' >/dev/null; then \
		echo "clearsign-worker-rehearsal-deploy: refusing: the Worker code pins the alpha root" >&2; exit 1; fi

clearsign-worker-rehearsal-deploy: clearsign-worker-rehearsal-guard test-unit
	@git diff --quiet && git diff --cached --quiet || { echo "clearsign-worker-rehearsal-deploy: uncommitted changes; commit or stash them so CLEARSIGN_SOURCE_REVISION matches the deployed code" >&2; exit 1; }
	cd $(PROJECT_DIR) && wrangler deploy --config clearsign-worker/wrangler.toml --var CLEARSIGN_SOURCE_REVISION:$$(git rev-parse --short=9 HEAD)

# --- Testing ---

test: test-zcash-cli test-unit

# Localization: write catalogs from the translation sources, then the gate CI runs.
i18n-extract:
	cd $(PROJECT_DIR) && bun scripts/extract-ui-strings.ts --write

i18n-sync:
	cd $(PROJECT_DIR) && bun scripts/sync-i18n.ts --write

# Records current untranslated strings as known debt (English fallback). Maintenance only.
i18n-baseline:
	cd $(PROJECT_DIR) && bun scripts/check-i18n.ts --write-baseline

typecheck:
	cd $(PROJECT_DIR) && ./node_modules/.bin/tsc --noEmit --skipLibCheck

test-monero-stream:
	cd $(PROJECT_DIR) && bun test src/bun/monero-stream-signer.test.ts

test-monero:
	cd $(PROJECT_DIR) && bun test src/bun/monero-*.test.ts monero-cli/src src/shared/monero-asset.test.ts __tests__/monero-opt-in.test.ts __tests__/monero-preview-gates.test.ts __tests__/monero-node-ui.test.ts __tests__/monero-asset-ui.test.ts

test-i18n:
	cd $(PROJECT_DIR) && bun scripts/check-i18n.ts && bun test __tests__/i18n-safety.test.ts __tests__/report-fonts.test.ts

.PHONY: test-solana-v1
test-solana-v1:
	cd $(PROJECT_DIR) && bun test __tests__/solana-v1.test.ts __tests__/solana-rc15-replay.test.ts

test-solana:
	cd $(PROJECT_DIR) && bun test __tests__/rest-solana-jupiterz.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-jupiterz.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-token-balance.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-transfer-fee.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-tx.test.ts __tests__/solana-nonce-rewrite.test.ts __tests__/solana-nonce-swap.test.ts __tests__/solana-message-parser.test.ts __tests__/solana-instruction-decoder.test.ts __tests__/solana-alt.test.ts __tests__/solana-certified-match.test.ts __tests__/solana-certified-routing.test.ts __tests__/solana-simulated-outflow.test.ts __tests__/swap-parsing.test.ts src/bun/solana-outflow.test.ts src/bun/solana-nonce.test.ts src/bun/solana-blockhash.test.ts src/bun/solana-certified-schema.test.ts __tests__/rest-tx-build-solana.test.ts
	# own process: mock.module in this file must not leak into the others
	cd $(PROJECT_DIR) && bun test __tests__/solana-nonce-execute.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/solana-two-step.test.ts src/bun/solana-two-step-swap.test.ts src/bun/solana-native-send.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-two-step-swap.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-solana-two-step.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-two-step-swap-rest.test.ts

test-unit: test-solana-v1
	cd $(PROJECT_DIR) && bun test __tests__/wallet-result.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-erc20-allowance-reset.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/audit10-swaps.test.ts
	# Run separately to isolate wallet, device, database and network mocks.
	cd $(PROJECT_DIR) && bun test __tests__/addressbook-local.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/alpha-review.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/amount-panels.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/bip85-metadata.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/clearsign-artifact-resolver.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/device-timeout-recovery.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/evm-rpc-receipt.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/file-vault.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/magi-runtime.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/magi-swap-ui.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/magi-swap.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/market-price.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-deposit-identity.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-oneclick.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-swap-order.test.ts src/bun/near-swap-order-wire.test.ts
	# Routing suites install different device and provider mocks.
	cd $(PROJECT_DIR) && bun test __tests__/near-eth-swap-routing.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-litecoin-funding.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-zcash-routing.test.ts
	cd projects/keepkey-sdk && bun run test:near-clearsign:offline
	cd $(PROJECT_DIR) && bun test __tests__/swap-provider-reasons.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/opolis-clearsign.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/opolis-issuer.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/password-backup.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-scan.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/hive-posting-authority.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/monero-remote-failover.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/monero-opt-in.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/swap-approve-gate.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/vault-membership.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/signing-review-ui.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-form-review-recipient.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/evm-owner-balance-persist.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-signing.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/support-interactions.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/device-status-card.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/device-view.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/monero-stream-signer.test.ts __tests__/monero-core-verifier-artifact.test.ts __tests__/platform-policy.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/vault-data-permissions.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/log-path.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-zcash-admission.test.ts
	# own process: mocks the electrobun paths for a scratch database
	cd $(PROJECT_DIR) && bun test __tests__/dashboard-db.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-hive-sign-operations.test.ts
	# own process: mocks the pioneer and db modules
	cd $(PROJECT_DIR) && bun test __tests__/pinned-proxy-pioneer-measure.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/hive-device-screens.test.ts __tests__/hive-mirror-wire.test.ts __tests__/signing-device-mirror-ui.test.ts __tests__/signing-console-fit-ui.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/broadcast-provider-error.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pending-utxos.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-nu7-admission.test.ts __tests__/zcash-nu7-binary.test.ts __tests__/zcash-tex-admission.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-nu7-physical.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-nu7-transparent.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-transparent-sidecar.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-zcash-readiness.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-nu7-packaging.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/emulator-signing-receipt.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/nu7-release-assets.test.ts __tests__/monero-release-assets.test.ts __tests__/macos-signing-shim.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/release-artifact-isolation.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/provider-refresh.test.ts __tests__/evm-confirmation-watch.test.ts __tests__/connectivity.test.ts __tests__/cosmos-max-send.test.ts src/bun/txbuilder/account-send-safety.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/build-electrobun.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/firmware-drop-linux.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/offline-asset-icons.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/add-address-dialog-zcash.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/ton-address-checksum.test.ts __tests__/address-unsupported-formats.test.ts __tests__/empty-balance-i18n.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-qr.test.ts __tests__/same-address-identity.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-form-usd-amount.test.ts __tests__/send-form-qr-amount.test.ts __tests__/send-form-qr-memo.test.ts __tests__/send-form-max-recipient.test.ts __tests__/send-form-self-send-match.test.ts __tests__/send-form-confirm-guard.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/electrobun-fixes.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/txbuilder/evm-units.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/max-send.test.ts __tests__/device-amount.test.ts __tests__/send-form-review-amount.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/hyperliquid-identity.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/receive-payment-uri.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-row-explorer.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/tron-memo-inject.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/firmware-official-install.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/btc-portfolio-confidence.test.ts
	cd $(PROJECT_DIR) && bun test src/mainview/components/ClearSignReportCard.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/passkeys-i18n.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/password-device.test.ts __tests__/password-bank.test.ts __tests__/password-bank-storage.test.ts __tests__/password-order.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/evm-signer-verify.test.ts __tests__/evm-balance-fetch.test.ts __tests__/swap-parsing.test.ts __tests__/engine-state-machine.test.ts __tests__/device-switch.test.ts __tests__/wizard-messaging.test.ts __tests__/update-safety.test.ts __tests__/solana-tx.test.ts __tests__/solana-nonce-rewrite.test.ts __tests__/solana-message-parser.test.ts __tests__/solana-instruction-decoder.test.ts __tests__/solana-alt.test.ts __tests__/solana-spl-decimals.test.ts __tests__/ton-build.test.ts __tests__/audit-coverage.test.ts __tests__/chain-scan.test.ts __tests__/pairing-pubkeys.test.ts __tests__/watch-only-portfolio.test.ts __tests__/watch-only-history.test.ts __tests__/balance-display-state.test.ts __tests__/balance-reconciliation.test.ts __tests__/failed-fetch-not-zero.test.ts __tests__/advanced-mode-routing.test.ts __tests__/solana-advanced-mode.test.ts __tests__/clearsign-provider-key.test.ts __tests__/firmware-clearsign-gate.test.ts __tests__/clearsign-risk.test.ts __tests__/taproot-host.test.ts __tests__/device-protocol-install.test.ts __tests__/solana-hdwallet-contract.test.ts __tests__/solana-host-lut.test.ts __tests__/recovery-ownership.test.ts __tests__/evm-x402.test.ts __tests__/eip712-permit2.test.ts __tests__/solana-x402.test.ts __tests__/tx-watch.test.ts __tests__/signed-tx-registry.test.ts src/bun/emulator-library.test.ts src/bun/mcp.test.ts src/bun/rng-audit.test.ts src/shared/zcash-maturity.test.ts src/shared/zcash-pending.test.ts src/bun/zcash-capability.test.ts src/bun/zcash-sidecar-path.test.ts src/bun/txbuilder/utxo-zcash.test.ts src/bun/txbuilder/zcash-shielded.test.ts src/bun/txbuilder/zcash-batching.test.ts src/bun/txbuilder/zcash-tex.test.ts src/bun/txbuilder/utxo-taproot.test.ts src/mainview/lib/date-locale.test.ts src/mainview/lib/relative-time.test.ts src/mainview/lib/dashboard-layout.test.ts src/bun/txbuilder/hive-ops.test.ts src/bun/clearsign-studio.test.ts src/bun/solana-outflow.test.ts src/bun/solana-nonce.test.ts src/bun/solana-blockhash.test.ts src/bun/solana-certified-schema.test.ts __tests__/solana-certified-match.test.ts src/bun/solana-certified-registry.test.ts __tests__/solana-certified-routing.test.ts __tests__/solana-decode-risk.test.ts __tests__/solana-certified-copy.test.ts __tests__/solana-simulated-outflow.test.ts __tests__/evm-max-send.test.ts __tests__/address-checksum-validation.test.ts __tests__/address-recipient-checks.test.ts __tests__/add-address-dialog.test.ts __tests__/send-balance-errors.test.ts src/mainview/lib/signing-errors.test.ts src/mainview/lib/monero-toggle-error.test.ts __tests__/tron-max-send.test.ts __tests__/tron-token-send-gates.test.ts src/bun/tron-preview.test.ts __tests__/arbitrum-broadcast.test.ts src/bun/wallet-session-cache.test.ts __tests__/pin-unlock-timeout.test.ts __tests__/device-wipe.test.ts __tests__/network-load.test.ts __tests__/firmware-authenticity-verdict.test.ts __tests__/app-phase.test.ts __tests__/connect-flow.test.ts __tests__/window-frame.test.ts __tests__/flash-wipe.test.ts __tests__/firmware-install.test.ts __tests__/webusb-recovery.test.ts src/bun/evm-certified-schema.test.ts src/bun/evm-certified-registry.test.ts src/bun/evm-runtime-metadata.test.ts src/bun/load-signer-schema.test.ts src/bun/clearsign-providers.test.ts src/bun/evm-schema-registry.test.ts __tests__/clearsign-production-catalog.test.ts __tests__/certified-evm-flat-entries.test.ts __tests__/permit2-spender-name.test.ts __tests__/approve-spender-name.test.ts __tests__/aggregator-spenders.test.ts src/bun/evm-signing-preview.test.ts src/bun/contract-facts.test.ts src/bun/evm-presign-report.test.ts __tests__/transaction-effects.test.ts src/bun/uniswap-ur.test.ts __tests__/uniswap-ur-firmware-parity.test.ts src/bun/thor-swap-preview.test.ts src/shared/evmFeePreview.test.ts src/shared/acrossDeposit.test.ts src/bun/clearsign-review.test.ts src/shared/erc7730-support.test.ts src/shared/unverified-tx.test.ts src/shared/approval-summary.test.ts src/bun/erc7730-resolver.test.ts src/bun/erc7730-signing.test.ts src/bun/erc7730-describe.test.ts src/bun/erc7730-rest.test.ts src/bun/pubkeys-batch-setup.test.ts src/bun/bitcoin-only-boundary.test.ts __tests__/preflight-ci-status.test.ts src/bun/firmware-signature.test.ts __tests__/addressbook-clearsign.test.ts src/bun/ui-watchdog.test.ts __tests__/linux-apprun.test.ts src/bun/device-refusal.test.ts src/shared/cosmosTxPreview.test.ts src/shared/typedDataRows.test.ts src/shared/emulatorWallets.test.ts __tests__/asset-catalog-sync.test.ts __tests__/swap-settlement.test.ts __tests__/clearsign-production-root.test.ts __tests__/clearsign-artifact-import.test.ts src/bun/clearsign-alpha-ceremony.test.ts src/bun/solana-certified-lut.test.ts src/bun/clearsign-studio-evm.test.ts src/bun/features-format.test.ts src/bun/signed-tx-review.test.ts src/bun/btc-psbt/psbt.test.ts src/bun/btc-psbt/codec.test.ts src/shared/psbt-sniff.test.ts src/bun/btc-master-fingerprint.test.ts src/bun/btc-psbt/watch-only-build.test.ts src/bun/btc-backend/watch-only-node.test.ts src/bun/btc-psbt/watch-only-import.test.ts src/shared/bitcoin-qr.test.ts src/bun/btc-psbt/multisig-relay.test.ts src/bun/btc-psbt/multisig-cosign.test.ts src/bun/btc-psbt/multisig-device.test.ts src/bun/btc-psbt/multisig-feature.test.ts __tests__/clearsign-chain-advice.test.ts __tests__/clearsign-observation-coverage.test.ts __tests__/thorchain-deposit-risk.test.ts src/bun/swap-decoders.test.ts __tests__/clearsign-typed-descriptors.test.ts __tests__/seaport-wc-item-contracts.test.ts __tests__/seaport-device-screen.test.ts __tests__/safe-tx-clearsign.test.ts __tests__/advanced-mode-truth.test.ts src/shared/address-lookalike.test.ts src/bun/erc7730-typed-data.test.ts src/bun/erc7730-typed-rest.test.ts src/bun/typed-data-sign.test.ts src/bun/rest-eth-fee.test.ts __tests__/clearsign-card-truth.test.ts __tests__/safe-message-original.test.ts src/bun/erc7730-embedded.test.ts __tests__/test-servers-loopback.test.ts __tests__/multisig-off-regressions.test.ts __tests__/safe-core.test.ts __tests__/safe-vet.test.ts __tests__/safe-create.test.ts __tests__/addressbook-cosigner.test.ts __tests__/send-form-fee-usd.test.ts src/shared/fee-fiat.test.ts src/bun/txbuilder/utxo-dust.test.ts src/bun/relay-fees.test.ts src/bun/swap-gas-floor.test.ts __tests__/psbt-dialog-i18n.test.ts __tests__/activity-i18n.test.ts __tests__/addressbook-ens-label.test.ts __tests__/addressbook-tab-labels.test.ts __tests__/addressbook-zcash-unified.test.ts src/mainview/lib/addressbook-label.test.ts __tests__/approval-summary-review.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-nonce-swap.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-nonce-execute.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/release-sums.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/btc-psbt/multisig-feature-rest.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/definition-refusal-retry.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/definition-refusal-swap-approval.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/passkeys.test.ts src/bun/passkeys-manage.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pt-keepkey-gender.test.ts
	cd $(PROJECT_DIR) && bun test src/shared/utxoPreview.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/hive-onboarding.test.ts __tests__/hive-sponsor-conflict.test.ts
	cd $(PROJECT_DIR) && bun test src/shared/spamFilter.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/token-names.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/token-price-state.test.ts __tests__/token-price-state-ui.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/nfts.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/defi-mark-safe.test.ts
	cd $(PROJECT_DIR) && bun run monero:test && bun test __tests__/monero-preview-gates.test.ts src/shared/monero-asset.test.ts && bun test __tests__/monero-asset-ui.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/monero-pending.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/emulator-transport-abort.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/emulator-countdown.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pin-wait-guard.test.ts __tests__/pair-countdown-retry.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/support-report.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/support-dialog.test.tsx
	# Device-state slice 1: engine messages classified by identity, no replug advice during a PIN countdown,
	# a wipe scheduled for the replug is not "Wipe failed", and the product is KeepKey Desktop, never Vault.
	cd $(PROJECT_DIR) && bun test __tests__/usb-connection-error.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/device-error-copy.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pin-entry-deferred-wipe.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/product-name.test.ts
	# Device-state slice 2: bootloader mode shows what is installed (official, developer build, unrecognised, none).
	cd $(PROJECT_DIR) && bun test __tests__/bootloader-state.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/bootloader-mode-view.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/device-operation.test.ts __tests__/device-rpc.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/desktop-operation-cancellation.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/walletconnect-session.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-demand-unlock.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-health-privacy.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/window-approval-focus.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/device-access-error.test.ts __tests__/dashboard-device-errors.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/settings-pin-ownership.test.ts __tests__/emulator-pin-prompt.test.ts src/bun/emulator-window-lifecycle.test.ts src/bun/erc7730-safe.test.ts src/bun/erc7730-any-address.test.ts src/bun/safe-multisig.test.ts src/bun/swap-account-balances.test.ts src/bun/vault-addressbook.test.ts src/bun/vault-asset-account.test.ts src/bun/vault-import.test.ts src/bun/vault-portfolio.test.ts src/bun/vault-wallet-links.test.ts src/bun/report-btc-flow.test.ts __tests__/report-shared-export.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/defi-position-details.test.ts __tests__/retry-on-timeout.test.ts __tests__/swap-health.test.ts __tests__/swap-preflight.test.ts __tests__/swap-route-selection.test.ts __tests__/pioneer-evm.test.ts __tests__/relay-status.test.ts __tests__/zcash-privacy.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-classify.test.ts __tests__/swap-discovery.test.ts __tests__/swap-revert.test.ts __tests__/swap-risk.test.ts __tests__/swap-tracker-guards.test.ts __tests__/swap-warnings.test.ts src/shared/slippage.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-tracking-context.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-progress-polling.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-dialog-tracking.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-asset-loading.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/swap-dialog-device-wait.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-dialog-review.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-amount-precision.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/zcash-swap-memo.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-dialog-amount-precision.test.ts
	# KEEPKEY-294: amount entry while the price moves, and the shown/built/reviewed matrix
	cd $(PROJECT_DIR) && bun test __tests__/send-form-amount-price.test.ts __tests__/swap-dialog-amount-price.test.ts __tests__/amount-field-price.test.ts __tests__/staking-amount-price.test.ts __tests__/send-form-amount-matrix.test.ts
	# KEEPKEY-306: staking fields lock during a build; the review shows what was built
	cd $(PROJECT_DIR) && bun test __tests__/staking-lock-fields.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/amount-signed-units.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-recipient-guard.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-execution-service.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-ui-control.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-api-assets.test.ts __tests__/swap-quote-lease.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-rest-approval.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-amino-deposit-compat.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/rest-tx-build.test.ts __tests__/rest-tx-build-http.test.ts __tests__/rest-tx-build-solana.test.ts __tests__/rest-monero.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/bip32-account.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-utxo-sign-preapproval.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/rest-utxo-p2wsh.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/txbuilder/xrp.test.ts src/bun/legacy-app-cleanup.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-fees.test.ts __tests__/swap-server-capabilities.test.ts __tests__/swap-registration.test.ts __tests__/near-intents-status.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-deposit-build.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/near-refund-safety.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/receive-request.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/post-tx-balance.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-payouts-persist.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-history-corrupt-json.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/api-docs.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/ledger-csv.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-csv.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-duration.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/app-settings-loader.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-native-symbol.test.ts __tests__/swap-history-native-symbol.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-tracker-display.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-copy-i18n.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/activity-not-sent.test.ts __tests__/activity-not-sent-ui.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/thor-maya-history-fee.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/activity-receive-fee.test.ts
	cd $(PROJECT_DIR) && bun test src/mainview/lib/effective-balance.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/balance-tx-mark.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/balance-cache-policy.test.ts __tests__/balance-observation.test.ts __tests__/dashboard-balance-policy.test.ts __tests__/evm-autodiscovery-policy.test.ts __tests__/wallet-watch-cache-integration.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/dashboard-balance-ui.test.ts __tests__/audit-utxo-ui.test.ts __tests__/audit-utxo-address.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/asset-page-synced.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/asset-page-native-proof.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/app-view-only-locked.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/active-wallet-watch.test.ts __tests__/chain-backoff.test.ts __tests__/durable-wallet-monitor.test.ts __tests__/wallet-monitor-registry.test.ts __tests__/pioneer-event-capabilities.test.ts __tests__/event-stream-client.test.ts __tests__/pioneer-socket-client.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pioneer-server.test.ts __tests__/pioneer-server-switch.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/pioneer-client-transition-isolated.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/perf-telemetry-context.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-support-matrix.test.ts __tests__/swap-support-matrix-transition.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/portfolio-owner-confidence.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/activity-history-accounts.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/btc-saved-accounts.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/btc-history-accounts.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/btc-history-flow.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/btc-history-amounts.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/partial-history.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/selected-token-balance.test.ts __tests__/evm-owner-balance.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/evm-addresses-loading.test.ts __tests__/evm-stale-owner-row.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/macos-quit.test.ts __tests__/macos-menu-roles.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/solana-usdc-retain.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/activity-token-transfers.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/token-change-rescan.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/asset-page-loading.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-form-requests.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/send-form-safety.test.ts
	cd $(PROJECT_DIR) && bun test src/bun/single-flight.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/activity-fee-usd.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/device-signing-wait.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/lock-controls.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/device-state-resync.test.tsx
	cd $(PROJECT_DIR) && bun test __tests__/route-map.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/eth-device-screens.test.ts __tests__/preflight-css-classes.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-dialog-preflight.test.ts __tests__/asset-picker-stable.test.ts __tests__/bsc-known-asset.test.ts __tests__/asset-icon-round.test.ts __tests__/picker-row-subtitle.test.ts __tests__/token-rename-visibility.test.ts __tests__/asset-header-fiat.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/swap-network-identity.test.ts
	cd $(PROJECT_DIR) && bun test __tests__/single-instance.test.ts __tests__/emulator-build-unavailable.test.ts __tests__/emulator-session.test.ts __tests__/emulator-selection-ui.test.ts
	cd modules/hdwallet && bun test packages/hdwallet-keepkey/src/multisig.test.ts packages/hdwallet-keepkey/src/transport-timeout.test.ts
	$(MAKE) clearsign-worker-test
	cd $(PROJECT_DIR) && bun test src/mainview/components/ClearSignReportCard.provenance.test.tsx
	cd $(PROJECT_DIR) && bun src/bun/btc-backend/core.test.ts
	# Script-style suites (own runner + process.exit — must NOT join the `bun test`
	# list above, where the exit would cut the run short). cosmos.test.ts was green
	# but unwired, so its 10 assertions had never guarded a release.
	cd $(PROJECT_DIR) && bun src/bun/txbuilder/cosmos.test.ts
	cd $(PROJECT_DIR) && bun src/shared/flags.test.ts
	# Pairing prompt: warnings follow the observed Origin, not the app's URL claim.
	cd $(PROJECT_DIR) && bun test __tests__/pairing-approval-ui.test.ts
	# MCP OAuth sign-in and durable pairings: PKCE, single-use codes, redirects, Origin refusal, no expiry, 409 at the cap.
	cd $(PROJECT_DIR) && bun test __tests__/mcp-oauth.test.ts __tests__/pairing-durability.test.ts __tests__/mcp-setup-docs.test.ts

test-integration: test-rest

test-rest:
	cd $(PROJECT_DIR) && bun test __tests__/rest-api.test.ts

# Proves every REST sign route is gated by the Vault overlay (deterministic
# empty-probe differential). Set RUN_LIVE_SIGN=1 to also drive a real
# /tron/sign-message signature through the overlay (needs a device press).
test-sign-gating:
	cd $(PROJECT_DIR) && bun test __tests__/rest-sign-gating.test.ts

# --- keepkey-sdk device suites ---
# Drives the REST SDK against a REAL device via the running vault on :1646.
# No blockchain and no Pioneer: the signing suites use committed fixtures, so
# every suite except tests/chain/* works offline. Expect device confirmations.
#   make test-sdk                 # everything except recovery/*
#   make test-sdk filter=evm      # only suites whose path contains "evm"
#   make test-sdk class=real-world,must-warn   # only suites of those classes (tests/review/suites.json)
# recovery/* WIPES the device: it runs only with KEEPKEY_ALLOW_WIPE=1.
filter =
class =
test-sdk:
	@curl -sf -m 3 http://localhost:1646/api/health >/dev/null || \
		(echo "ERROR: vault REST not answering on :1646. Start the vault first."; exit 1)
	cd projects/keepkey-sdk && (test -d node_modules || npm ci --ignore-scripts --silent) && npm run build --silent && KEEPKEY_SUITE_CLASS=$(class) node tests/run-all.js $(filter)

test-emu:
	@test -f $(HOME)/.keepkey/emulator/libkkemu.dylib || \
		(echo "ERROR: emulator not installed. Run: make build-emulator"; exit 1)
	@# One bun process per file: suites replace modules (13 mocks
	@# emulator-keychain), and a mock in one file must not leak into the next.
	@cd $(PROJECT_DIR) && failed=""; \
	for f in tests/emulator/*.test.ts; do \
		echo "=== $$f"; bun test "$$f" || failed="$$failed $$f"; \
	done; \
	if [ -n "$$failed" ]; then echo "FAILED:$$failed"; exit 1; fi

# ERC-7730 replay (tests/emulator/09-erc7730.test.ts): hdwallet against a STOCK
# 7.16.0 debug dylib, signing every fixture of the test-signed rig catalog with
# and without its definition. Blank in-memory flash only. libkkemu reads
# KK_CLEARSIGN_TEST_ROOT with C getenv() in kkemu_init, and bun's process.env
# never reaches getenv, so the root is exported here before bun starts.
#   make test-emu-erc7730 ERC7730_LIMIT=5 ERC7730_FILTER=uniswap ERC7730_SHARD=0/4 ERC7730_REPORT=/path/report.json
# ERC7730_MODE=desktop runs the calldata fixtures through Desktop's resolver and
# sign step against a local stand-in for the ClearSign worker.
ERC7730_EMU_DYLIB ?= $(HOME)/keepkey-toolchain/emu-v7.16.0-prodroot-arm64/lib/libkkemu.dylib
ERC7730_FIXTURE ?= $(HOME)/keepkey-audit-rigs/issuer/batch2/erc7730/test-signed/erc7730-replay-fixture.json
test-emu-erc7730:
	@test -f "$(ERC7730_EMU_DYLIB)" || (echo "ERROR: stock 7.16 dylib not found: $(ERC7730_EMU_DYLIB)"; exit 1)
	@test -f "$(ERC7730_FIXTURE)" || (echo "ERROR: ERC-7730 fixture not found: $(ERC7730_FIXTURE)"; exit 1)
	cd $(PROJECT_DIR) && \
	root=$$(F="$(ERC7730_FIXTURE)" bun -e 'console.log(require(process.env.F).testRootPubkey)') && \
	echo "$$root" | grep -Eq '^0[23][0-9a-f]{64}$$' && \
	KK_EMU_DYLIB="$(ERC7730_EMU_DYLIB)" KK_CLEARSIGN_TEST_ROOT="$$root" KK_ERC7730_FIXTURE="$(ERC7730_FIXTURE)" \
	KK_ERC7730_LIMIT="$(ERC7730_LIMIT)" KK_ERC7730_FILTER="$(ERC7730_FILTER)" KK_ERC7730_SHARD="$(or $(ERC7730_SHARD),0/1)" KK_ERC7730_REPORT="$(ERC7730_REPORT)" \
	KK_ERC7730_MODE="$(ERC7730_MODE)" \
	bun test --timeout 300000 tests/emulator/09-erc7730.test.ts

# ERC-7730 embedded calls on a 7.17 emulator (tests/emulator/10-erc7730-embedded.test.ts):
# Desktop's own path against a kkemu you started over UDP with the fixture's
# test root (KEEPKEY_UDP_PORT=<port> KK_CLEARSIGN_TEST_ROOT=<testRootPubkey> kkemu).
#   make test-emu-erc7730-717 ERC7730_717_PORT=21744 ERC7730_717_FIXTURE=/path/fixture.json
test-emu-erc7730-717:
	@test -n "$(ERC7730_717_PORT)" && test -f "$(ERC7730_717_FIXTURE)" || (echo "ERROR: set ERC7730_717_PORT and ERC7730_717_FIXTURE"; exit 1)
	cd $(PROJECT_DIR) && KK_EMU_UDP_PORT="$(ERC7730_717_PORT)" KK_ERC7730_717_FIXTURE="$(ERC7730_717_FIXTURE)" \
	bun test --timeout 300000 tests/emulator/10-erc7730-embedded.test.ts

# Typed-data ERC-7730 on a 7.17 kkemu over UDP only, never USB
# (tests/emulator/11-erc7730-typed-717.test.ts). Start kkemu from an empty
# directory first: KEEPKEY_UDP_PORT=<port> KK_CLEARSIGN_TEST_ROOT=<fixture's test root> kkemu,
# then pass the same root, which Desktop must trust for the TEST catalog:
#   make test-emu-erc7730-typed KK_EMU_UDP_PORT=13744 KK_CLEARSIGN_TEST_ROOT=<root> ERC7730_TYPED_FIXTURE=<signed-catalog-4-TEST.json>
ERC7730_TYPED_FIXTURE ?= $(HOME)/keepkey-audit-rigs/issuer/batch4/emu-dryrun/signed-catalog-4-TEST.json
test-emu-erc7730-typed:
	@test -n "$(KK_EMU_UDP_PORT)" || (echo "ERROR: set KK_EMU_UDP_PORT to the kkemu main UDP port"; exit 1)
	@echo "$(KK_CLEARSIGN_TEST_ROOT)" | grep -Eq '^0[23][0-9a-f]{64}$$' || (echo "ERROR: set KK_CLEARSIGN_TEST_ROOT to the test root kkemu was started with"; exit 1)
	@test -f "$(ERC7730_TYPED_FIXTURE)" || (echo "ERROR: ERC-7730 fixture not found: $(ERC7730_TYPED_FIXTURE)"; exit 1)
	cd $(PROJECT_DIR) && KK_FORCE_UDP=1 KK_EMU_UDP_PORT="$(KK_EMU_UDP_PORT)" KK_CLEARSIGN_TEST_ROOT="$(KK_CLEARSIGN_TEST_ROOT)" KK_ERC7730_TYPED_FIXTURE="$(ERC7730_TYPED_FIXTURE)" \
	bun test --timeout 300000 tests/emulator/11-erc7730-typed-717.test.ts

# Desktop's Solana lookup accounts (7.17+) against a FRESH kkemu on a UDP port,
# never USB: KEEPKEY_UDP_PORT=31720 kkemu, then
#   make test-emu-solana-lut KK_EMU_UDP_PORT=31720
test-emu-solana-lut:
	@test -n "$(KK_EMU_UDP_PORT)" || (echo "ERROR: set KK_EMU_UDP_PORT to a running kkemu's main UDP port"; exit 1)
	cd $(PROJECT_DIR) && KK_FORCE_UDP=1 KK_EMU_UDP_PORT=$(KK_EMU_UDP_PORT) bun test --timeout 300000 tests/emulator/10-solana-host-lut.test.ts

# PIN setup and the PIN prompt (wrong PIN, cancel, wallet switch, stop, quit, host
# traffic in the wait, PIN + passphrase) against a firmware library. Flashes are
# in-memory: nothing under ~/.keepkey is read or written. One process per file:
# each replaces different modules.
test-emu-pin:
	@test -f "$(KK_EMU_DYLIB)" || (echo "ERROR: set KK_EMU_DYLIB to the libkkemu.dylib under test"; exit 1)
	cd $(PROJECT_DIR) && KK_EMU_DYLIB="$(KK_EMU_DYLIB)" bun test tests/emulator/12-pin-setup.test.ts
	cd $(PROJECT_DIR) && KK_EMU_DYLIB="$(KK_EMU_DYLIB)" bun test tests/emulator/13-pin-prompt-traffic.test.ts

# Standalone, release-tagged 7.14.2 debug-link executable. Uses fresh temporary flash.
test-emu-device-state-7142:
	@test -x "$(KKEMU_7142)" || (echo "Set KKEMU_7142 to the v7.14.2 kkemu executable"; exit 1)
	cd $(PROJECT_DIR) && KKEMU_7142="$(abspath $(KKEMU_7142))" bun test tests/emulator/15-device-state-7142.test.ts

# --- Emulator (developer feature) ---
# Build the native emulator from the firmware submodule on the current
# checkout. Two DIFFERENT artifacts come out of this target — keep them
# straight:
#
#   1. libkkemu.dylib  — the in-process FFI library THE VAULT LOADS via
#      bun:ffi. Ring buffers (no sockets), caller-driven kkemu_poll, OLED
#      capture ring for the live screen preview. Installed at
#      ~/.keepkey/emulator/libkkemu.dylib.  ← this is the "vault emulator".
#
#   2. kkemu  — the STANDALONE UDP binary (:11044/:11045). This is the
#      transport the firmware CI uses (python-keepkey UDP tests + OLED
#      screenshot regression). The vault NEVER talks to it; it's here only
#      so `make test-emu-python` can run the same checks locally.
#
# Same firmware source, two transports. The Windows port (below) only needs
# artifact #1 — see `make build-emulator-windows`.
#
# No channels — devs bring their own firmware checkout. Switch revs by
# checking out the target ref in modules/keepkey-firmware before running.

EMU_FW_DIR := modules/keepkey-firmware
EMU_BUILD_DIR := $(EMU_FW_DIR)/build-emu
EMU_INSTALL_DIR := $(HOME)/.keepkey/emulator
# Vault's developer emulator must carry the ClearSign root the firmware
# compiles in. A rootless build is deliberately fail-closed, but it cannot
# exercise certified flows and otherwise looks healthy until the first
# certificate reaches the device.
EMU_CLEARSIGN_ALPHA_ROOT ?= ON
# Checked in the built library (7.16 compiles the root in with no CMake flag).
# Since 7.16 that is the production root (firmware clearsign_root.c; Desktop
# PRODUCTION_ROOT_PUBLIC_KEY); the alpha root 02de9231... is gone from it.
CLEARSIGN_ROOT_PUBKEY := 027c1fde75db6c36393e095e0dc5ab9a5bcf1ae9eb92b5d36e212a2bf7f8a6e321

build-emulator:
	@echo "=== Building emulator from current $(EMU_FW_DIR) checkout ==="
	@cd $(EMU_FW_DIR) && git rev-parse HEAD | xargs -I{} echo "    Source SHA: {}"
	cd $(EMU_FW_DIR) && git submodule update --init --recursive
	rm -rf $(EMU_BUILD_DIR)
	mkdir -p $(EMU_BUILD_DIR)
	@# KK_DEBUG_LINK=ON: required for the dylib FFI path (DebugLinkDecision parsing).
	@# KK_BUILD_DYLIB=ON: produces libkkemu.dylib alongside standalone kkemu.
	@# Toolchain: nanopb 0.3.9.4 + protoc-gen-nanopb live in pyenv 3.10.15;
	@# protoc is pinned to 3.21.x (from the .toolchain cache if present, else
	@# whatever is on PATH). cmake MUST get NANOPB_DIR — without it it falls
	@# back to a bogus /root/nanopb default and proto-gen fails.
	@# The plugin is pip's protoc-gen-nanopb entry point, which imports the
	@# generator as a package. Left to itself, cmake finds the wheel's
	@# $NANOPB_DIR/generator/protoc-gen-nanopb shell script first; that runs
	@# nanopb_generator.py as a plain script, and its `from .proto import`
	@# fails with "attempted relative import with no known parent package".
	cd $(EMU_BUILD_DIR) && \
		PYBIN="$(HOME)/.pyenv/versions/3.10.15/bin"; \
		test -x "$$PYBIN/python" || { echo "ERROR: pyenv 3.10.15 required (pyenv install 3.10.15 + pip install nanopb==0.3.9.4.post3)"; exit 1; }; \
		NANOPB_DIR="$$($$PYBIN/python -c 'import os,nanopb;print(os.path.dirname(nanopb.__file__))')"; \
		PINNED="$(EMU_INSTALL_DIR)/.toolchain/protoc-21.12/bin"; \
		if [ -x "$$PINNED/protoc" ]; then export PATH="$$PINNED:$$PYBIN:$$NANOPB_DIR/generator:$$PATH"; \
		else export PATH="$$PYBIN:$$NANOPB_DIR/generator:$$PATH"; fi; \
		cmake .. -DKK_EMULATOR=ON -DKK_DEBUG_LINK=ON -DKK_BUILD_DYLIB=ON \
			-DKK_CLEARSIGN_ALPHA_ROOT=$(EMU_CLEARSIGN_ALPHA_ROOT) \
			-DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
			-DNANOPB_DIR="$$NANOPB_DIR" \
			-DPROTOC_GEN_NANOPB_EXECUTABLE="$$PYBIN/protoc-gen-nanopb" \
			-DCMAKE_C_FLAGS="-DPB_NO_PACKED_STRUCTS=1" \
			-DCMAKE_CXX_FLAGS="-DPB_NO_PACKED_STRUCTS=1" && \
		make -j$$(sysctl -n hw.ncpu) kkemu kkemulator_dylib
	mkdir -p $(EMU_INSTALL_DIR)
	@if [ -f $(EMU_BUILD_DIR)/lib/libkkemu.dylib ]; then \
		if [ "$(EMU_CLEARSIGN_ALPHA_ROOT)" = "ON" ]; then \
			xxd -p $(EMU_BUILD_DIR)/lib/libkkemu.dylib | tr -d '\n' | grep -q $(CLEARSIGN_ROOT_PUBKEY) || \
				{ echo "ERROR: emulator does not contain the ClearSign root"; exit 1; }; \
		fi; \
		cp $(EMU_BUILD_DIR)/lib/libkkemu.dylib $(EMU_INSTALL_DIR)/libkkemu.dylib; \
		codesign --force --sign - $(EMU_INSTALL_DIR)/libkkemu.dylib; \
		echo "    Dylib:  $(EMU_INSTALL_DIR)/libkkemu.dylib (ad-hoc signed)"; \
	else \
		echo "ERROR: libkkemu.dylib missing from build output"; exit 1; \
	fi
	cp $(EMU_BUILD_DIR)/bin/kkemu $(EMU_INSTALL_DIR)/kkemu
	chmod +x $(EMU_INSTALL_DIR)/kkemu
	@echo "    Binary: $(EMU_INSTALL_DIR)/kkemu"
	@echo "=== Emulator installed ==="

# Cross-compile the Windows emulator DLL (libkkemu.dll) from THIS macOS/Linux
# host using MinGW-w64 — no Windows runner needed. Produces artifact #1 above
# (the vault FFI library) as a .dll instead of a .dylib; does NOT build the
# standalone UDP `kkemu` binary (gated out on Windows). Requires mingw-w64:
#   macOS: brew install mingw-w64   |   Linux: apt-get install mingw-w64
build-emulator-windows:
	bash scripts/build-emulator-windows.sh

# Bundled libraries always come from one qualified fork-alpha source snapshot.
build-emulator-macos-release:
	bash scripts/build-emulator-macos-release.sh

build-emulator-release:
	bash scripts/build-alpha-emulator.sh

stage-pinned-emulator:
	node scripts/stage-pinned-emulator.mjs

refresh-alpha-emulator:
	node scripts/refresh-alpha-emulator.mjs

.PHONY: stage-pinned-emulator refresh-alpha-emulator

# Run python-keepkey consistency tests against the locally-built kkemu binary.
test-emu-python:
	@test -x $(EMU_INSTALL_DIR)/kkemu || \
		(echo "ERROR: kkemu not found at $(EMU_INSTALL_DIR)/kkemu. Run: make build-emulator"; exit 1)
	@echo "Starting kkemu (UDP 11044/11045)..."
	@$(EMU_INSTALL_DIR)/kkemu & KKPID=$$!; \
	sleep 1; \
	echo "Running python-keepkey tests..."; \
	cd modules/keepkey-firmware/deps/python-keepkey/tests && \
	KK_FORCE_UDP=1 \
	PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION=python \
	python3 -m pytest \
		test_basic.py \
		test_msg_getaddress.py \
		test_msg_ethereum_getaddress.py \
		test_msg_ethereum_signtx_xfer.py \
		test_msg_ethereum_erc20_approve.py \
		test_msg_cosmos_getaddress.py \
		test_msg_ethereum_message.py \
		-v 2>&1; \
	EXIT=$$?; \
	kill $$KKPID 2>/dev/null; \
	exit $$EXIT

clean-emulator:
	rm -rf $(EMU_BUILD_DIR)
	rm -f $(EMU_INSTALL_DIR)/libkkemu.dylib $(EMU_INSTALL_DIR)/kkemu

clean: modules-clean
	cd $(PROJECT_DIR) && rm -rf dist node_modules build _build artifacts

# Yarn and Bun don't check their shared caches again, so the packages for a release come from empty ones.
.PHONY: release-install
release-install build-signed: export YARN_CACHE_FOLDER := $(abspath $(STAMP_DIR))/cache/yarn
release-install build-signed: export BUN_INSTALL_CACHE_DIR := $(abspath $(STAMP_DIR))/cache/bun
release-install: install

# What gets signed must be what was audited: no local changes, no old installs, no other Bun.
.PHONY: release-inputs
release-inputs:
	@test -z "$$(git status --porcelain)" || { echo "ERROR: commit or remove these changes first:"; git status --short; exit 1; }
	@old=$$(find $(STAMP_DIR) -name '*.stamp' ! -newer "$$(git rev-parse --git-path logs/HEAD)" 2>/dev/null); \
		test -z "$$old" || { echo "ERROR: installs or builds here are older than this checkout. Use a new clone, or run make clean."; exit 1; }
	@test -d $(STAMP_DIR)/cache/yarn -a -d $(STAMP_DIR)/cache/bun || { echo "ERROR: install the packages with make release-install, in a new clone."; exit 1; }
	@bun=$$(sed -n "s/^  BUN_VERSION: '\(.*\)'/\1/p" .github/workflows/build.yml); \
		test "$$(bun --version)" = "$$bun" || { echo "ERROR: release builds use Bun $$bun like CI. This shell has $$(bun --version)."; exit 1; }
	@bun=$$(sed -n "s/^  PACKAGED_BUN_VERSION: '\(.*\)'/\1/p" .github/workflows/build.yml); \
		test "$$("$${MONERO_BUILD_BUN:-bun}" --version)" = "$$bun" || { echo "ERROR: set MONERO_BUILD_BUN to Bun $$bun."; exit 1; }

# The Intel app from the successful build run of exactly this commit.
.PHONY: ci-x64-app compare-release
CI_X64_DIR = artifacts/release/ci-x64-$(shell git rev-parse HEAD)
CI_X64_APP = $(CI_X64_DIR)/stable-macos-x64-keepkey-vault.app.tar.zst
ci-x64-app:
	@test -f $(CI_X64_APP) || { sha=$$(git rev-parse HEAD); \
		run=$$(gh run list --repo $(GITHUB_REPO) --workflow build.yml --commit $$sha --event push --status success --limit 1 --json databaseId --jq '.[0].databaseId'); \
		test -n "$$run" || { echo "ERROR: GitHub has no successful build of this commit"; exit 1; }; \
		gh run download $$run --repo $(GITHUB_REPO) --name keepkey-vault-macos-x64-$$sha --dir $(CI_X64_DIR); }

# For a person to read before the owner approves the commit: changes to the build itself and to the
# packages since the published app. An ordinary release shows a handful of files.
.PHONY: release-diff
release-diff:
	@prev=$${PREV:-$$(gh release view --repo $(GITHUB_REPO) --json tagName --jq .tagName)}; \
	git --no-pager diff --submodule=log $$prev HEAD -- scripts Makefile .github modules $(PROJECT_DIR)/scripts '*.config.ts' \
		'*package.json' '*.sh' '*.ps1' '*.bat' '*.iss' '*.plist' '*.rs' '*.toml' '*.npmrc' '*.yarnrc*' .gitmodules .husky .claude .cursor .vscode .mcp.json

# Run after build-signed and before any upload. The list needs a reason for every line. The second
# comparison fails by itself when this Mac and GitHub did not build the same code.
compare-release: ci-x64-app
	@prev=$${PREV:-$$(gh release view --repo $(GITHUB_REPO) --json tagName --jq .tagName)}; app=stable-macos-arm64-keepkey-vault.app.tar.zst; \
	test -f artifacts/release/$$prev/$$app || gh release download $$prev --repo $(GITHUB_REPO) --pattern $$app --dir artifacts/release/$$prev || exit 1; \
	echo "=== Changed since $$prev"; \
	python3 -I -S scripts/compare_release.py artifacts/release/$$prev/$$app $(PROJECT_DIR)/artifacts/$$app --report artifacts/release/changes-since-$$prev.json || exit 1; \
	echo "=== GitHub's Intel build and this Mac's build"; \
	python3 -I -S scripts/compare_release.py --same-code $(CI_X64_APP) $(PROJECT_DIR)/artifacts/$$app

# Only after the owner said so. A pre-release, never Latest. DRY_RUN=1 checks without publishing.
.PHONY: publish-release
publish-release: audit-npm
	scripts/publish-release.sh $(VERSION) $(GITHUB_REPO) $(PROJECT_DIR)/artifacts

# --- Audit & SBOM ---

.PHONY: audit-npm audit-npm-release audit-npm-build audit-npm-installed test-audit-npm

# No package manager is needed to run the audit. See docs/npm-malware-audit.md.
audit-npm:
	$(NPM_AUDIT)

test-audit-npm:
	python3 -I -S scripts/test_audit_npm.py
	python3 -I -S scripts/test_compare_release.py
	python3 -I -S scripts/test_publish_release.py

# Only a build may initialize gitlinks. A stand-alone audit or signing handoff
# must verify the operator's existing checkout without updating it.
.PHONY: audit-npm-heads
audit-npm-heads:
	git fetch --quiet --prune --no-tags --no-recurse-submodules https://github.com/keepkey/keepkey-vault.git '+refs/heads/*:refs/remotes/audit-upstream/*'
	git fetch --quiet --prune --no-tags --no-recurse-submodules https://github.com/BitHighlander/keepkey-vault.git '+refs/heads/*:refs/remotes/audit-fork/*'

audit-npm-build: submodules
audit-npm-build audit-npm-release: test-audit-npm audit-npm-heads
	$(NPM_AUDIT) --branches --archives --report release

audit-npm-installed:
	$(NPM_AUDIT) --installed --report installed

audit:
	cd $(PROJECT_DIR) && bun scripts/audit-deps.ts

# Pull newly-catalogued pioneer-discovery assets into the bundled catalog.
sync-asset-data:
	cd $(PROJECT_DIR) && bun scripts/sync-asset-data.ts

# --- Code Signing ---

sign-check:
	@echo "Checking signing environment..."
	@test -n "$$ELECTROBUN_DEVELOPER_ID" || (echo "ERROR: ELECTROBUN_DEVELOPER_ID not set" && exit 1)
	@test -n "$$ELECTROBUN_TEAMID" || (echo "ERROR: ELECTROBUN_TEAMID not set" && exit 1)
	@test -n "$$ELECTROBUN_APPLEID" || (echo "ERROR: ELECTROBUN_APPLEID not set" && exit 1)
	@test -n "$$ELECTROBUN_APPLEIDPASS" || (echo "ERROR: ELECTROBUN_APPLEIDPASS not set" && exit 1)
	@echo "All signing env vars present."
	@echo "  DEVELOPER_ID: $$ELECTROBUN_DEVELOPER_ID"
	@echo "  TEAM_ID:      $$ELECTROBUN_TEAMID"
	@echo "  APPLE_ID:     $$ELECTROBUN_APPLEID"
	@security find-identity -v -p codesigning | grep "$$ELECTROBUN_DEVELOPER_ID" || \
		(echo "ERROR: Developer ID signing identity not found in the active keychains" && exit 1)

# Ask Apple's notary service whether these credentials can notarize, in a few
# seconds, before a signed build spends ~15 minutes reaching notarization.
# HTTP 403 "required agreement is missing or has expired" means the team's
# Account Holder must accept the updated agreement at
# https://developer.apple.com/account (team selected top right), then rerun.
notary-check: sign-check
	@echo "Checking Apple notary service..."
	@out=$$(xcrun notarytool history --apple-id "$$ELECTROBUN_APPLEID" --password "$$ELECTROBUN_APPLEIDPASS" \
		--team-id "$$ELECTROBUN_TEAMID" 2>&1) && echo "Notary service accepts these credentials." || \
		{ echo "$$out" | grep -v '^\s*$$' | tail -3; \
		  echo "ERROR: Apple notary refused. If it says an agreement is missing or expired, the Account Holder"; \
		  echo "       must accept it at https://developer.apple.com/account (team $$ELECTROBUN_TEAMID), then rerun."; \
		  exit 1; }

verify:
	@APP=$$(find $(PROJECT_DIR)/_build -name "*.app" -maxdepth 2 | head -1); \
	if [ -z "$$APP" ]; then echo "No .app bundle found in _build/"; exit 1; fi; \
	echo "Verifying: $$APP"; \
	echo "--- codesign ---"; \
	codesign --verify --deep --strict "$$APP" && echo "codesign: PASS" || echo "codesign: FAIL"; \
	echo "--- spctl (Gatekeeper) ---"; \
	spctl --assess --type exec "$$APP" && echo "spctl: PASS" || echo "spctl: FAIL"; \
	echo "--- entitlements ---"; \
	codesign -d --entitlements :- "$$APP" 2>/dev/null || echo "(no entitlements found)"

# --- Publishing ---

GITHUB_REPO ?= keepkey/keepkey-vault
# Auto-update files of the local (arm64) build, exactly as Hutch named them.
MACOS_UPDATE_FILES = $(addprefix $(PROJECT_DIR)/artifacts/stable-macos-$(ELECTROBUN_ARCH)-,keepkey-vault.app.tar.zst update.json update-v2.json)

publish:
	@echo "Artifacts:"
	@ls -lh $(PROJECT_DIR)/artifacts/$(DMG_NAME) 2>/dev/null || echo "No DMG found. Run 'make build-signed' first."

# Uploads replace assets (--clobber), so they only ever go into a draft release.
# A published release keeps the bytes (and SHA256SUMS) users already have.
REQUIRE_DRAFT = @test "$$(gh release view v$(VERSION) --repo $(GITHUB_REPO) --json isDraft --jq .isDraft 2>/dev/null)" = true || \
	{ echo "ERROR: no draft release v$(VERSION) on $(GITHUB_REPO) (missing, or already published)."; \
	  echo "Push to a release/* branch or v* tag for CI to create the draft, or run 'make release'."; exit 1; }

# Upload signed macOS DMG to existing CI-created draft release
upload-dmg: audit-npm sign-check
	@echo "Uploading signed DMG to draft release v$(VERSION)..."
	@test -f $(PROJECT_DIR)/artifacts/$(DMG_NAME) || (echo "ERROR: DMG not found. Run 'make build-signed' first." && exit 1)
	@echo "Checking for existing draft release v$(VERSION)..."
	$(REQUIRE_DRAFT)
	@# Nothing is uploaded until all of it checks out: the archive and both
	@# manifests agree (update-v2.json pins the tar bytes), and the DMG is
	@# notarized, stapled and carries the same app as the archive.
	cd $(PROJECT_DIR) && bun scripts/verify-release-bundle.ts stable --signed
	./scripts/verify-macos-dmg.sh $(PROJECT_DIR)/artifacts/$(DMG_NAME) $(PROJECT_DIR)/artifacts/stable-macos-$(ELECTROBUN_ARCH)-keepkey-vault.app.tar.zst
	gh release upload v$(VERSION) \
		--repo $(GITHUB_REPO) \
		--clobber \
		$(PROJECT_DIR)/artifacts/$(DMG_NAME)
	gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber $(MACOS_UPDATE_FILES)
	@echo "DMG uploaded to https://github.com/$(GITHUB_REPO)/releases/tag/v$(VERSION)"

# Full release: build signed + create new GitHub release (if CI hasn't already)
release: sign-check build-signed
	@echo "Creating GitHub release v$(VERSION)..."
	@test -f $(PROJECT_DIR)/artifacts/$(DMG_NAME) || (echo "ERROR: DMG not found: $(DMG_NAME)" && exit 1)
	gh release create v$(VERSION) \
		--repo $(GITHUB_REPO) \
		--title "KeepKey Desktop v$(VERSION)" \
		--draft \
		--generate-notes \
		$(PROJECT_DIR)/artifacts/$(DMG_NAME) \
		$(MACOS_UPDATE_FILES)
	@echo "Draft release v$(VERSION) created in $(GITHUB_REPO)"

# Sign CI-built macOS artifacts and upload to draft release.
# Downloads both arm64 and x64 tar.zst from CI, signs all binaries,
# re-packs signed tar.zst (auto-update), creates DMGs, notarizes, and uploads.
# Requires: draft release v$(VERSION) created by CI (push to release/* or v* tag).
# Usage: make sign-release
#
# NOTE: For arm64, prefer `make build-signed` (builds from source locally).
# CI-built arm64 artifacts may fail notarization because the binaries were
# built on a different machine. Use `make sign-release-intel` for x64 only.
sign-release: audit-npm-release notary-check
	@echo "=== Signing macOS release v$(VERSION) ==="
	@# Verify draft release exists before doing any work
	$(REQUIRE_DRAFT)
	@# Clean stale artifacts from previous runs to prevent uploading old files
	@rm -f $(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-*.dmg
	@rm -f $(PROJECT_DIR)/artifacts/stable-macos-*-keepkey-vault.app.tar.zst
	@rm -f $(PROJECT_DIR)/artifacts/stable-macos-*-update.json $(PROJECT_DIR)/artifacts/stable-macos-*-update-v2.json
	@mkdir -p $(PROJECT_DIR)/artifacts/ci-arm64 $(PROJECT_DIR)/artifacts/ci-x64
	@echo "Downloading CI-built macOS artifacts..."
	@gh release download v$(VERSION) --repo $(GITHUB_REPO) \
		--pattern "stable-macos-arm64-keepkey-vault.app.tar.zst" \
		--dir $(PROJECT_DIR)/artifacts/ci-arm64 --clobber 2>/dev/null && \
		echo "  Downloaded arm64 artifact" || echo "  No arm64 artifact found"
	@gh release download v$(VERSION) --repo $(GITHUB_REPO) \
		--pattern "stable-macos-x64-keepkey-vault.app.tar.zst" \
		--dir $(PROJECT_DIR)/artifacts/ci-x64 --clobber 2>/dev/null && \
		echo "  Downloaded x64 artifact" || echo "  No x64 artifact found"
	@# Fail if neither artifact was found
	@if [ ! -f $(PROJECT_DIR)/artifacts/ci-arm64/stable-macos-arm64-keepkey-vault.app.tar.zst ] && \
	    [ ! -f $(PROJECT_DIR)/artifacts/ci-x64/stable-macos-x64-keepkey-vault.app.tar.zst ]; then \
		echo ""; \
		echo "ERROR: No CI macOS artifacts found on release v$(VERSION)."; \
		echo "Ensure CI has completed and uploaded artifacts before running sign-release."; \
		rm -rf $(PROJECT_DIR)/artifacts/ci-arm64 $(PROJECT_DIR)/artifacts/ci-x64; \
		exit 1; \
	fi
	@echo ""
	@# Process arm64
	@if [ -f $(PROJECT_DIR)/artifacts/ci-arm64/stable-macos-arm64-keepkey-vault.app.tar.zst ]; then \
		echo "--- Signing arm64 artifact ---"; \
		$(MAKE) -f "$(RELEASE_TOOLING_MAKEFILE)" _sign-one-dmg \
			RELEASE_TOOLING_MAKEFILE="$(RELEASE_TOOLING_MAKEFILE)" MACOS_UPDATE_MANIFEST_SCRIPT="$(MACOS_UPDATE_MANIFEST_SCRIPT)" \
			_SRC_TAR="$$(pwd)/$(PROJECT_DIR)/artifacts/ci-arm64/stable-macos-arm64-keepkey-vault.app.tar.zst" \
			_DMG_ARCH=arm64; \
	fi
	@# Process x64
	@if [ -f $(PROJECT_DIR)/artifacts/ci-x64/stable-macos-x64-keepkey-vault.app.tar.zst ]; then \
		echo "--- Signing x86_64 artifact ---"; \
		$(MAKE) -f "$(RELEASE_TOOLING_MAKEFILE)" _sign-one-dmg \
			RELEASE_TOOLING_MAKEFILE="$(RELEASE_TOOLING_MAKEFILE)" MACOS_UPDATE_MANIFEST_SCRIPT="$(MACOS_UPDATE_MANIFEST_SCRIPT)" \
			_SRC_TAR="$$(pwd)/$(PROJECT_DIR)/artifacts/ci-x64/stable-macos-x64-keepkey-vault.app.tar.zst" \
			_DMG_ARCH=x86_64; \
	fi
	@echo ""
	@# Verify at least one DMG was produced in this run
	@PRODUCED=0; \
	for DMG in $(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-*.dmg; do \
		[ -f "$$DMG" ] && PRODUCED=1; \
	done; \
	if [ "$$PRODUCED" = "0" ]; then \
		echo "ERROR: No DMGs were produced — signing may have failed."; \
		rm -rf $(PROJECT_DIR)/artifacts/ci-arm64 $(PROJECT_DIR)/artifacts/ci-x64; \
		exit 1; \
	fi
	@echo "=== Uploading signed artifacts ==="
	$(REQUIRE_DRAFT)
	@set -e; for DMG in $(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-*.dmg; do \
		[ -f "$$DMG" ] || continue; \
		echo "  Uploading $$(basename $$DMG)..."; \
		gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber "$$DMG"; \
	done
	@set -e; for TAR in $(PROJECT_DIR)/artifacts/stable-macos-*-keepkey-vault.app.tar.zst; do \
		[ -f "$$TAR" ] || continue; \
		echo "  Uploading $$(basename $$TAR) (signed auto-update payload)..."; \
		gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber "$$TAR" \
			"$${TAR%-keepkey-vault.app.tar.zst}-update.json" "$${TAR%-keepkey-vault.app.tar.zst}-update-v2.json"; \
	done
	@echo ""
	@echo "=== Release v$(VERSION) signed and uploaded ==="
	@echo "https://github.com/$(GITHUB_REPO)/releases/tag/v$(VERSION)"
	@# Cleanup CI temp dirs
	@rm -rf $(PROJECT_DIR)/artifacts/ci-arm64 $(PROJECT_DIR)/artifacts/ci-x64

# Sign Intel (x86_64) macOS release artifact from CI.
# For arm64, use `make build-signed` instead — local builds notarize reliably.
# Usage: make sign-release-intel
sign-release-intel: audit-npm-release notary-check
	@echo "=== Signing macOS Intel release v$(VERSION) ==="
	$(REQUIRE_DRAFT)
	@# Clean stale x64 artifacts only (preserve arm64 from local build-signed)
	@rm -f $(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-x86_64.dmg
	@rm -f $(PROJECT_DIR)/artifacts/stable-macos-x64-keepkey-vault.app.tar.zst
	@rm -f $(PROJECT_DIR)/artifacts/stable-macos-x64-update.json $(PROJECT_DIR)/artifacts/stable-macos-x64-update-v2.json
	@mkdir -p $(PROJECT_DIR)/artifacts/ci-x64
	@$(MAKE) -f "$(RELEASE_TOOLING_MAKEFILE)" ci-x64-app
	python3 -I -S scripts/compare_release.py --same-code $(CI_X64_APP) $(PROJECT_DIR)/artifacts/stable-macos-arm64-keepkey-vault.app.tar.zst
	@cp $(CI_X64_APP) $(PROJECT_DIR)/artifacts/ci-x64/
	@echo ""
	@echo "--- Signing x86_64 artifact ---"
	@$(MAKE) -f "$(RELEASE_TOOLING_MAKEFILE)" _sign-one-dmg \
		RELEASE_TOOLING_MAKEFILE="$(RELEASE_TOOLING_MAKEFILE)" MACOS_UPDATE_MANIFEST_SCRIPT="$(MACOS_UPDATE_MANIFEST_SCRIPT)" \
		_SRC_TAR="$$(pwd)/$(PROJECT_DIR)/artifacts/ci-x64/stable-macos-x64-keepkey-vault.app.tar.zst" \
		_DMG_ARCH=x86_64
	@echo ""
	@echo "=== Uploading Intel signed artifacts ==="
	$(REQUIRE_DRAFT)
	@gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber \
		$(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-x86_64.dmg
	@gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber \
		$(PROJECT_DIR)/artifacts/stable-macos-x64-keepkey-vault.app.tar.zst \
		$(PROJECT_DIR)/artifacts/stable-macos-x64-update.json \
		$(PROJECT_DIR)/artifacts/stable-macos-x64-update-v2.json
	@echo ""
	@echo "=== Intel release v$(VERSION) signed and uploaded ==="
	@rm -rf $(PROJECT_DIR)/artifacts/ci-x64
	@# CI's SHA256SUMS.txt still lists the unsigned x64 bundle: regenerate it.
	@$(MAKE) -f "$(RELEASE_TOOLING_MAKEFILE)" release-sums

# Regenerate SHA256SUMS.txt and the per-platform SHA256SUMS files from the release's own bytes,
# verified against GitHub's digests. Re-run after the Windows installer lands.
release-sums:
	@scripts/release-sums.sh v$(VERSION) $(GITHUB_REPO)

# Internal: sign a single tar.zst, produce a signed tar.zst (auto-update) and DMG
# Args: _SRC_TAR (path to tar.zst), _DMG_ARCH (arm64 or x86_64)
_sign-one-dmg:
	@test -f "$(_SRC_TAR)" || (echo "ERROR: $(_SRC_TAR) not found"; exit 1)
	@set -e; \
	STAGING=$$(mktemp -d); \
	trap 'rm -rf "$$STAGING"' EXIT; \
	echo "  Extracting..."; \
	zstd -d "$(_SRC_TAR)" -o "$$STAGING/app.tar" --force; \
	tar xf "$$STAGING/app.tar" -C "$$STAGING/"; \
	rm "$$STAGING/app.tar"; \
	APP=$$(find "$$STAGING" -name "*.app" -maxdepth 1 | head -1); \
	if [ -z "$$APP" ]; then echo "ERROR: No .app found after extraction"; exit 1; fi; \
	echo "  Running mandatory pre-sign bundle audit ($(_DMG_ARCH))..."; \
	$(NPM_AUDIT) --bundle "$$APP/Contents/Resources/app/node_modules" --report bundle-$(_DMG_ARCH); \
	./scripts/audit-macos-bundle.sh "$$APP" "$(_DMG_ARCH)" "$(MACOS_DEPLOYMENT_TARGET)"; \
	./scripts/sign-macos-app.sh "$$APP" "$(PROJECT_DIR)/entitlements.plist"; \
	echo "  Running post-sign structural audit..."; \
	./scripts/audit-macos-bundle.sh "$$APP" "$(_DMG_ARCH)" "$(MACOS_DEPLOYMENT_TARGET)"; \
	echo "  Re-packing signed app into tar.zst for auto-update..."; \
	SIGNED_TAR="$$(pwd)/$(PROJECT_DIR)/artifacts/$$(basename $(_SRC_TAR))"; \
	(cd "$$STAGING" && tar cf - "$$(basename $$APP)") | zstd -o "$$SIGNED_TAR" --force; \
	python3 "$(MACOS_UPDATE_MANIFEST_SCRIPT)" --archive "$$SIGNED_TAR" --version "$(VERSION)" --channel stable \
		--arch "$(if $(filter x86_64,$(_DMG_ARCH)),x64,$(_DMG_ARCH))"; \
	echo "  Signed tar.zst: $$SIGNED_TAR"; \
	DMG_OUT="$$(pwd)/$(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-$(_DMG_ARCH).dmg"; \
	echo "  Creating DMG..."; \
	./scripts/create-macos-dmg.sh "$$STAGING" "$$DMG_OUT" || exit 1; \
	echo "  Signing DMG..."; \
	codesign --force --timestamp \
		--sign "Developer ID Application: $$ELECTROBUN_DEVELOPER_ID ($$ELECTROBUN_TEAMID)" \
		"$$DMG_OUT"; \
	codesign --verify --verbose=2 "$$DMG_OUT"; \
	echo "  Notarizing DMG..."; \
	ZIP_TMP=$$(mktemp).zip; \
	(cd "$$(dirname "$$DMG_OUT")" && zip -q "$$ZIP_TMP" "$$(basename "$$DMG_OUT")"); \
	xcrun notarytool submit --apple-id "$$ELECTROBUN_APPLEID" --password "$$ELECTROBUN_APPLEIDPASS" \
		--team-id "$$ELECTROBUN_TEAMID" --wait "$$ZIP_TMP"; \
	rm -f "$$ZIP_TMP"; \
	echo "  Stapling notarization ticket..."; \
	xcrun stapler staple "$$DMG_OUT"; \
	xcrun stapler validate "$$DMG_OUT"; \
	codesign --verify --verbose=2 "$$DMG_OUT"; \
	spctl --assess --type open --context context:primary-signature --verbose=4 "$$DMG_OUT"; \
	echo "  Done: $$DMG_OUT"

# Verify that all MacOS/ executables have required entitlements (allow-jit).
# Use after signing to confirm bun won't crash with SIGTRAP.
verify-entitlements:
	@echo "Verifying entitlements on signed artifacts..."
	@FOUND=0; \
	for TAR_ZST in $(PROJECT_DIR)/artifacts/*-keepkey-vault.app.tar.zst; do \
		[ -f "$$TAR_ZST" ] || continue; \
		FOUND=1; \
		LABEL=$$(basename "$$TAR_ZST" .app.tar.zst); \
		echo "--- $$LABEL ---"; \
		TMPDIR=$$(mktemp -d); \
		trap 'rm -rf "$$TMPDIR"' EXIT; \
		zstd -d "$$TAR_ZST" -o "$$TMPDIR/app.tar" --force 2>/dev/null; \
		tar xf "$$TMPDIR/app.tar" -C "$$TMPDIR/"; \
		rm "$$TMPDIR/app.tar"; \
		APP=$$(find "$$TMPDIR" -name "*.app" -maxdepth 1 | head -1); \
		if [ -z "$$APP" ]; then echo "  ERROR: No .app found"; continue; fi; \
		FAIL=0; \
		for BIN in "$$APP/Contents/MacOS/"*; do \
			[ -f "$$BIN" ] || continue; \
			NAME=$$(basename "$$BIN"); \
			FILE_OUT=$$(file -b "$$BIN" 2>/dev/null); \
			echo "$$FILE_OUT" | grep -q "Mach-O" || continue; \
			if echo "$$FILE_OUT" | grep -q "dynamically linked shared library"; then \
				echo "  SKIP: $$NAME is a shared library"; \
				continue; \
			fi; \
			ENTITLEMENTS_OUT=$$(codesign -d --entitlements :- "$$BIN" 2>&1 || true); \
			if echo "$$ENTITLEMENTS_OUT" | grep -q "invalid entitlements blob"; then \
				echo "  FAIL: $$NAME has invalid entitlements blob"; FAIL=1; \
			elif echo "$$ENTITLEMENTS_OUT" | grep -q "allow-jit"; then \
				echo "  PASS: $$NAME has allow-jit"; \
			else \
				echo "  FAIL: $$NAME missing allow-jit"; FAIL=1; \
			fi; \
		done; \
		rm -rf "$$TMPDIR"; \
		if [ "$$FAIL" = "1" ]; then \
			echo "  ENTITLEMENT CHECK FAILED — bun will crash with SIGTRAP"; \
			exit 1; \
		fi; \
	done; \
	if [ "$$FOUND" = "0" ]; then echo "No tar.zst artifacts found in $(PROJECT_DIR)/artifacts/"; exit 1; fi; \
	echo ""; \
	echo "All MacOS/ binaries have required entitlements."

# Upload all signed DMGs to the draft release
upload-all-dmgs: audit-npm sign-check
	@echo "Uploading all signed DMGs for v$(VERSION)..."
	$(REQUIRE_DRAFT)
	@FOUND=0; \
	for DMG in $(PROJECT_DIR)/artifacts/KeepKey-Vault-$(VERSION)-*.dmg; do \
		[ -f "$$DMG" ] || continue; \
		FOUND=1; \
		echo "  Uploading $$(basename $$DMG)..."; \
		gh release upload v$(VERSION) --repo $(GITHUB_REPO) --clobber "$$DMG"; \
	done; \
	if [ "$$FOUND" = "0" ]; then echo "ERROR: No DMGs found. Run 'make build-signed' or 'make sign-release' first."; exit 1; fi
	@echo "DMGs uploaded to https://github.com/$(GITHUB_REPO)/releases/tag/v$(VERSION)"

help:
	@echo "KeepKey Vault v11 - Electrobun Desktop App"
	@echo ""
	@echo "  make vault          - Install deps + build and run in dev mode"
	@echo "  make install        - Build modules + install vault dependencies"
	@echo "  make dev            - Build and run in dev mode"
	@echo "  make dev-hmr        - Dev mode with Vite HMR"
	@echo "  make build          - Development build (no signing)"
	@echo "  make build-stable   - Production build (Hutch signs locally; CI=true builds unsigned)"
	@echo "  make build-signed   - Full pipeline: helpers → devkit → build → verify → DMG → sign → notarize"
	@echo "  make verify-bundle  - Read-only checks on the packed release archive"
	@echo "  make electrobun-devkit        - Build the Electrobun devkit from modules/electrobun"
	@echo "  make electrobun-macos-helpers - Rebuild Electrobun's libasar/zig-zstd/bspatch for the macOS floor"
	@echo "  make dmg            - Create DMG from existing build artifacts"
	@echo "  make modules-build  - Build hdwallet + proto-tx-builder from source"
	@echo "  make modules-clean  - Clean module build artifacts"
	@echo "  make verify-arch    - Verify build artifact matches expected architecture"
	@echo "  make verify-entitlements - Verify MacOS/ binaries have allow-jit entitlement"
	@echo "  make sign-release   - Download CI artifacts, sign + repack, upload DMGs + auto-update tar.zst"
	@echo "  make upload-all-dmgs - Upload all signed DMGs to draft release"
	@echo "  make build-zcash-cli      - Test + build Zcash CLI sidecar (release)"
	@echo "  make build-zcash-cli-intel - Cross-compile Zcash CLI for Intel Mac"
	@echo "  make build-zcash-cli-debug - Test + build Zcash CLI sidecar (debug)"
	@echo "  make test-zcash-cli       - Run Zcash CLI unit tests only"
	@echo "  make audit          - Generate dependency manifest + SBOM"
	@echo "  make audit-npm      - Check lockfiles, source and OSV before install"
	@echo "  make audit-npm-release - Also scan branch tips and verified npm archives"
	@echo "  make audit-npm-installed - Scan the installed dependencies"
	@echo "  make release-diff   - What a person reads before a release: build changes and new packages"
	@echo "  make compare-release - What changed since the published app, and does GitHub's build match"
	@echo "  make publish-release - Check the draft once more and publish it as a pre-release"
	@echo "  make sign-check     - Verify signing env vars are configured"
	@echo "  make notary-check   - Verify Apple notary accepts the credentials (agreements in effect)"
	@echo "  make verify         - Verify .app bundle signature + Gatekeeper"
	@echo "  make publish        - Show distribution artifacts"
	@echo "  make release        - Build, sign, and create a draft GitHub release"
	@echo "  make upload-dmg     - Upload signed DMG to existing CI draft release"
	@echo "  make test           - Run all tests"
	@echo "  make test-rest      - Run REST API integration tests (requires running vault)"
	@echo "  make clean          - Remove all build artifacts and node_modules"
	@echo "  make preflight      - Pre-release validation (pins, CI, builds, typecheck)"
	@echo ""
	@echo "Emulator:"
	@echo "  make build-emulator-release - Build + audit latest fork alpha macOS universal and Windows x64 libraries"
	@echo "  make build-emulator        - Build kkemu+libkkemu from current firmware submodule checkout"
	@echo "                               and install to ~/.keepkey/emulator/"
	@echo "  make test-emu-python       - Run python-keepkey UDP tests against the installed kkemu"
	@echo "  make test-emu-erc7730      - Replay the ERC-7730 test-signed fixture on a stock 7.16 dylib"
	@echo "  make clean-emulator        - Remove the installed dylib + binary"

# --- Pre-release Validation ---
# These repos run no CI on the pinned commits. Accepted 2026-10-28 (1.6.7):
# Vault's own CI builds both, and its Intel smoke test boots the packaged app.
PREFLIGHT_NO_CI_OK := modules/proto-tx-builder modules/electrobun

preflight: submodules audit-npm-build
	$(MAKE) audit-npm-installed
	@echo "╔══════════════════════════════════════════╗"
	@echo "║   PRE-RELEASE VALIDATION                 ║"
	@echo "╚══════════════════════════════════════════╝"
	@echo ""
	@echo "1. SUBMODULE PINS"
	@fail=0; \
	for mod in modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun; do \
		pinned=$$(git ls-tree HEAD "$$mod" | awk '$$1 == "160000" && $$2 == "commit" {print $$3}'); \
		actual=$$(git -C "$$mod" rev-parse HEAD 2>/dev/null); \
		if [ -n "$$pinned" ] && [ "$$pinned" = "$$actual" ]; then echo "   ✅ $$mod"; \
		else echo "   ❌ $$mod DRIFT (pin=$$pinned actual=$$actual)"; fail=1; fi; \
	done; \
	echo ""; \
	echo "2. CERTIFIED EMULATOR ARTIFACTS"; \
	if node scripts/verify-certified-emulator.mjs >/dev/null 2>&1; then echo "   ✅ certified emulator 7.17.0 hashes and ABI"; \
	else echo "   ❌ certified emulator artifacts missing or invalid — run make stage-pinned-emulator"; fail=1; fi; \
	echo ""; \
	echo "3. CANONICAL BRANCHES"; \
	node scripts/preflight-protocol.mjs || fail=1; \
	for spec in "modules/hdwallet|https://github.com/keepkey/hdwallet|master" "modules/proto-tx-builder|https://github.com/BitHighlander/proto-tx-builder|main" "modules/electrobun|https://github.com/keepkey/electrobun|keepkey/2.x"; do \
		mod=$$(echo "$$spec" | cut -d'|' -f1); url=$$(echo "$$spec" | cut -d'|' -f2); br=$$(echo "$$spec" | cut -d'|' -f3); \
		tip=$$(git -C "$$mod" fetch -q "$$url" "$$br" 2>/dev/null && git -C "$$mod" rev-parse FETCH_HEAD); \
		behind=$$( [ -n "$$tip" ] && git -C "$$mod" rev-list --count HEAD.."$$tip" || echo "?"); \
		if [ "$$behind" = "0" ]; then echo "   ✅ $$mod (includes $$br tip)"; \
		else echo "   ⚠️  $$mod: $$behind behind $$url $$br"; fi; \
	done; \
	echo ""; \
	echo "4. CI STATUS (checks pinned commit, falls back to fork repo for cross-fork PRs)"; \
	for pair in "modules/hdwallet|keepkey/hdwallet|BitHighlander/hdwallet" "modules/proto-tx-builder|BitHighlander/proto-tx-builder|BitHighlander/proto-tx-builder" "modules/device-protocol|keepkey/device-protocol|keepkey/device-protocol" "modules/electrobun|keepkey/electrobun|keepkey/electrobun"; do \
		mod=$$(echo "$$pair" | cut -d'|' -f1); \
		repo=$$(echo "$$pair" | cut -d'|' -f2); \
		fork=$$(echo "$$pair" | cut -d'|' -f3); \
		sha=$$(cd "$$mod" && git rev-parse HEAD); \
		for candidate in "$$repo" "$$fork"; do \
			checks=$$(node scripts/preflight-ci.mjs "$$candidate" "$$sha" 2>/dev/null) || checks=""; \
			if [ -n "$$checks" ]; then \
				set -- $$checks; total=$$1; unready=$$2; listed=$$3; \
				if [ "$$4" -gt 0 ]; then echo "   ⚠️  $$candidate: $$5/$$4 Dependabot update jobs failed or incomplete (separate from CI)"; fi; \
				if [ "$$total" -gt 0 ]; then break; fi; \
			fi; \
			if [ "$$repo" = "$$fork" ]; then break; fi; \
		done; \
		if [ -z "$$checks" ]; then echo "   ❌ $$mod: CI unavailable"; fail=1; \
		else \
			if [ "$$total" = "0" ] && echo " $(PREFLIGHT_NO_CI_OK) " | grep -q " $$mod "; then echo "   ⚠️  $$mod: no CI on the pin (accepted, see PREFLIGHT_NO_CI_OK)"; \
			elif [ "$$total" = "0" ]; then echo "   ❌ $$mod: no CI evidence"; fail=1; \
			elif [ "$$total" != "$$listed" ]; then echo "   ❌ $$mod: incomplete CI evidence ($$listed/$$total checks)"; fail=1; \
			elif [ "$$unready" = "0" ]; then echo "   ✅ $$mod: $$total/$$total green"; \
			else echo "   ❌ $$mod: $$unready/$$total checks failed or incomplete"; fail=1; fi; \
		fi; \
	done; \
	echo ""; \
	echo "5. LOCAL BUILD ARTIFACTS"; \
	test -f modules/hdwallet/packages/hdwallet-keepkey/dist/typeRegistry.js && echo "   ✅ hdwallet dist/" || { echo "   ❌ hdwallet dist/ — run: make modules-build"; fail=1; }; \
	test -f modules/proto-tx-builder/dist/index.js && echo "   ✅ proto-tx-builder dist/" || { echo "   ❌ proto-tx-builder dist/ — run: make modules-build"; fail=1; }; \
	test -f modules/device-protocol/lib/messages_pb.js && echo "   ✅ device-protocol lib/" || { echo "   ❌ device-protocol lib/ — run make device-protocol-build"; fail=1; }; \
	node $(PROJECT_DIR)/scripts/verify-zcash-ironwood-protocol.mjs modules/device-protocol >/dev/null 2>&1 \
		&& echo "   ✅ device-protocol Ironwood fields" \
		|| { echo "   ❌ device-protocol pin is missing Ironwood fields 19/20"; fail=1; }; \
	echo ""; \
	echo "6. HOST/SUBMODULE CONTRACT TESTS"; \
	if (cd $(PROJECT_DIR) && bun test __tests__/device-protocol-install.test.ts >/dev/null 2>&1); then \
		echo "   ✅ Vault and HDWallet protocol bindings"; \
	else \
		echo "   ❌ protocol binding contract failed — run: cd $(PROJECT_DIR) && bun test __tests__/device-protocol-install.test.ts"; fail=1; \
	fi; \
	if (cd $(PROJECT_DIR) && bun test __tests__/taproot-host.test.ts >/dev/null 2>&1); then \
		echo "   ✅ Bitcoin account + pinned hdwallet Taproot contract"; \
	else \
		echo "   ❌ Bitcoin/hdwallet contract failed — run: cd $(PROJECT_DIR) && bun test __tests__/taproot-host.test.ts"; fail=1; \
	fi; \
	echo ""; \
	echo "7. VAULT TYPECHECK (differential vs baseline)"; \
	ts_status=0; ts_output=$$(cd $(PROJECT_DIR) && ./node_modules/.bin/tsc --noEmit --skipLibCheck 2>&1) || ts_status=$$?; \
	errs=$$(echo "$$ts_output" | grep -c "error TS" || true); \
	global_errs=$$(echo "$$ts_output" | grep -c "^error TS" || true); \
	base=$$(cat $(PROJECT_DIR)/.typecheck-baseline 2>/dev/null || echo 0); \
	if [ "$$global_errs" != "0" ] || { [ "$$ts_status" != "0" ] && { [ "$$ts_status" != "2" ] || [ "$$errs" = "0" ]; }; }; then \
		echo "   ❌ typecheck could not complete (exit $$ts_status)"; echo "$$ts_output"; fail=1; \
	elif [ "$$ts_status" = "0" ] && [ "$$errs" = "0" ]; then echo "   ✅ clean"; \
	elif [ "$$errs" -le "$$base" ]; then echo "   ✅ $$errs errors, at or below baseline $$base"; \
		if [ "$$errs" -lt "$$base" ]; then echo "      (improved — update $(PROJECT_DIR)/.typecheck-baseline to $$errs)"; fi; \
	else echo "   ⚠️  $$errs type errors; recorded baseline is $$base. Review the diagnostics against develop."; fi; \
	echo ""; \
	echo "════════════════════════════════════════════"; \
	if [ "$$fail" = "0" ]; then echo "✅ ALL GATES PASSED — ready to cut release"; \
	else echo "❌ ISSUES FOUND — fix before release"; exit 1; fi

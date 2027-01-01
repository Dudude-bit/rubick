.PHONY: gen-entities-tauri gen-icons dev build test clean help apply-test-manifests dist perf-rig perf-churn perf-rig-down

MISE := $(shell command -v mise 2>/dev/null)
MISE_EXEC := $(if $(MISE),$(MISE) exec --,)

# Default target
help:
	@echo "Available commands:"
	@echo "  make dev           - Run development server"
	@echo "  make build         - Build all packages"
	@echo "  make test          - Run all tests"
	@echo "  make clean         - Clean build artifacts"
	@echo "  make gen-icons     - Generate base icon and Tauri icon assets"
	@echo "  make apply-test-manifests - Apply test manifests to the current kube-context"

# Generate ts types from tauri commands.
#
# cargo-expand is not optional here. Without it the generator cannot see
# macro-generated commands, drops every `subscribe_*_watch` binding from the
# output, and still exits 0 — the app then compiles and breaks at runtime.
# Guard on the tool, and on the command count as a backstop for any other
# cause of a lossy regeneration.
#
# REMOVED=n when you meant to delete commands. The count guard cannot tell a
# deliberate removal from a lossy run — both are "fewer than last time" — so
# it refused every intentional shrink of the API, which is a thing that has
# to be possible. Say how many and it checks that exact number: state four
# and lose five and it still fails, which is the case worth catching.
gen-entities-tauri:
	@$(MISE_EXEC) cargo expand --version >/dev/null 2>&1 || { \
		echo "error: cargo-expand not found — run 'mise install', or 'cargo install cargo-expand' (needs a nightly toolchain)"; \
		exit 1; \
	}
	@before=$$(grep -c '^export async function' src/ui/generated/commands.ts 2>/dev/null || echo 0); \
	$(MISE_EXEC) tauri-ts-generator generate --verbose || exit 1; \
	after=$$(grep -c '^export async function' src/ui/generated/commands.ts); \
	removed=$${REMOVED:-0}; \
	expected=$$((before - removed)); \
	if [ "$$after" -lt "$$expected" ]; then \
		echo "error: generated command count is $$after, expected at least $$expected ($$before minus REMOVED=$$removed)."; \
		echo "       The output is missing commands — discard it with 'git checkout -- src/ui/generated/'."; \
		echo "       Deleting commands on purpose? Say how many: make gen-entities-tauri REMOVED=n"; \
		exit 1; \
	fi; \
	echo "generated $$after commands"
	@bun scripts/retarget-invoke.mjs
	@# The generator writes one long line per import list and per signature;
	@# the committed files are formatted. Without this every regeneration
	@# reads as ~900 changed lines and the one real change hides in them.
	@bunx vp fmt src/ui/generated/commands.ts src/ui/generated/types.ts >/dev/null

# Regenerate every platform's icon from src/tauri/icons/base.png.
#
# `base.png` is drawn by hand and committed — edit that, then run this. There
# used to be a `scripts/gen_icon.py` on the line above that generated it, and
# it was deleted rather than fixed: it drew the letters "K8", from before the
# product was called Rubick, so running this target would have quietly
# replaced the real icon with the old one and rebuilt all sixteen sizes from
# it.
gen-icons:
	$(MISE_EXEC) bun run tauri icon src/tauri/icons/base.png

# Run Tauri development server: vite HMR for the frontend, incremental
# debug builds for Rust. The CLI comes from devDependencies so this works
# with nothing global installed; RUST_LOG defaults on because a dev run
# with no logs answers no questions.
RUST_LOG ?= info
dev:
	RUST_LOG=$(RUST_LOG) $(MISE_EXEC) bun run tauri dev

# Build all packages
build:
	$(MISE_EXEC) bun run tauri build

# Run tests — both suites, the same two CI runs.
#
# `cargo test` from the workspace root builds the bin, and
# `tauri::generate_context!()` reads ../dist at compile time. dist/ is
# gitignored, so a clean checkout has none and the macro panics.
#
# Order-only: any dist will do, so one is built only when there is none.
# Depending on the phony `dist` rebuilt the frontend on every run, and the
# new bytes under ../dist then recompiled the binary as well.
test: | dist/index.html
	$(MISE_EXEC) cargo test --workspace
	$(MISE_EXEC) bun run test

dist/index.html:
	$(MISE_EXEC) bun run build

dist:
	$(MISE_EXEC) bun run build

# Clean build artifacts
clean:
	$(MISE_EXEC) cargo clean

# Apply Kubernetes test manifests (CRDs first).
apply-test-manifests:
	@for crd in scaledobjects.keda.sh scaledjobs.keda.sh triggerauthentications.keda.sh clustertriggerauthentications.keda.sh; do \
		existing=$$(kubectl get crd "$$crd" --ignore-not-found -o name) || { \
			echo "error: could not check $$crd; refusing to apply test manifests"; \
			exit 1; \
		}; \
		if [ -n "$$existing" ]; then \
			owner=$$(kubectl get crd "$$crd" -o jsonpath='{.metadata.labels.rubick\.dudude-bit\.dev/fixture}') || { \
				echo "error: could not read ownership of $$crd; refusing to apply test manifests"; \
				exit 1; \
			}; \
			if [ "$$owner" != "keda" ]; then \
				echo "error: $$crd already exists without the Rubick KEDA fixture label"; \
				exit 1; \
			fi; \
		fi; \
	done
	@for crd in externalsecrets.external-secrets.io secretstores.external-secrets.io clustersecretstores.external-secrets.io; do \
		existing=$$(kubectl get crd "$$crd" --ignore-not-found -o name) || { \
			echo "error: could not check $$crd; refusing to apply test manifests"; \
			exit 1; \
		}; \
		if [ -n "$$existing" ]; then \
			owner=$$(kubectl get crd "$$crd" -o jsonpath='{.metadata.labels.rubick\.dudude-bit\.dev/fixture}') || { \
				echo "error: could not read ownership of $$crd; refusing to apply test manifests"; \
				exit 1; \
			}; \
			if [ -z "$$owner" ]; then \
				case "$$crd" in \
					externalsecrets.external-secrets.io) expected='external-secrets.io|Namespaced|ExternalSecret|v1beta1|true' ;; \
					secretstores.external-secrets.io) expected='external-secrets.io|Namespaced|SecretStore|v1beta1|true' ;; \
					clustersecretstores.external-secrets.io) expected='external-secrets.io|Cluster|ClusterSecretStore|v1beta1|true' ;; \
				esac; \
				shape=$$(kubectl get crd "$$crd" -o jsonpath='{.spec.group}|{.spec.scope}|{.spec.names.kind}|{.spec.versions[*].name}|{.spec.versions[0].schema.openAPIV3Schema.x-kubernetes-preserve-unknown-fields}') || { \
					echo "error: could not verify legacy Rubick ownership of $$crd; refusing to apply test manifests"; \
					exit 1; \
				}; \
				if [ "$$shape" != "$$expected" ]; then \
					echo "error: $$crd has no fixture label and is not the legacy Rubick External Secrets shape; refusing to modify it"; \
					exit 1; \
				fi; \
				kubectl label crd "$$crd" rubick.dudude-bit.dev/fixture=external-secrets --overwrite || { \
					echo "error: could not mark legacy Rubick CRD $$crd; refusing to apply test manifests"; \
					exit 1; \
				}; \
			elif [ "$$owner" != "external-secrets" ]; then \
				echo "error: $$crd already exists with a different fixture owner; refusing to apply test manifests"; \
				exit 1; \
			fi; \
		fi; \
	done
	kubectl apply -f tests/manifests/k8s-gui-crds.yaml
	kubectl apply -f tests/manifests/external-secrets-crds.yaml
	kubectl apply -f tests/manifests/keda-crds.yaml
	@for crd in externalsecrets.external-secrets.io secretstores.external-secrets.io clustersecretstores.external-secrets.io scaledobjects.keda.sh scaledjobs.keda.sh triggerauthentications.keda.sh clustertriggerauthentications.keda.sh; do \
		kubectl wait --for=condition=Established --timeout=60s "crd/$$crd" || exit 1; \
	done
	kubectl apply -f tests/manifests/k8s-gui-all.yaml

# A 10 000-pod cluster to measure against; docs/perf.md says how.
PERF_RATE ?= 100
perf-rig:
	python3 scripts/perf-rig.py up

perf-churn:
	python3 scripts/perf-rig.py churn -r $(PERF_RATE)

perf-rig-down:
	python3 scripts/perf-rig.py down

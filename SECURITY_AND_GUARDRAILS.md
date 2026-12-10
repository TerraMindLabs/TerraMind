# TerraMind Security & AI Agent Guardrails

This document describes the prompt-level guardrails, deterministic verification gates, human-in-the-loop controls, filesystem isolation, and runtime security measures implemented in TerraMind.

---

## 1. AI Agent Prompt & Routing Guardrails

* **Specialist Domain Scoping & Smart Routing** ([agent-prompts.ts](apps/server/src/routes/agent-prompts.ts), [agent-router.ts](apps/server/src/routes/agent-router.ts))
  * Four dedicated agents (`agent_tf-devops-expert`, `agent_finops-cost-optimizer`, `agent_k8s-gitops-architect`, `agent_cicd-pipeline-engineer`) each have scoped skills, MCP integrations, and strict behavioral guardrails.
  * `routePromptToAgent()` automatically routes requests (and handles `@terraform`, `@finops`, `@k8s`, `@cicd` mentions) to the matching specialist so domain rules are always applied.
* **Anti-Tutorial & Anti-Roleplay Guardrails** ([agent-prompts.ts](apps/server/src/routes/agent-prompts.ts))
  * Agents are instructed never to output manual step-by-step tutorials or simulate CLI execution in prose, and instead emit complete, named code blocks (`# <project-folder>/<file>`) for real backend execution.
* **Secure-by-Default IaC Rules** ([agent-prompts.ts](apps/server/src/routes/agent-prompts.ts))
  * **No Hardcoded Secrets:** Passwords, tokens, and API keys must use `sensitive = true` variables or secret-manager references.
  * **Modern Cloud Syntax:** Enforces separate `aws_s3_bucket_public_access_block`, `aws_s3_bucket_server_side_encryption_configuration`, and `aws_s3_bucket_versioning` blocks instead of deprecated inline attributes.
  * **Autopilot IaC-Only Decisions** ([orchestrator.ts](apps/server/src/services/orchestrator.ts)): Constrains Autopilot's best-practice wizard strictly to Terraform/OpenTofu, Network & IAM Security, FinOps, Kubernetes, and CI/CD—forbidding manual cloud portal steps.

---

## 2. Deterministic Verification & Self-Correction Gates

LLM output is never trusted blindly. Generated code passes through real CLI tools before being marked ready:

* **Pre-Flight IaC Gate** ([terraform.ts](apps/server/src/services/terraform.ts)):
  * Runs `fmt`, `validate -json`, speculative `plan`, and `trivy config --format json` (scanning resolved `tfplan.json` via `show -json tfplan` when available, catching issues hidden behind variables, conditionals, or modules; falls back to `tfsec` if `trivy` is unavailable).
  * Temporary `tfplan` and `tfplan.json` artifacts are cleaned up after scanning.
* **Multi-Domain CLI Toolchain** ([devops-tools.ts](apps/server/src/services/devops-tools.ts)):
  * **Terraform / OpenTofu:** `tflint --format json`, `checkov -d . -o json`, `conftest` (OPA/Rego baseline policy enforcement), `terraform-docs`, and `providers schema -json`.
  * **Kubernetes / Helm:** `kubeconform -output json` and `helm lint` (auto-locating `Chart.yaml` directories).
  * **CI/CD:** `actionlint` for GitHub Actions workflow syntax and expression checks.
* **Bounded Structured Self-Correction** ([chat.ts](apps/server/src/routes/chat.ts), [orchestrator.ts](apps/server/src/services/orchestrator.ts)):
  * Compact JSON diagnostics (not raw ANSI CLI output) are fed back to the active model for automated fixes.
  * Retries are strictly capped (`maxSelfCorrectionRetries` up to `3` in Chat; `2` in Autopilot) to prevent infinite loops and runaway token usage.
  * In Autopilot, if a smaller local model outputs only `providers.tf` without `resource` or `module` blocks, the orchestrator automatically runs a follow-up generation pass for `main.tf`, `variables.tf`, and `outputs.tf`.

---

## 3. Human-in-the-Loop Approval Gates

* **No Unprompted Live Applies:** `terraform apply` and `terraform destroy` are never run automatically after code generation.
* **Autopilot Approval Pause** ([orchestrator.ts](apps/server/src/services/orchestrator.ts)):
  * After Terraform scaffolding, formatting, validation, Trivy scanning, Infracost estimation, and speculative planning complete, the run pauses in `awaiting_approval` state.
  * Execution only proceeds when the user explicitly clicks **Approve & Deploy (`terraform apply`)** or **Skip Apply (Continue Agents)**.

---

## 4. Filesystem, Path & Execution Sandboxing

* **Strict Path Traversal Prevention** ([terraform.ts](apps/server/src/services/terraform.ts), [workspace.ts](apps/server/src/routes/workspace.ts)):
  * `writeWorkspaceFile()`, `deleteWorkspaceFile()`, `assertPathInsideWorkspace()`, and all `/api/workspace/*` read/download endpoints reject `..`, `../`, and `..\` sequences and verify that resolved paths remain strictly inside `WORKSPACE_PATH`.
* **Project-Scoped Folder Isolation** ([terraform.ts](apps/server/src/services/terraform.ts)):
  * `slugifyProjectFolder()` and `projectDir` isolate generated files under `<Workspace>/<Project-Folder>/` so separate projects do not mix.
* **Optional Ephemeral Rootless Docker Sandbox** ([terraform.ts](apps/server/src/services/terraform.ts)):
  * When `sandbox_mode` is enabled in Settings (or `TERRAMIND_SANDBOX=true`), CLI commands run inside an ephemeral container (`docker run --rm --init --security-opt=no-new-privileges --cap-drop=ALL --user 65534:65534 -v "<dir>:/workspace" -w /workspace`), with `--network=none` enabled by default for offline checks.

---

## 5. Authentication, Secret Handling & Desktop Isolation

* **Password Hashing & Masked Keys** ([auth.ts](apps/server/src/routes/auth.ts), [db/index.ts](apps/server/src/db/index.ts)):
  * User passwords are stored hashed in SQLite (`users.password_hash`), never in plaintext.
  * Cloud provider API keys, Infracost keys, and GitHub tokens are stored in SQLite `settings` and masked (`••••`) when returned by `GET /api/settings`.
* **Electron Desktop Security** ([apps/desktop/src/main.ts](apps/desktop/src/main.ts)):
  * Browser windows run with `contextIsolation: true` and `nodeIntegration: false`.
  * External links are routed to the OS browser via `shell.openExternal`.
  * Packaged installers ship compiled bundles (`dist/main.js`, `server/server.js`, `web/`) without `src/` TypeScript source files.

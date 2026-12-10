# AutoDevOps AI (TerraMind)

Welcome to **TerraMind**, your dedicated, self-correcting AI Cloud & Platform Architect. TerraMind combines a React + Vite web interface, a Fastify + TypeScript backend, an Electron desktop wrapper, SQLite/MongoDB persistence, and deterministic DevOps CLI tooling via Model Context Protocol (MCP) integrations.

## Architecture

```mermaid
flowchart LR
  User["Desktop App (Electron) / Web UI<br/>apps/desktop & apps/web"] -->|SSE Chat & REST| API["Fastify Server<br/>apps/server"]
  API --> DB["SQLite (Primary) + MongoDB (Optional)"]
  API --> LLM["AI Engine<br/>Local Ollama / Gemini / OpenAI / Claude / Bedrock / Azure / OCI"]
  API --> Runner["Workspace Runner & Sandbox<br/>terraform / tofu + Docker"]
  Runner --> Tools["Deterministic Verification Stack<br/>Trivy · TFLint · Checkov · Conftest · Infracost<br/>kubeconform · helm · actionlint · terraform-docs"]
  API --> GitOps["GitOps & PR Mode<br/>Branch + Commit + Summary PR"]
```

## Repository Layout

* `apps/desktop/` — Electron desktop wrapper (`src/main.ts`, `scripts/package.mjs`) producing `.exe`, `.deb`, `.AppImage`, and `.dmg` installers.
* `apps/server/` — Fastify TypeScript backend (`src/server.ts`, `src/routes/`, `src/services/`, `src/db/`, `src/tests/`).
* `apps/web/` — React + Vite frontend (`src/App.tsx`, `src/components/`, `src/hooks/`).
* `.github/workflows/release-desktop.yml` — Automated cross-platform desktop installer pipeline.
* `.agents/skills/agentic/` — Canonical Agentic design system skill.
* `Workspace/` — Default local IaC workspace directory (auto-created at runtime; falls back to `Terraform/` if already present).

## 4 Specialized DevOps Agents

1. **Terraform DevOps Expert (`agent_tf-devops-expert`)**: Designs modular, secure, and validated Terraform / OpenTofu code across 4 architectural strategies (Flat, Module-Based, Environment + Modules, Layer-Based), backed by `fmt`, `validate`, `tflint`, `trivy`, `checkov`, `conftest`, `terraform-docs`, and live provider schemas.
2. **FinOps & Cloud Cost Optimizer (`agent_finops-cost-optimizer`)**: Multi-cloud cost comparisons (AWS vs GCP vs Azure), Spot/Graviton rightsizing, and deterministic monthly cost breakdowns via `infracost` (with an offline HCL estimator fallback).
3. **Kubernetes & GitOps Platform Engineer (`agent_k8s-gitops-architect`)**: Workload-tailored manifests, resource QoS, probes, network policies, Helm charts, and ArgoCD/Flux GitOps rollouts validated with `kubeconform`, `helm lint`, and `trivy config`.
4. **CI/CD Pipeline Engineer (`agent_cicd-pipeline-engineer`)**: Multi-stage GitHub Actions & GitLab CI pipelines with OIDC keyless auth, state locking, and automated validation via `actionlint`, `checkov`, and `trivy`.

## Development & Desktop Packaging

```bash
# Install workspace dependencies
npm install

# Run development server (backend + frontend)
npm run dev

# Build all workspaces (desktop, server, web)
npm run build

# Launch desktop app locally
npm run dev -w @terramind/desktop

# Package desktop installers (or use GitHub Actions release-desktop.yml)
npm run desktop:win    # Windows .exe
npm run desktop:linux  # Linux .AppImage & .deb
npm run desktop:mac    # macOS .dmg

# Run server test suite
npm test
```

## License

Licensed under the [ISC License](./LICENSE).

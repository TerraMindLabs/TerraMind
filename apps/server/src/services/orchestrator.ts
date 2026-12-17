import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import {
  getAllSettings,
  getProjectById,
  createAutopilotRun,
  getAutopilotRun,
  updateAutopilotRun,
  createAutopilotTask,
  getAutopilotTask,
  getAutopilotTasksByRun,
  updateAutopilotTask,
  appendAutopilotTaskLog,
  AutopilotRunRow,
  AutopilotTaskRow
} from '../db';
import { buildSystemPrompt } from '../routes/agent-prompts';
import { getOllamaBaseUrl, isOllamaRunning } from './ollama';
import { registerProcess } from './process-registry';
import {
  writeWorkspaceFile,
  verifyWorkspaceFile,
  slugifyProjectFolder,
  resolveEffectiveDirectory,
  getTfBinary,
  execInWorkspace
} from './terraform';
import { runStructuredVerificationForFiles, runActionlint, runKubeconform } from './devops-tools';

export interface BestPracticeOption {
  id: string;
  label: string;
  description: string;
}

export interface BestPracticeQuestion {
  id: string;
  category: string;
  question: string;
  recommendedOptionId: string;
  options: BestPracticeOption[];
}

export interface AutopilotAiConfig {
  provider?: 'ollama' | 'cloud';
  model?: string;
}

export interface HandoffManifest {
  projectFolder: string;
  cloudProvider: 'aws' | 'gcp' | 'azure' | 'oci' | 'multi';
  region: string;
  usesKubernetes: boolean;
  selectedOptions: Record<string, string>;
  filesCreated: string[];
  costSummary?: string;
  planSummary?: string;
  applySkipped?: boolean;
}

export type AutopilotEventType =
  | 'task_started'
  | 'task_log'
  | 'file_written'
  | 'approval_required'
  | 'task_completed'
  | 'task_failed'
  | 'run_completed';

export interface AutopilotEvent {
  type: AutopilotEventType;
  runId: string;
  taskId?: string;
  agentId?: string;
  message?: string;
  file?: string;
  data?: any;
  timestamp: string;
}

const runBus = new EventEmitter();
runBus.setMaxListeners(100);

export function subscribeRunEvents(runId: string, listener: (ev: AutopilotEvent) => void): () => void {
  const channel = `run:${runId}`;
  runBus.on(channel, listener);
  return () => runBus.off(channel, listener);
}

function emitRunEvent(ev: Omit<AutopilotEvent, 'timestamp'>): void {
  const full: AutopilotEvent = { ...ev, timestamp: new Date().toISOString() };
  runBus.emit(`run:${ev.runId}`, full);
}

const AGENT_PROMPT_MAP: Record<string, string> = {
  'terraform-devops-expert': 'agent_tf-devops-expert',
  'finops-optimizer': 'agent_finops-cost-optimizer',
  'k8s-gitops-engineer': 'agent_k8s-gitops-architect',
  'cicd-pipeline-engineer': 'agent_cicd-pipeline-engineer'
};

export function detectCloudAndK8s(prompt: string): {
  cloudProvider: HandoffManifest['cloudProvider'];
  region: string;
  usesKubernetes: boolean;
  usesCicd: boolean;
} {
  const lower = prompt.toLowerCase();
  let cloudProvider: HandoffManifest['cloudProvider'] = 'aws';
  let region = 'us-east-1';

  if (/\b(oci|oracle|oke|autonomous db)\b/.test(lower)) {
    cloudProvider = 'oci';
    region = 'us-ashburn-1';
  } else if (/\b(azure|aks|azurerm)\b/.test(lower)) {
    cloudProvider = 'azure';
    region = 'eastus';
  } else if (/\b(gcp|google cloud|gke|cloud sql)\b/.test(lower)) {
    cloudProvider = 'gcp';
    region = 'us-central1';
  }

  const usesKubernetes = /\b(k8s|kubernetes|eks|aks|gke|oke|helm|argocd|gitops|pod|container)\b/.test(lower);
  const usesCicd = /\b(ci\/cd|cicd|pipeline|github actions?|gitlab|jenkins|azure devops|workflow|deploy(ment)?|release|atlantis|gitops)\b/.test(lower);
  return { cloudProvider, region, usesKubernetes, usesCicd };
}

export function buildFallbackQuestions(prompt: string): BestPracticeQuestion[] {
  const { usesKubernetes, usesCicd } = detectCloudAndK8s(prompt);
  const questions: BestPracticeQuestion[] = [
    {
      id: 'state_structure',
      category: 'State & Layout',
      question: 'How should Terraform state and modules be structured?',
      recommendedOptionId: 'modular_remote',
      options: [
        { id: 'modular_remote', label: 'Modular + Remote State', description: 'Isolated modules/ with encrypted remote state locking' },
        { id: 'env_modules', label: 'Environments (dev/prod)', description: 'Shared modules with dev/prod environment roots' },
        { id: 'flat', label: 'Flat Single Root', description: 'Simple providers.tf, variables.tf, main.tf, outputs.tf' }
      ]
    },
    {
      id: 'security_posture',
      category: 'Network & Security',
      question: 'Which network & IAM security baseline should be enforced?',
      recommendedOptionId: 'zero_trust',
      options: [
        { id: 'zero_trust', label: 'Zero-Trust Hardened', description: 'Private subnets, KMS encryption, least-privilege IAM, no 0.0.0.0/0' },
        { id: 'standard', label: 'Standard Baseline', description: 'Encrypted storage and basic security group isolation' }
      ]
    },
    {
      id: 'finops_controls',
      category: 'FinOps & Cost',
      question: 'Which cost optimization strategy should FinOps apply?',
      recommendedOptionId: 'graviton_rightsized',
      options: [
        { id: 'graviton_rightsized', label: 'ARM / Graviton + Right-Sized', description: 'Prefer ARM instances (~20% cheaper) + mandatory cost tags' },
        { id: 'spot_aggressive', label: 'Spot / Preemptible Mix', description: 'Use Spot/Preemptible capacity for stateless workloads (up to 70% off)' },
        { id: 'ha_on_demand', label: 'High-Availability On-Demand', description: 'Multi-AZ On-Demand instances prioritizing maximum uptime' }
      ]
    }
  ];

  if (usesCicd) {
    questions.push({
      id: 'cicd_strategy',
      category: 'CI/CD & GitOps',
      question: 'Which CI/CD deployment workflow should be scaffolded?',
      recommendedOptionId: 'gha_oidc',
      options: [
        { id: 'gha_oidc', label: 'GitHub Actions + OIDC', description: 'Keyless OIDC auth, Trivy scan, PR plan comments, gated prod apply' },
        { id: 'gitlab_ci', label: 'GitLab CI Multi-Stage', description: 'Validate, Trivy SAST, speculative plan, and manual prod gate' }
      ]
    });
  }

  if (usesKubernetes) {
    questions.push({
      id: 'k8s_packaging',
      category: 'Kubernetes & GitOps',
      question: 'How should Kubernetes workloads be packaged and deployed?',
      recommendedOptionId: 'helm_argocd',
      options: [
        { id: 'helm_argocd', label: 'Helm Chart + ArgoCD', description: 'Modular Helm v3 chart with HPA, PDB, probes, and ArgoCD Application' },
        { id: 'raw_hardened', label: 'Hardened YAML Manifests', description: 'Plain K8s Deployment, HPA, PDB, and default-deny NetworkPolicy' }
      ]
    });
  }

  return questions;
}

export function parseQuestionsJson(raw: string, prompt: string): BestPracticeQuestion[] {
  const arrStart = raw.indexOf('[');
  const arrEnd = raw.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd > arrStart) {
    try {
      const parsed = JSON.parse(raw.slice(arrStart, arrEnd + 1));
      if (Array.isArray(parsed) && parsed.length >= 2) {
        const valid: BestPracticeQuestion[] = [];
        for (const item of parsed) {
          if (item && item.id && item.question && Array.isArray(item.options) && item.options.length >= 2) {
            valid.push({
              id: String(item.id),
              category: String(item.category || 'Architecture'),
              question: String(item.question),
              recommendedOptionId: String(item.recommendedOptionId || item.options[0].id),
              options: item.options.map((o: any) => ({
                id: String(o.id),
                label: String(o.label),
                description: String(o.description || '')
              }))
            });
          }
        }
        if (valid.length >= 2) return valid.slice(0, 6);
      }
    } catch {}
  }
  return buildFallbackQuestions(prompt);
}

async function invokeLlmOnce(
  systemPrompt: string,
  userPrompt: string,
  aiConfig?: AutopilotAiConfig,
  signal?: AbortSignal
): Promise<string> {
  const settings = getAllSettings();
  const preferredProvider = aiConfig?.provider || (settings['default_provider'] as any) || 'cloud';
  const geminiKey = settings['gemini_api_key'] || process.env.GEMINI_API_KEY;
  const openaiKey = settings['openai_api_key'] || process.env.OPENAI_API_KEY;
  const anthropicKey = settings['anthropic_api_key'] || process.env.ANTHROPIC_API_KEY;

  if (preferredProvider === 'cloud' && (geminiKey || openaiKey || anthropicKey)) {
    const model = aiConfig?.model || (geminiKey ? 'gemini-flash-latest' : openaiKey ? 'gpt-4o-mini' : 'claude-3-5-sonnet-20241022');
    if (model.startsWith('gemini') && geminiKey) {
      const fallbacks = Array.from(new Set([model, 'gemini-flash-latest', 'gemini-2.5-flash']));
      for (const m of fallbacks) {
        try {
          const timeoutSig = AbortSignal.timeout(35000);
          const reqSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${geminiKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: reqSignal,
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: userPrompt }] }]
              })
            }
          );
          if (resp.ok) {
            const data = (await resp.json()) as any;
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (text) return text;
          }
        } catch (err: any) {
          if (signal?.aborted) throw err;
        }
      }
    } else if (model.startsWith('claude') && anthropicKey) {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': anthropicKey, 'anthropic-version': '2023-06-01' },
        signal,
        body: JSON.stringify({ model, max_tokens: 4096, system: systemPrompt, messages: [{ role: 'user', content: userPrompt }] })
      });
      if (resp.ok) {
        const data = (await resp.json()) as any;
        return data?.content?.[0]?.text || '';
      }
    } else if (openaiKey) {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        signal,
        body: JSON.stringify({
          model: model.startsWith('gpt') ? model : 'gpt-4o-mini',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          temperature: 0.2
        })
      });
      if (resp.ok) {
        const data = (await resp.json()) as any;
        return data?.choices?.[0]?.message?.content || '';
      }
    }
  }

  // Local Ollama (uses stream: true so HTTP headers arrive immediately and slow CPU models never hit Undici headersTimeout)
  if (await isOllamaRunning()) {
    const baseUrl = getOllamaBaseUrl();
    const ollamaModel = aiConfig?.model || settings['default_model'] || 'qwen2.5-coder:3b';
    try {
      const resp = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          model: ollamaModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          keep_alive: '30m',
          options: { num_ctx: 6144, num_predict: 3072, temperature: 0.2 },
          stream: true
        })
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`Ollama returned HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`);
      }
      if (!resp.body) {
        const data = (await resp.json()) as any;
        return data?.message?.content || '';
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed?.message?.content) fullText += parsed.message.content;
          } catch {}
        }
      }
      if (buffer.trim()) {
        try {
          const parsed = JSON.parse(buffer);
          if (parsed?.message?.content) fullText += parsed.message.content;
        } catch {}
      }
      return fullText;
    } catch (err: any) {
      const causeMsg = err?.cause?.message || err?.cause?.code || '';
      throw new Error(`Ollama request failed (${ollamaModel}): ${err?.message || 'fetch failed'}${causeMsg ? ` [${causeMsg}]` : ''}`);
    }
  }

  throw new Error('No active AI provider available (configure a Cloud API key or start local Ollama).');
}

function extractCodeBlocks(markdown: string): Array<{ filename: string; content: string }> {
  const files: Array<{ filename: string; content: string }> = [];
  const regex = /```(?:hcl|terraform|tf|yaml|yml|json|sh|bash)?\s*\n([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(markdown)) !== null) {
    const code = m[1];
    if (!code?.trim()) continue;

    // Split multi-file blocks if a smaller model lumped multiple files into one code block
    const fileHeaderRegex = /^(?:#|\/\/|\/\*|<!--)\s*([a-zA-Z0-9_\-\.\/]+\.(?:tf|yaml|yml|json|hcl|sh))(?:\s*\(.*?\))?\s*$/i;
    const blockLines = code.split('\n');
    const splitIndices: Array<{ lineIndex: number; filename: string }> = [];
    for (let j = 0; j < blockLines.length; j++) {
      const matchHeader = blockLines[j].trim().match(fileHeaderRegex);
      if (matchHeader) {
        splitIndices.push({ lineIndex: j, filename: matchHeader[1].trim() });
      }
    }

    if (splitIndices.length > 1) {
      for (let s = 0; s < splitIndices.length; s++) {
        const startLine = splitIndices[s].lineIndex;
        const endLine = s + 1 < splitIndices.length ? splitIndices[s + 1].lineIndex : blockLines.length;
        const chunk = blockLines.slice(startLine, endLine).join('\n').trim();
        const fName = splitIndices[s].filename;
        if (chunk && !files.some((f) => f.filename === fName)) {
          files.push({ filename: fName, content: chunk });
        }
      }
      continue;
    }

    const firstLine = code.trim().split('\n')[0].trim();
    const match = firstLine.match(/^(?:#|\/\/)\s*([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)/);
    let filename = match ? match[1].trim() : '';
    if (!filename) {
      if (code.includes('required_providers')) filename = 'providers.tf';
      else if (code.includes('variable "') && !code.includes('resource "')) filename = 'variables.tf';
      else if (code.includes('output "') && !code.includes('resource "')) filename = 'outputs.tf';
      else if (code.includes('resource "') || code.includes('module "')) filename = 'main.tf';
      else if (code.includes('apiVersion:') && code.includes('kind:')) filename = 'k8s/deployment.yaml';
      else if (code.includes('on:') && code.includes('jobs:')) filename = '.github/workflows/deploy.yml';
    }
    if (filename && !files.some((f) => f.filename === filename)) {
      files.push({ filename, content: code });
    }
  }
  return files;
}

export async function generateBestPracticeQuestions(
  prompt: string,
  aiConfig?: AutopilotAiConfig
): Promise<BestPracticeQuestion[]> {
  const { usesKubernetes, usesCicd } = detectCloudAndK8s(prompt);
  const requiredCats = ['"Terraform Layout & State"', '"Network & IAM Security"', '"FinOps & Cost Tier"'];
  if (usesCicd) requiredCats.push('"CI/CD Pipeline"');
  if (usesKubernetes) requiredCats.push('"Kubernetes / Containers"');

  const sys =
    'You are a Principal IaC & DevOps Architect for TerraMind (Terraform/OpenTofu, FinOps, Kubernetes, CI/CD). ' +
    `Return ONLY a strict JSON array (no prose) of ${requiredCats.length} Infrastructure-as-Code decision questions tailored to this exact request. ` +
    `REQUIRED CATEGORIES: ${requiredCats.join(', ')}. ` +
    'ONLY include CI/CD or Kubernetes questions if explicitly listed in REQUIRED CATEGORIES; do NOT waste questions on CI/CD or Kubernetes for Terraform-only module requests. ' +
    'FORBIDDEN: NEVER suggest manual cloud portal clicks, manual az/aws CLI uploads, or frontend image/asset optimization. ' +
    'Each item: {"id":"snake_case","category":"Short Category","question":"...","recommendedOptionId":"opt_id","options":[{"id":"opt_id","label":"Short Label","description":"1-line IaC tradeoff"}]}.';
  try {
    const raw = await invokeLlmOnce(sys, `Infrastructure request: ${prompt}`, aiConfig);
    return parseQuestionsJson(raw, prompt);
  } catch {
    return buildFallbackQuestions(prompt);
  }
}

export async function analyzeAndCreateRun(params: {
  prompt: string;
  userId?: string;
  workspaceId?: string;
  aiConfig?: AutopilotAiConfig;
}): Promise<{ runId: string; questions: BestPracticeQuestion[] }> {
  const runId = `ap-${randomUUID().slice(0, 8)}`;
  const questions = await generateBestPracticeQuestions(params.prompt, params.aiConfig);
  createAutopilotRun({
    id: runId,
    userId: params.userId,
    workspaceId: params.workspaceId,
    prompt: params.prompt,
    status: 'questions_ready',
    questionsJson: JSON.stringify(questions)
  });
  return { runId, questions };
}

function normalizeAutopilotFilename(
  rawFilename: string,
  domain: 'terraform' | 'finops' | 'k8s' | 'cicd',
  projectFolder: string,
  index = 0
): string {
  let clean = rawFilename.replace(/\\/g, '/').replace(/^(\.\/|workspace\/)/i, '').replace(/^\/+/, '');
  if (clean.startsWith(`${projectFolder}/`)) {
    clean = clean.slice(projectFolder.length + 1);
  }
  clean = clean.replace(/^autopilot-[a-z0-9-]+\//i, '');

  if (domain === 'terraform') {
    clean = clean.replace(/^terraform\//i, '');
    return `${projectFolder}/terraform/${clean || 'main.tf'}`;
  }
  if (domain === 'finops') {
    return `${projectFolder}/finops/FINOPS_REPORT.md`;
  }
  if (domain === 'k8s') {
    clean = clean.replace(/^(k8s|kubernetes)\//i, '');
    return `${projectFolder}/k8s/${clean || 'deployment.yaml'}`;
  }
  // cicd
  clean = clean.replace(/^(cicd|\.github\/workflows)\//i, '');
  const base = clean.split('/').pop() || 'pipeline.yml';
  if (index === 0 || base === 'deploy.yml' || base === 'ci.yml' || base === 'terraform.yml') {
    return `${projectFolder}/CICD/pipeline.yml`;
  }
  return `${projectFolder}/CICD/${base}`;
}

export function buildExecutionPlan(
  runId: string,
  options: { answers?: Record<string, string>; skipAll?: boolean }
): { run: AutopilotRunRow; tasks: AutopilotTaskRow[]; manifest: HandoffManifest } {
  const run = getAutopilotRun(runId);
  if (!run) throw new Error(`Autopilot run ${runId} not found`);

  const existingTasks = getAutopilotTasksByRun(runId);
  const questions: BestPracticeQuestion[] = JSON.parse(run.questions_json || '[]');
  const resolvedAnswers: Record<string, string> = {};

  const skippedDomains = new Set<string>();
  for (const q of questions) {
    const rawChoice = options.answers?.[q.id];
    if (!options.skipAll && rawChoice === '__skip__') {
      resolvedAnswers[q.id] = '__skip__';
      const catLower = `${q.id} ${q.category}`.toLowerCase();
      if (catLower.includes('cicd') || catLower.includes('ci/cd') || catLower.includes('pipeline')) {
        skippedDomains.add('cicd-pipeline-engineer');
      } else if (catLower.includes('k8s') || catLower.includes('kubernetes') || catLower.includes('container')) {
        skippedDomains.add('k8s-gitops-engineer');
      } else if (catLower.includes('finops') || catLower.includes('cost')) {
        skippedDomains.add('finops-optimizer');
      } else {
        resolvedAnswers[q.id] = q.recommendedOptionId;
      }
    } else {
      const chosen = !options.skipAll && rawChoice ? rawChoice : q.recommendedOptionId;
      resolvedAnswers[q.id] = chosen;
    }
  }

  const detected = detectCloudAndK8s(run.prompt);
  const proj = run.workspace_id ? getProjectById(run.workspace_id) : undefined;
  const projectFolder = proj?.name ? slugifyProjectFolder(proj.name) : 'Default-Project';

  const manifest: HandoffManifest = {
    projectFolder,
    cloudProvider: detected.cloudProvider,
    region: detected.region,
    usesKubernetes: detected.usesKubernetes,
    selectedOptions: resolvedAnswers,
    filesCreated: []
  };

  updateAutopilotRun(runId, {
    status: 'running',
    answers_json: JSON.stringify(resolvedAnswers),
    handoff_manifest_json: JSON.stringify(manifest)
  });

  if (existingTasks.length > 0) {
    return { run: getAutopilotRun(runId)!, tasks: existingTasks, manifest };
  }

  const taskDefs = [
    {
      agentId: 'terraform-devops-expert',
      stepOrder: 1,
      title: 'Scaffold, Format, Validate & Plan Terraform IaC',
      status: 'pending' as const
    },
    {
      agentId: 'finops-optimizer',
      stepOrder: 2,
      title: 'FinOps Cost Analysis & Rightsizing Optimization',
      status: skippedDomains.has('finops-optimizer') ? ('skipped' as const) : ('pending' as const)
    },
    {
      agentId: 'k8s-gitops-engineer',
      stepOrder: 3,
      title: 'Kubernetes & GitOps Manifests',
      status: detected.usesKubernetes && !skippedDomains.has('k8s-gitops-engineer') ? ('pending' as const) : ('skipped' as const)
    },
    {
      agentId: 'cicd-pipeline-engineer',
      stepOrder: 4,
      title: 'CI/CD Pipeline & Security Gate Workflow',
      status: detected.usesCicd && !skippedDomains.has('cicd-pipeline-engineer') ? ('pending' as const) : ('skipped' as const)
    }
  ];

  const tasks = taskDefs.map((t) =>
    createAutopilotTask({
      id: `${runId}-t${t.stepOrder}`,
      runId,
      agentId: t.agentId,
      stepOrder: t.stepOrder,
      title: t.title,
      status: t.status
    })
  );

  return { run: getAutopilotRun(runId)!, tasks, manifest };
}

const activeRunLocks = new Set<string>();

export async function executeRun(runId: string, aiConfig?: AutopilotAiConfig): Promise<void> {
  if (activeRunLocks.has(runId)) return;
  activeRunLocks.add(runId);

  let proc: ReturnType<typeof registerProcess> | null = null;
  try {
    const run = getAutopilotRun(runId);
    if (!run) return;

    proc = registerProcess({
      id: runId,
      kind: 'autopilot',
      label: run.prompt || 'Autopilot run',
      provider: aiConfig?.provider,
      model: aiConfig?.model,
      onStop: () => {
        updateAutopilotRun(runId, { status: 'failed' });
        emitRunEvent({ type: 'task_failed', runId, message: 'Autopilot run stopped by user.' });
      }
    });

    let manifest: HandoffManifest = JSON.parse(run.handoff_manifest_json || '{}');
    const tasks = getAutopilotTasksByRun(runId);

    const logTask = (taskId: string, agentId: string, msg: string) => {
      appendAutopilotTaskLog(taskId, msg);
      emitRunEvent({ type: 'task_log', runId, taskId, agentId, message: msg });
    };

    for (const task of tasks) {
      if (proc.signal.aborted) {
        updateAutopilotRun(runId, { status: 'failed' });
        return;
      }
      if (task.status === 'completed' || task.status === 'skipped') continue;
      if (task.status === 'awaiting_approval') {
        updateAutopilotRun(runId, { status: 'awaiting_approval' });
        emitRunEvent({ type: 'approval_required', runId, taskId: task.id, agentId: task.agent_id, message: 'Awaiting human approval before live deployment.' });
        return;
      }

      updateAutopilotTask(task.id, { status: 'running', error: '' });
      emitRunEvent({ type: 'task_started', runId, taskId: task.id, agentId: task.agent_id, message: task.title });

      try {
        const promptAgentId = AGENT_PROMPT_MAP[task.agent_id] || 'agent_tf-devops-expert';
        const sysPrompt = buildSystemPrompt(promptAgentId, undefined, undefined, { compact: aiConfig?.provider === 'ollama' });
        const artifacts: string[] = [];

        if (task.agent_id === 'terraform-devops-expert') {
          const tfDir = `${manifest.projectFolder}/terraform`;
          const wantsModules =
            /\b(modules?|separate|private|reusable)\b/i.test(run.prompt) ||
            manifest.selectedOptions?.state_structure === 'modular_remote' ||
            manifest.selectedOptions?.state_structure === 'env_modules';
          logTask(task.id, task.agent_id, `Generating ${manifest.cloudProvider.toUpperCase()} Terraform code in ${tfDir}/...`);
          const layoutInstruction = wantsModules
            ? `FOLLOW STRICT MODULE-BASED FOLDER SEPARATION:\n` +
              `- Create a SEPARATE subfolder under ${tfDir}/modules/<service>/ for EACH distinct service/module (e.g. # ${tfDir}/modules/sns/main.tf, # ${tfDir}/modules/sns/variables.tf, # ${tfDir}/modules/sns/outputs.tf and # ${tfDir}/modules/s3/main.tf, # ${tfDir}/modules/s3/variables.tf, # ${tfDir}/modules/s3/outputs.tf).\n` +
              `- NEVER merge separate services/modules into a single main.tf.\n` +
              `- Include comprehensive optional variables with defaults, types, descriptions, and validation blocks inside each module's variables.tf.\n` +
              `- Also output root wiring files: # ${tfDir}/providers.tf, # ${tfDir}/variables.tf, # ${tfDir}/main.tf (calling each module via source = "./modules/<service>"), and # ${tfDir}/outputs.tf.`
            : `You MUST output 4 separate code blocks: # ${tfDir}/providers.tf, # ${tfDir}/variables.tf, # ${tfDir}/main.tf (with real resource blocks!), and # ${tfDir}/outputs.tf.`;

          const userPrompt =
            `AUTOPILOT EXECUTION MODE (DO NOT ASK QUESTIONS — GENERATE ALL FILES NOW).\n` +
            `Build the complete Terraform configuration for: "${run.prompt}".\n` +
            `Target folder: ${tfDir}/ (put exact path on line 1 of each separate code block).\n` +
            `Selected architecture decisions: ${JSON.stringify(manifest.selectedOptions)}.\n` +
            layoutInstruction;

          const llmOut = await invokeLlmOnce(sysPrompt, userPrompt, aiConfig, proc.signal);
          let blocks = extractCodeBlocks(llmOut);

          // Ensure main.tf / actual resource blocks were generated (common issue with smaller local models)
          const hasResources = blocks.some((b) => b.content.includes('resource "') || b.content.includes('module "'));
          if (!hasResources) {
            logTask(task.id, task.agent_id, 'No resource blocks detected yet — requesting main.tf, variables.tf, and outputs.tf...');
            const followUp =
              `You only output providers/boilerplate without actual infrastructure resources. ` +
              `Immediately output separate complete code blocks for # ${tfDir}/variables.tf, # ${tfDir}/main.tf (with real Terraform resource blocks for "${run.prompt}"), and # ${tfDir}/outputs.tf.`;
            const followOut = await invokeLlmOnce(sysPrompt, followUp, aiConfig, proc.signal);
            const extraBlocks = extractCodeBlocks(followOut);
            for (const eb of extraBlocks) {
              if (!blocks.some((b) => b.filename === eb.filename)) {
                blocks.push(eb);
              }
            }
          }
          for (const b of blocks) {
            const targetPath = normalizeAutopilotFilename(b.filename, 'terraform', manifest.projectFolder);
            const w = await writeWorkspaceFile(targetPath, b.content, { skipVerify: true });
            artifacts.push(w.relPath);
            if (!manifest.filesCreated.includes(w.relPath)) manifest.filesCreated.push(w.relPath);
            emitRunEvent({ type: 'file_written', runId, taskId: task.id, agentId: task.agent_id, file: w.relPath });
          }
          logTask(task.id, task.agent_id, `Saved ${artifacts.length} file(s) in ${tfDir}/. Running fmt, validate, Trivy, Infracost & plan...`);

          let verifyRes = await verifyWorkspaceFile(artifacts[0] || tfDir);
          let retries = 0;
          while (!verifyRes.validate.success && retries < 2) {
            retries++;
            logTask(task.id, task.agent_id, `Validation found ${verifyRes.validate.errorCount} error(s). Auto-fixing (${retries}/2)...`);
            const fixOut = await invokeLlmOnce(
              sysPrompt,
              `Fix these Terraform validation JSON errors and output corrected complete files:\n\`\`\`json\n${JSON.stringify(verifyRes.validate.diagnostics)}\n\`\`\``,
              aiConfig,
              proc.signal
            );
            const fixBlocks = extractCodeBlocks(fixOut);
            for (const fb of fixBlocks) {
              const targetPath = normalizeAutopilotFilename(fb.filename, 'terraform', manifest.projectFolder);
              const w = await writeWorkspaceFile(targetPath, fb.content, { skipVerify: true });
              if (!artifacts.includes(w.relPath)) artifacts.push(w.relPath);
            }
            verifyRes = await verifyWorkspaceFile(artifacts[0] || tfDir);
          }

          manifest.planSummary = verifyRes.plan.summary;
          manifest.costSummary = verifyRes.infracost.totalMonthlyCost || '$0.00';
          manifest.applySkipped = true;
          logTask(
            task.id,
            task.agent_id,
            `Pre-flight complete: validate=${verifyRes.validate.success ? 'PASS' : 'WARN'}, trivy=${verifyRes.trivy?.issueCount ?? 0} issue(s), plan=${verifyRes.plan.summary}, est=${manifest.costSummary}/mo (apply left for engineer)`
          );
        }

        if (task.agent_id === 'finops-optimizer') {
          logTask(task.id, task.agent_id, `Analyzing ${manifest.filesCreated.length} workspace file(s) for cost & rightsizing...`);
          const userPrompt =
            `Review the Terraform project in ${manifest.projectFolder}/terraform/ for: "${run.prompt}".\n` +
            `Current files: ${manifest.filesCreated.join(', ')}. Current est: ${manifest.costSummary || 'N/A'}.\n` +
            `Selected FinOps preference: ${manifest.selectedOptions.finops_controls || 'graviton_rightsized'}.\n` +
            `Provide a concise monthly cost comparison and rightsizing report.`;

          const finopsOut = await invokeLlmOnce(sysPrompt, userPrompt, aiConfig, proc.signal);
          const reportPath = normalizeAutopilotFilename('FINOPS_REPORT.md', 'finops', manifest.projectFolder);
          const reportRes = await writeWorkspaceFile(reportPath, finopsOut, { skipVerify: true });
          artifacts.push(reportRes.relPath);
          if (!manifest.filesCreated.includes(reportRes.relPath)) manifest.filesCreated.push(reportRes.relPath);
          emitRunEvent({ type: 'file_written', runId, taskId: task.id, agentId: task.agent_id, file: reportRes.relPath });
          logTask(task.id, task.agent_id, `Generated ${reportRes.relPath}.`);
        }

        if (task.agent_id === 'k8s-gitops-engineer') {
          logTask(task.id, task.agent_id, `Scaffolding Kubernetes & GitOps manifests in ${manifest.projectFolder}/k8s/...`);
          const userPrompt =
            `Generate production Kubernetes / Helm manifests for: "${run.prompt}".\n` +
            `Handoff context: cloud=${manifest.cloudProvider}, region=${manifest.region}, existing files=${manifest.filesCreated.join(', ')}.\n` +
            `Put exact path on line 1 of each YAML block under ${manifest.projectFolder}/k8s/ (e.g. # ${manifest.projectFolder}/k8s/deployment.yaml).`;

          const k8sOut = await invokeLlmOnce(sysPrompt, userPrompt, aiConfig, proc.signal);
          const blocks = extractCodeBlocks(k8sOut);
          for (const b of blocks) {
            const targetPath = normalizeAutopilotFilename(b.filename, 'k8s', manifest.projectFolder);
            const w = await writeWorkspaceFile(targetPath, b.content, { skipVerify: true });
            artifacts.push(w.relPath);
            if (!manifest.filesCreated.includes(w.relPath)) manifest.filesCreated.push(w.relPath);
            emitRunEvent({ type: 'file_written', runId, taskId: task.id, agentId: task.agent_id, file: w.relPath });
          }
          const kc = await runKubeconform(artifacts[0]);
          logTask(task.id, task.agent_id, kc.installed ? kc.output : `Saved ${artifacts.length} K8s manifest(s).`);
        }

        if (task.agent_id === 'cicd-pipeline-engineer') {
          logTask(task.id, task.agent_id, `Generating CI/CD pipeline in ${manifest.projectFolder}/CICD/...`);
          const userPrompt =
            `Generate a complete CI/CD pipeline for: "${run.prompt}".\n` +
            `Handoff context: cloud=${manifest.cloudProvider}, files=${manifest.filesCreated.join(', ')}.\n` +
            `Put exact path on line 1 (e.g. # ${manifest.projectFolder}/CICD/pipeline.yml).`;

          const cicdOut = await invokeLlmOnce(sysPrompt, userPrompt, aiConfig, proc.signal);
          const blocks = extractCodeBlocks(cicdOut);
          for (let idx = 0; idx < blocks.length; idx++) {
            const b = blocks[idx];
            const targetPath = normalizeAutopilotFilename(b.filename, 'cicd', manifest.projectFolder, idx);
            const w = await writeWorkspaceFile(targetPath, b.content, { skipVerify: true });
            artifacts.push(w.relPath);
            if (!manifest.filesCreated.includes(w.relPath)) manifest.filesCreated.push(w.relPath);
            emitRunEvent({ type: 'file_written', runId, taskId: task.id, agentId: task.agent_id, file: w.relPath });
          }
          const al = await runActionlint(artifacts[0]);
          logTask(task.id, task.agent_id, al.installed ? al.output : `Saved ${artifacts.length} CI/CD workflow file(s).`);
          await runStructuredVerificationForFiles(artifacts);
        }

        updateAutopilotTask(task.id, {
          status: 'completed',
          artifacts_json: JSON.stringify(artifacts)
        });
        updateAutopilotRun(runId, { handoff_manifest_json: JSON.stringify(manifest) });
        emitRunEvent({ type: 'task_completed', runId, taskId: task.id, agentId: task.agent_id, data: { artifacts } });
      } catch (err: any) {
        const errMsg = err?.message || 'Task execution failed';
        updateAutopilotTask(task.id, { status: 'failed', error: errMsg });
        updateAutopilotRun(runId, { status: 'failed' });
        logTask(task.id, task.agent_id, `Error: ${errMsg}`);
        emitRunEvent({ type: 'task_failed', runId, taskId: task.id, agentId: task.agent_id, message: errMsg });
        return;
      }
    }

    updateAutopilotRun(runId, { status: 'completed', handoff_manifest_json: JSON.stringify(manifest) });
    emitRunEvent({ type: 'run_completed', runId, message: 'All Autopilot agents completed.', data: manifest });
  } finally {
    proc?.finish();
    activeRunLocks.delete(runId);
  }
}

export async function approveTask(
  runId: string,
  taskId: string,
  options?: { skipApply?: boolean; aiConfig?: AutopilotAiConfig }
): Promise<AutopilotTaskRow> {
  const task = getAutopilotTask(taskId);
  const run = getAutopilotRun(runId);
  if (!task || !run || task.run_id !== runId) {
    throw new Error('Autopilot task not found');
  }
  if (task.status !== 'awaiting_approval') {
    throw new Error(`Task ${taskId} is not awaiting approval (current status: ${task.status})`);
  }

  const manifest: HandoffManifest = JSON.parse(run.handoff_manifest_json || '{}');

  if (options?.skipApply) {
    manifest.applySkipped = true;
    appendAutopilotTaskLog(taskId, 'Human gate: Approved without live terraform apply (dry-run mode).');
    emitRunEvent({ type: 'task_log', runId, taskId, agentId: task.agent_id, message: 'Approved (skipped live apply).' });
  } else {
    appendAutopilotTaskLog(taskId, 'Human gate: Approved! Executing terraform apply...');
    const effectiveDir = await resolveEffectiveDirectory(manifest.projectFolder);
    const tfBin = getTfBinary();
    try {
      const res = await execInWorkspace(`${tfBin} apply -auto-approve -no-color`, effectiveDir, process.env, { allowNetwork: true, timeoutMs: 120000 });
      appendAutopilotTaskLog(taskId, res.stdout.slice(0, 1500) || 'terraform apply completed.');
    } catch (err: any) {
      const msg = (err.stderr || err.message || 'apply failed').slice(0, 500);
      appendAutopilotTaskLog(taskId, `terraform apply failed: ${msg}`);
      updateAutopilotTask(taskId, { status: 'failed', error: msg });
      updateAutopilotRun(runId, { status: 'failed' });
      emitRunEvent({ type: 'task_failed', runId, taskId, agentId: task.agent_id, message: msg });
      return getAutopilotTask(taskId)!;
    }
  }

  const updated = updateAutopilotTask(taskId, { status: 'completed' })!;
  updateAutopilotRun(runId, { status: 'running', handoff_manifest_json: JSON.stringify(manifest) });
  emitRunEvent({ type: 'task_completed', runId, taskId, agentId: task.agent_id });

  // Resume remaining tasks asynchronously
  executeRun(runId, options?.aiConfig).catch((e) => console.error('[Autopilot] Resume error:', e));
  return updated;
}

export async function retryTask(runId: string, taskId: string, aiConfig?: AutopilotAiConfig): Promise<AutopilotTaskRow> {
  const task = getAutopilotTask(taskId);
  const run = getAutopilotRun(runId);
  if (!task || !run || task.run_id !== runId) {
    throw new Error('Autopilot task not found');
  }
  const updated = updateAutopilotTask(taskId, { status: 'pending', error: '' })!;
  updateAutopilotRun(runId, { status: 'running' });
  executeRun(runId, aiConfig).catch((e) => console.error('[Autopilot] Retry error:', e));
  return updated;
}

import React, { useState, useEffect, useRef } from 'react';
import { formatCost, useDisplayCurrency } from '../utils/currency';

interface BestPracticeOption {
  id: string;
  label: string;
  description: string;
}

interface BestPracticeQuestion {
  id: string;
  category: string;
  question: string;
  recommendedOptionId: string;
  options: BestPracticeOption[];
}

interface AutopilotTask {
  id: string;
  run_id: string;
  agent_id: string;
  step_order: number;
  title: string;
  status: 'pending' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'skipped';
  logs: string;
  artifacts_json: string;
  error: string;
}

interface AutopilotRun {
  id: string;
  prompt: string;
  status: 'intake' | 'questions_ready' | 'running' | 'awaiting_approval' | 'completed' | 'failed';
  handoff_manifest_json: string;
  created_at: string;
}

interface AutopilotViewProps {
  theme: 'light' | 'dark';
  provider: 'ollama' | 'cloud';
  model: string;
  workspaceId?: string;
  currentUser?: { id: string; username: string } | null;
  externalRunId?: string | null;
  onClose: () => void;
  onOpenWorkspaceAudit: () => void;
  onWorkspaceUpdated: () => void;
}

const STARTER_TEMPLATES = [
  {
    icon: '☸️',
    title: 'AWS EKS + RDS + GitOps',
    prompt: 'Build a production AWS EKS cluster with 3-tier VPC, encrypted RDS PostgreSQL, Helm chart, and GitHub Actions OIDC CI/CD pipeline.'
  },
  {
    icon: '☁️',
    title: 'OCI OKE + Autonomous DB',
    prompt: 'Create an Oracle Cloud (OCI) OKE Kubernetes cluster with VCN, Autonomous Database, FinOps cost optimization, and CI/CD pipeline.'
  },
  {
    icon: '🔷',
    title: 'Azure AKS + CI/CD',
    prompt: 'Deploy an Azure AKS cluster with VNet, Azure PostgreSQL, hardened Kubernetes manifests, and GitHub Actions workflow.'
  },
  {
    icon: '🌐',
    title: 'AWS 3-Tier VPC + S3',
    prompt: 'Provision a secure AWS 3-tier VPC with public/private subnets, NAT gateway, KMS-encrypted S3 bucket, and CI/CD validation pipeline.'
  }
];

const AGENT_META: Record<string, { name: string; role: string; icon: string; darkIcon: string }> = {
  'terraform-devops-expert': {
    name: 'Terraform DevOps',
    role: 'IaC Architect',
    icon: '/agents/Terraform.png',
    darkIcon: '/agents/terraform_dark.png'
  },
  'finops-optimizer': {
    name: 'FinOps Optimizer',
    role: 'Cloud Economist',
    icon: '/agents/FinOps.png',
    darkIcon: '/agents/FinOps_dark.png'
  },
  'k8s-gitops-engineer': {
    name: 'Kubernetes Platform',
    role: 'K8s & GitOps',
    icon: '/agents/K8s.png',
    darkIcon: '/agents/k8s_dark.png'
  },
  'cicd-pipeline-engineer': {
    name: 'CI/CD Engineer',
    role: 'DevSecOps Pipeline',
    icon: '/agents/CICD.png',
    darkIcon: '/agents/CICD_dark.png'
  }
};

const STATUS_STYLE: Record<string, { label: string; bg: string; color: string }> = {
  pending: { label: 'Pending', bg: 'var(--hover)', color: 'var(--muted)' },
  running: { label: 'Running', bg: 'rgba(59,130,246,0.16)', color: '#3b82f6' },
  awaiting_approval: { label: 'Needs Approval', bg: 'rgba(245,158,11,0.18)', color: '#f59e0b' },
  completed: { label: 'Done', bg: 'rgba(16,185,129,0.16)', color: '#10b981' },
  failed: { label: 'Failed', bg: 'rgba(239,68,68,0.16)', color: '#ef4444' },
  skipped: { label: 'Skipped', bg: 'var(--hover)', color: 'var(--muted)' }
};

export const AutopilotView: React.FC<AutopilotViewProps> = ({
  theme,
  provider: initialProvider,
  model: initialModel,
  workspaceId,
  currentUser,
  externalRunId,
  onClose,
  onOpenWorkspaceAudit,
  onWorkspaceUpdated
}) => {
  const [stage, setStage] = useState<'intake' | 'questions' | 'execution'>('intake');
  const [prompt, setPrompt] = useState('');
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [apProvider, setApProvider] = useState<'ollama' | 'cloud'>(initialProvider);
  const [apModel, setApModel] = useState<string>(initialModel);
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [cloudModels, setCloudModels] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [runId, setRunId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<BestPracticeQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [run, setRun] = useState<AutopilotRun | null>(null);
  const [tasks, setTasks] = useState<AutopilotTask[]>([]);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [pastRuns, setPastRuns] = useState<AutopilotRun[]>([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [viewingFile, setViewingFile] = useState<{ name: string; content: string } | null>(null);
  const [analyzeElapsed, setAnalyzeElapsed] = useState(0);
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});
  const [customErrors, setCustomErrors] = useState<Record<string, string>>({});
  const currency = useDisplayCurrency();
  const analyzeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!analyzing) {
      setAnalyzeElapsed(0);
      return;
    }
    const timer = window.setInterval(() => setAnalyzeElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [analyzing]);

  const validateCustomChoice = (raw: string): { valid: boolean; value: string; error?: string } => {
    const trimmed = raw.trim();
    if (trimmed.length < 4) {
      return { valid: false, value: trimmed, error: 'Enter at least 4 characters describing your requirement.' };
    }
    if (trimmed.length > 240) {
      return { valid: false, value: trimmed, error: 'Keep custom requirement under 240 characters.' };
    }
    if (/[;&|`$<>\\]|rm\s+-rf/i.test(trimmed)) {
      return { valid: false, value: trimmed, error: 'Remove unsafe characters (;, &, |, `, $, <, >, \\).' };
    }
    return { valid: true, value: trimmed };
  };

  const handleApplyCustom = (questionId: string) => {
    const res = validateCustomChoice(customInputs[questionId] || '');
    if (!res.valid) {
      setCustomErrors((prev) => ({ ...prev, [questionId]: res.error || 'Invalid input' }));
      return;
    }
    setCustomErrors((prev) => {
      const next = { ...prev };
      delete next[questionId];
      return next;
    });
    setAnswers((prev) => ({ ...prev, [questionId]: `custom: ${res.value}` }));
  };

  const handleViewArtifact = async (filename: string) => {
    try {
      const res = await fetch(`/api/workspace/file?filename=${encodeURIComponent(filename)}`);
      if (res.ok) {
        const data = await res.json();
        setViewingFile({ name: data.name || filename, content: data.content || '' });
      }
    } catch {}
  };

  const esRef = useRef<EventSource | null>(null);

  const authHeaders = (): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (currentUser?.id) h['x-user-id'] = currentUser.id;
    return h;
  };

  useEffect(() => {
    fetch('/api/models')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        const locals: string[] = d.localModels || [];
        const clouds: string[] = d.cloudModels || [];
        setLocalModels(locals);
        setCloudModels(clouds);
        if (!apModel) {
          if (apProvider === 'ollama' && locals.length > 0) setApModel(locals[0]);
          else if (apProvider === 'cloud' && clouds.length > 0) setApModel(clouds[0]);
        }
      })
      .catch(() => {});

    fetch('/api/autopilot/runs', { headers: currentUser?.id ? { 'x-user-id': currentUser.id } : {} })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.runs) {
          setPastRuns(d.runs);
          const savedId = sessionStorage.getItem('terramind_autopilot_run_id');
          if (savedId) {
            handleLoadPastRun(savedId);
          } else {
            const activeRun = (d.runs as AutopilotRun[]).find((r) => r.status === 'running');
            if (activeRun) handleLoadPastRun(activeRun.id);
          }
        }
      })
      .catch(() => {});

    return () => {
      esRef.current?.close();
    };
  }, [currentUser?.id]);

  useEffect(() => {
    if (externalRunId && externalRunId !== runId) {
      handleLoadPastRun(externalRunId);
    }
  }, [externalRunId]);

  const connectStream = (id: string) => {
    esRef.current?.close();
    const es = new EventSource(`/api/autopilot/${id}/stream`);
    esRef.current = es;

    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.run) setRun(data.run);
        if (Array.isArray(data.tasks)) setTasks(data.tasks);
        if (data.type === 'file_written' || data.type === 'run_completed') {
          onWorkspaceUpdated();
        }
      } catch {}
    };
  };

  const handleStopAnalyze = () => {
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setAnalyzing(false);
  };

  const handleAnalyze = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!prompt.trim() || analyzing) return;
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await fetch('/api/autopilot/analyze', {
        method: 'POST',
        headers: authHeaders(),
        signal: controller.signal,
        body: JSON.stringify({ prompt: prompt.trim(), workspaceId, provider: apProvider, model: apModel })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to analyze request');

      setEditingPrompt(false);
      setRunId(data.runId);
      sessionStorage.setItem('terramind_autopilot_run_id', data.runId);
      const qs: BestPracticeQuestion[] = data.questions || [];
      setQuestions(qs);
      const defaults: Record<string, string> = {};
      qs.forEach((q) => {
        defaults[q.id] = q.recommendedOptionId;
      });
      setAnswers(defaults);
      setCustomInputs({});
      setCustomErrors({});
      setStage('questions');
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setError(err.message);
      }
    } finally {
      analyzeAbortRef.current = null;
      setAnalyzing(false);
    }
  };

  const handleStart = async (skipAll = false) => {
    if (!runId || starting) return;
    setStarting(true);
    setError(null);
    try {
      const res = await fetch(`/api/autopilot/${runId}/start`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ answers, skipAll, provider: apProvider, model: apModel })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start Autopilot');
      setRun(data.run);
      setTasks(data.tasks || []);
      setStage('execution');
      connectStream(runId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setStarting(false);
    }
  };

  const handleRetry = async (taskId: string) => {
    if (!runId || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/autopilot/${runId}/tasks/${taskId}/retry`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ provider: apProvider, model: apModel })
      });
      const data = await res.json();
      if (data.run) setRun(data.run);
      if (data.tasks) setTasks(data.tasks);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleLoadPastRun = async (id: string) => {
    try {
      const res = await fetch(`/api/autopilot/${id}`);
      if (!res.ok) return;
      const data = await res.json();
      setRunId(id);
      sessionStorage.setItem('terramind_autopilot_run_id', id);
      setRun(data.run);
      if (data.run?.prompt) setPrompt(data.run.prompt);
      if (data.run?.status === 'questions_ready') {
        const qs: BestPracticeQuestion[] = (() => { try { return JSON.parse(data.run.questions_json || '[]'); } catch { return []; } })();
        setQuestions(qs);
        const defaults: Record<string, string> = {};
        qs.forEach((q) => { defaults[q.id] = q.recommendedOptionId; });
        setAnswers(defaults);
        setStage('questions');
      } else {
        setTasks(data.tasks || []);
        setStage('execution');
        connectStream(id);
      }
    } catch {}
  };

  const manifest = run?.handoff_manifest_json ? (() => { try { return JSON.parse(run.handoff_manifest_json); } catch { return {}; } })() : {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto', padding: '24px', background: 'var(--bg)', color: 'var(--text)' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>🚀</span> TerraMind Autopilot
          </h2>
          <div style={{ fontSize: '13px', color: 'var(--muted)', marginTop: '3px' }}>
            Multi-agent DevOps project builder — orchestrates Terraform, FinOps, Kubernetes, and CI/CD.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {stage === 'execution' && manifest.costSummary && (
            <div
              title={`Projected Monthly Cost (${currency})`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                color: '#10b981',
                fontSize: '12.5px',
                fontWeight: 700
              }}
            >
              <span>💰 Est. Cost:</span>
              <span>{formatCost(manifest.costSummary, currency)}/mo</span>
            </div>
          )}
          {stage !== 'intake' && (
            <button
              type="button"
              className="tm-btn-filled-accent"
              onClick={() => {
                esRef.current?.close();
                sessionStorage.removeItem('terramind_autopilot_run_id');
                setStage('intake');
                setRunId(null);
                setTasks([]);
                setRun(null);
              }}
            >
              + New Autopilot Run
            </button>
          )}
          <button
            type="button"
            className="tm-btn-filled-neutral"
            onClick={onClose}
          >
            ← Back to Chat
          </button>
        </div>
      </div>

      {error && (
        <div style={{ padding: '10px 14px', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', border: '1px solid #ef4444', color: 'var(--text)', marginBottom: '16px', fontSize: '13px' }}>
          ⚠️ {error}
        </div>
      )}

      {/* Stage 1: Intake */}
      {stage === 'intake' && (
        <div style={{ maxWidth: '860px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <form onSubmit={handleAnalyze} style={{ background: 'var(--side)', border: '1px solid var(--border)', borderRadius: '12px', padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <label style={{ fontSize: '13px', fontWeight: 600 }}>Describe the infrastructure or platform you want to build:</label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g., Build a production AWS EKS cluster with 3-tier VPC, encrypted RDS PostgreSQL, Helm charts, and GitHub Actions OIDC CI/CD..."
              style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13.5px', resize: 'vertical' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ display: 'inline-flex', borderRadius: '8px', border: '1px solid var(--border)', overflow: 'hidden', background: 'var(--bg)' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setApProvider('ollama');
                      setApModel(localModels[0] || '');
                    }}
                    style={{
                      padding: '5px 10px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: 600,
                      background: apProvider === 'ollama' ? 'rgba(16,185,129,0.16)' : 'transparent',
                      color: apProvider === 'ollama' ? '#10b981' : 'var(--muted)'
                    }}
                  >
                    🖥️ Local
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setApProvider('cloud');
                      setApModel(cloudModels[0] || '');
                    }}
                    style={{
                      padding: '5px 10px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: 600,
                      background: apProvider === 'cloud' ? 'rgba(16,185,129,0.16)' : 'transparent',
                      color: apProvider === 'cloud' ? '#10b981' : 'var(--muted)'
                    }}
                  >
                    ☁️ Cloud AI
                  </button>
                </div>

                <select
                  value={apModel}
                  onChange={(e) => setApModel(e.target.value)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '7px',
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                    color: 'var(--text)',
                    fontSize: '12px',
                    maxWidth: '220px'
                  }}
                >
                  {(apProvider === 'ollama' ? localModels : cloudModels).length === 0 ? (
                    <option value="">{apProvider === 'ollama' ? 'No local models (pull in Settings)' : 'No cloud keys (add in Settings)'}</option>
                  ) : (
                    (apProvider === 'ollama' ? localModels : cloudModels).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {analyzing && (
                  <button
                    type="button"
                    onClick={handleStopAnalyze}
                    style={{ padding: '9px 14px', borderRadius: '8px', border: '1px solid rgba(239,68,68,0.45)', background: 'rgba(239,68,68,0.12)', color: '#ef4444', fontWeight: 700, fontSize: '13px', cursor: 'pointer' }}
                  >
                    ⏹ Stop
                  </button>
                )}
                <button
                  type="submit"
                  disabled={analyzing || !prompt.trim()}
                  style={{ padding: '9px 18px', borderRadius: '8px', border: 'none', background: '#10b981', color: '#fff', fontWeight: 700, fontSize: '13px', cursor: analyzing ? 'wait' : 'pointer', opacity: analyzing ? 0.85 : 1 }}
                >
                  {analyzing ? `⏳ Analyzing (${analyzeElapsed}s)...` : '✨ Generate Plan'}
                </button>
              </div>
            </div>
            {analyzing && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px', padding: '10px 12px', borderRadius: '8px', background: 'var(--bg)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', color: 'var(--muted)' }}>
                  <span>Generating IaC best-practice architecture options ({apModel || apProvider})...</span>
                  <span style={{ fontWeight: 600 }}>{analyzeElapsed}s</span>
                </div>
                <div style={{ width: '100%', height: '6px', borderRadius: '999px', background: 'var(--border)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(92, 18 + analyzeElapsed * 8)}%`,
                      height: '100%',
                      borderRadius: '999px',
                      background: 'linear-gradient(90deg, #10b981, #007aff)',
                      transition: 'width 0.8s ease'
                    }}
                  />
                </div>
              </div>
            )}
          </form>

          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: '10px' }}>
              Starter Blueprints
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
              {STARTER_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.title}
                  type="button"
                  onClick={() => setPrompt(tpl.prompt)}
                  style={{ textAlign: 'left', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--side)', color: 'var(--text)', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '4px' }}
                >
                  <div style={{ fontWeight: 700, fontSize: '13px' }}>{tpl.icon} {tpl.title}</div>
                  <div style={{ fontSize: '11.5px', color: 'var(--muted)', lineHeight: 1.4 }}>{tpl.prompt}</div>
                </button>
              ))}
            </div>
          </div>

          {pastRuns.length > 0 && (
            <div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: '8px' }}>
                Recent Autopilot Runs
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {pastRuns.slice(0, 5).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handleLoadPastRun(r.id)}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--side)', color: 'var(--text)', cursor: 'pointer', fontSize: '12.5px' }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '75%' }}>{r.prompt}</span>
                    <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase' }}>{r.status}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Active Prompt Bar (visible in Stage 2 & Stage 3 so user can see, edit, and resend) */}
      {stage !== 'intake' && (
        <div style={{ maxWidth: stage === 'questions' ? '880px' : '980px', width: '100%', margin: '0 auto 14px', background: 'var(--side)', border: '1px solid var(--border)', borderRadius: '10px', padding: '12px 14px' }}>
          {editingPrompt ? (
            <form onSubmit={handleAnalyze} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                style={{ width: '100%', padding: '9px 10px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" onClick={() => setEditingPrompt(false)} style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px', cursor: 'pointer' }}>
                  Cancel
                </button>
                {analyzing && (
                  <button type="button" onClick={handleStopAnalyze} style={{ padding: '5px 12px', borderRadius: '6px', border: '1px solid rgba(239,68,68,0.45)', background: 'rgba(239,68,68,0.12)', color: '#ef4444', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                    ⏹ Stop
                  </button>
                )}
                <button type="submit" disabled={analyzing || !prompt.trim()} style={{ padding: '5px 12px', borderRadius: '6px', border: 'none', background: '#10b981', color: '#fff', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                  {analyzing ? `Re-analyzing (${analyzeElapsed}s)...` : 'Resend & Re-analyze'}
                </button>
              </div>
              {analyzing && (
                <div style={{ width: '100%', height: '5px', borderRadius: '999px', background: 'var(--border)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(92, 18 + analyzeElapsed * 8)}%`,
                      height: '100%',
                      borderRadius: '999px',
                      background: 'linear-gradient(90deg, #10b981, #007aff)',
                      transition: 'width 0.8s ease'
                    }}
                  />
                </div>
              )}
            </form>
          ) : (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: '200px' }}>
                <div style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
                  Your Request · {apProvider === 'ollama' ? '🖥️ Local' : '☁️ Cloud'} {apModel ? `(${apModel})` : ''}
                </div>
                <div style={{ fontSize: '13px', marginTop: '2px', color: 'var(--text)' }}>{prompt || run?.prompt}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {manifest.projectFolder && (
                  <span style={{ fontSize: '11.5px', padding: '4px 9px', borderRadius: '6px', background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--muted)', fontFamily: 'monospace' }}>
                    📁 {manifest.projectFolder}/
                  </span>
                )}
                {manifest.costSummary && (
                  <span style={{ fontSize: '11.5px', fontWeight: 700, padding: '4px 10px', borderRadius: '6px', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.28)', color: '#10b981' }}>
                    💰 {formatCost(manifest.costSummary, currency)}/mo
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setEditingPrompt(true)}
                  style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '11.5px', cursor: 'pointer' }}
                >
                  ✏️ Edit &amp; Resend
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stage 2: Best-Practice Wizard */}
      {stage === 'questions' && (
        <div style={{ maxWidth: '880px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 700 }}>Best-Practice Architecture Decisions</div>
              <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>Customize options below or skip to use TerraMind's recommended production defaults.</div>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={() => handleStart(true)}
                disabled={starting}
                style={{ padding: '8px 14px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--side)', color: 'var(--text)', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' }}
              >
                Skip &amp; Use Best Practices
              </button>
              <button
                type="button"
                onClick={() => handleStart(false)}
                disabled={starting}
                style={{ padding: '8px 16px', borderRadius: '7px', border: 'none', background: '#10b981', color: '#fff', fontSize: '12.5px', fontWeight: 700, cursor: starting ? 'wait' : 'pointer' }}
              >
                {starting ? 'Launching...' : '🚀 Launch 4 Agents'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '12px' }}>
            {questions.map((q) => {
              const isSkipped = answers[q.id] === '__skip__';
              return (
                <div
                  key={q.id}
                  style={{
                    background: 'var(--side)',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    opacity: isSkipped ? 0.65 : 1
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#3b82f6', textTransform: 'uppercase' }}>{q.category}</div>
                    <button
                      type="button"
                      onClick={() =>
                        setAnswers((prev) => ({
                          ...prev,
                          [q.id]: isSkipped ? q.recommendedOptionId : '__skip__'
                        }))
                      }
                      style={{
                        padding: '2px 8px',
                        borderRadius: '5px',
                        border: '1px solid var(--border)',
                        background: isSkipped ? 'rgba(245,158,11,0.14)' : 'var(--bg)',
                        color: isSkipped ? '#f59e0b' : 'var(--muted)',
                        fontSize: '11px',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      {isSkipped ? 'Skipped · Undo' : 'Skip'}
                    </button>
                  </div>
                  <div style={{ fontSize: '13.5px', fontWeight: 600 }}>{q.question}</div>
                  {!isSkipped && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {q.options.map((opt) => {
                        const selected = answers[q.id] === opt.id;
                        const isRec = q.recommendedOptionId === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt.id }))}
                            style={{
                              textAlign: 'left',
                              padding: '8px 10px',
                              borderRadius: '7px',
                              border: selected ? '1.5px solid #10b981' : '1px solid var(--border)',
                              background: selected ? 'rgba(16,185,129,0.1)' : 'var(--bg)',
                              color: 'var(--text)',
                              cursor: 'pointer'
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12.5px', fontWeight: 600 }}>
                              <span>{opt.label}</span>
                              {isRec && <span style={{ fontSize: '10px', color: '#10b981', fontWeight: 700 }}>★ Recommended</span>}
                            </div>
                            {opt.description && <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>{opt.description}</div>}
                          </button>
                        );
                      })}
                      {/* Custom Validated Input */}
                      {(() => {
                        const isCustomSelected = (answers[q.id] || '').startsWith('custom: ');
                        const customErr = customErrors[q.id];
                        return (
                          <div
                            style={{
                              marginTop: '4px',
                              padding: '8px 10px',
                              borderRadius: '8px',
                              border: isCustomSelected ? '1.5px solid #10b981' : '1px dashed var(--border)',
                              background: isCustomSelected ? 'rgba(16,185,129,0.08)' : 'var(--bg)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px'
                            }}
                          >
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                              <input
                                type="text"
                                value={customInputs[q.id] || ''}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setCustomInputs((prev) => ({ ...prev, [q.id]: v }));
                                  if (customErr) {
                                    setCustomErrors((prev) => {
                                      const next = { ...prev };
                                      delete next[q.id];
                                      return next;
                                    });
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleApplyCustom(q.id);
                                  }
                                }}
                                placeholder="Or enter a custom requirement..."
                                style={{
                                  flex: 1,
                                  padding: '6px 9px',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border)',
                                  background: 'var(--card)',
                                  color: 'var(--text)',
                                  fontSize: '12px'
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => handleApplyCustom(q.id)}
                                style={{
                                  padding: '6px 10px',
                                  borderRadius: '6px',
                                  border: 'none',
                                  background: isCustomSelected ? '#10b981' : 'var(--accent)',
                                  color: '#fff',
                                  fontSize: '11.5px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {isCustomSelected ? '✓ Added' : 'Validate & Add'}
                              </button>
                            </div>
                            {customErr && (
                              <div style={{ fontSize: '11px', color: '#ef4444' }}>⚠️ {customErr}</div>
                            )}
                            {isCustomSelected && !customErr && (
                              <div style={{ fontSize: '11px', color: '#10b981', fontWeight: 600 }}>
                                ✓ Custom requirement added to workflow: {answers[q.id].replace(/^custom:\s*/, '')}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Stage 3: Live Multi-Agent Execution Board */}
      {stage === 'execution' && (
        <div style={{ maxWidth: '980px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Overall Pipeline Progress Bar */}
          {tasks.length > 0 && (() => {
            const total = tasks.length;
            const doneCount = tasks.filter((t) => t.status === 'completed' || t.status === 'skipped').length;
            const runningTask = tasks.find((t) => t.status === 'running');
            const failedTask = tasks.find((t) => t.status === 'failed');
            const pct = Math.min(100, Math.round(((doneCount + (runningTask ? 0.5 : 0)) / total) * 100));
            const runningMeta = runningTask ? (AGENT_META[runningTask.agent_id] || AGENT_META['terraform-devops-expert']) : null;
            return (
              <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: '12px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px', boxShadow: 'var(--mac-shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <div style={{ fontSize: '12.5px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>{failedTask ? '⚠️ Pipeline Stopped / Failed' : runningMeta ? `⚡ Running: ${runningMeta.name}` : '✅ Pipeline Complete'}</span>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', fontWeight: 500 }}>
                      ({doneCount}/{total} agents · {pct}%)
                    </span>
                  </div>
                  {runningTask && runId && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await fetch(`/api/processes/${encodeURIComponent(runId)}/stop`, { method: 'POST' });
                        } catch {}
                      }}
                      style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: '#ef4444', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}
                    >
                      ⏹ Stop Run
                    </button>
                  )}
                </div>
                <div style={{ width: '100%', height: '7px', borderRadius: '999px', background: 'var(--border)', overflow: 'hidden' }}>
                  <div
                    className={runningTask ? 'tm-progress-pulse' : undefined}
                    style={{
                      width: `${pct}%`,
                      height: '100%',
                      borderRadius: '999px',
                      background: failedTask ? '#ef4444' : 'linear-gradient(90deg, #10b981, #007aff)',
                      transition: 'width 0.45s ease'
                    }}
                  />
                </div>
              </div>
            );
          })()}

          {/* 4-Agent Pipeline Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
            {tasks.map((task) => {
              const meta = AGENT_META[task.agent_id] || AGENT_META['terraform-devops-expert'];
              const st = STATUS_STYLE[task.status] || STATUS_STYLE.pending;
              const artifacts: string[] = (() => { try { return JSON.parse(task.artifacts_json || '[]'); } catch { return []; } })();
              const logsOpen = expandedLogs[task.id] ?? (task.status === 'running' || task.status === 'failed');

              return (
                <div key={task.id} style={{ background: 'var(--side)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <img
                        src={theme === 'dark' ? meta.darkIcon : meta.icon}
                        alt=""
                        onError={(e) => {
                          (e.target as HTMLElement).style.display = 'none';
                        }}
                        style={{ width: '28px', height: '28px', borderRadius: '6px', objectFit: 'contain' }}
                      />
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 700 }}>{meta.name}</div>
                        <div style={{ fontSize: '11px', color: 'var(--muted)' }}>{meta.role}</div>
                      </div>
                    </div>
                    <span style={{ fontSize: '10.5px', fontWeight: 700, padding: '2px 7px', borderRadius: '5px', background: st.bg, color: st.color }}>
                      {st.label}
                    </span>
                  </div>

                  {/* Per-Agent Progress Bar */}
                  <div style={{ width: '100%', height: '4px', borderRadius: '999px', background: 'var(--border)', overflow: 'hidden' }}>
                    <div
                      className={task.status === 'running' ? 'tm-progress-pulse' : undefined}
                      style={{
                        width:
                          task.status === 'completed' || task.status === 'failed'
                            ? '100%'
                            : task.status === 'running'
                            ? '65%'
                            : task.status === 'skipped'
                            ? '100%'
                            : '0%',
                        height: '100%',
                        borderRadius: '999px',
                        background:
                          task.status === 'completed'
                            ? '#10b981'
                            : task.status === 'failed'
                            ? '#ef4444'
                            : task.status === 'skipped'
                            ? 'var(--muted)'
                            : 'linear-gradient(90deg, #007aff, #10b981)',
                        opacity: task.status === 'skipped' ? 0.35 : 1,
                        transition: 'width 0.4s ease'
                      }}
                    />
                  </div>

                  <div style={{ fontSize: '12px', color: 'var(--text)' }}>{task.title}</div>

                  {artifacts.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', fontFamily: 'monospace' }}>
                      {artifacts.map((f) => {
                        const displayName = manifest.projectFolder && f.startsWith(`${manifest.projectFolder}/`)
                          ? f.slice(manifest.projectFolder.length + 1)
                          : f;
                        return (
                        <div key={f} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', padding: '4px 7px', borderRadius: '6px', background: 'var(--bg)', border: '1px solid var(--border)' }}>
                          <span title={f} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: 'var(--muted)' }}>
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                            </svg>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayName}</span>
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                            <button
                              type="button"
                              title={`View ${f}`}
                              onClick={() => handleViewArtifact(f)}
                              style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '11px', padding: '1px 3px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                <circle cx="12" cy="12" r="3" />
                              </svg>
                              <span>View</span>
                            </button>
                            <a
                              href={`/api/workspace/download?filename=${encodeURIComponent(f)}`}
                              download
                              title={`Download ${f}`}
                              style={{ color: 'var(--muted)', textDecoration: 'none', padding: '1px 3px', display: 'inline-flex', alignItems: 'center' }}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <polyline points="7 10 12 15 17 10" />
                                <line x1="12" y1="15" x2="12" y2="3" />
                              </svg>
                            </a>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}

                  {task.error && (
                    <div style={{ fontSize: '11.5px', color: '#ef4444', background: 'rgba(239,68,68,0.1)', padding: '6px 8px', borderRadius: '6px' }}>
                      {task.error}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => setExpandedLogs((prev) => ({ ...prev, [task.id]: !logsOpen }))}
                      style={{ fontSize: '11px', background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', padding: 0 }}
                    >
                      {logsOpen ? 'Hide Logs' : 'View Logs'}
                    </button>
                    {task.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(task.id)}
                        disabled={actionBusy}
                        style={{ padding: '4px 10px', borderRadius: '5px', border: 'none', background: '#ef4444', color: '#fff', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                      >
                        Retry
                      </button>
                    )}
                  </div>

                  {logsOpen && (
                    <pre style={{ margin: 0, padding: '8px', borderRadius: '6px', background: 'var(--bg)', border: '1px solid var(--border)', fontSize: '11px', maxHeight: '140px', overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                      {task.logs || 'Waiting...'}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>

          {run?.status === 'completed' && (
            <div style={{ padding: '14px 16px', borderRadius: '10px', background: 'rgba(16,185,129,0.12)', border: '1px solid #10b981', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ fontSize: '13px', fontWeight: 600 }}>
                ✅ Autopilot completed! All generated files are saved in <code>{manifest.projectFolder}/</code>.
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {manifest.projectFolder && (
                  <a
                    href={`/api/workspace/download-zip?folder=${encodeURIComponent(manifest.projectFolder)}`}
                    download
                    style={{ padding: '7px 14px', borderRadius: '7px', border: '1px solid #10b981', background: 'var(--side)', color: '#10b981', fontSize: '12px', fontWeight: 700, textDecoration: 'none' }}
                  >
                    📦 Download Project (.zip)
                  </a>
                )}
                <button
                  type="button"
                  onClick={onOpenWorkspaceAudit}
                  style={{ padding: '7px 14px', borderRadius: '7px', border: 'none', background: '#10b981', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                >
                  Open in Workspace &amp; Audit
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* File Preview Modal */}
      {viewingFile && (
        <div
          onClick={() => setViewingFile(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: 'var(--side)', border: '1px solid var(--border)', borderRadius: '10px', width: '100%', maxWidth: '760px', padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '14px', fontFamily: 'monospace' }}>📄 {viewingFile.name}</strong>
              <button type="button" onClick={() => setViewingFile(null)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '16px' }}>✕</button>
            </div>
            <pre style={{ margin: 0, padding: '12px', borderRadius: '8px', background: 'var(--bg)', border: '1px solid var(--border)', fontFamily: 'JetBrains Mono, monospace', fontSize: '12px', maxHeight: '60vh', overflow: 'auto', whiteSpace: 'pre-wrap' }}>
              {viewingFile.content}
            </pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <a
                href={`/api/workspace/download?filename=${encodeURIComponent(viewingFile.name)}`}
                download
                style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', textDecoration: 'none', fontSize: '12px' }}
              >
                ⬇️ Download
              </a>
              <button type="button" onClick={() => setViewingFile(null)} style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', background: '#2563eb', color: '#fff', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

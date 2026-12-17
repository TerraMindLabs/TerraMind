import React, { useEffect, useState } from 'react';

interface ActiveProcess {
  id: string;
  kind: 'chat' | 'autopilot' | 'tool';
  label: string;
  provider?: string;
  model?: string;
  targetId?: string;
  startedAt: string;
  elapsedMs: number;
}

interface PastAutopilotRun {
  id: string;
  prompt: string;
  status: string;
  handoff_manifest_json?: string;
  created_at?: string;
  updated_at?: string;
}

interface ProcessesViewProps {
  onClose: () => void;
  onCountChange?: (count: number) => void;
  onOpenProcess?: (proc: ActiveProcess) => void;
  onOpenRunById?: (runId: string) => void;
  onShowFiles?: () => void;
}

const FolderIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
  </svg>
);

const DownloadIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

export const ProcessesView: React.FC<ProcessesViewProps> = ({
  onClose,
  onCountChange,
  onOpenProcess,
  onOpenRunById,
  onShowFiles
}) => {
  const [processes, setProcesses] = useState<ActiveProcess[]>([]);
  const [pastRuns, setPastRuns] = useState<PastAutopilotRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const fetchProcesses = async () => {
    try {
      const [procRes, runsRes] = await Promise.all([
        fetch('/api/processes'),
        fetch('/api/autopilot/runs')
      ]);
      if (procRes.ok) {
        const data = await procRes.json();
        const list: ActiveProcess[] = data.processes || [];
        setProcesses(list);
        onCountChange?.(list.length);
      }
      if (runsRes.ok) {
        const rData = await runsRes.json();
        if (Array.isArray(rData.runs)) {
          setPastRuns(rData.runs);
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProcesses();
    const timer = window.setInterval(fetchProcesses, 2000);
    return () => window.clearInterval(timer);
  }, []);

  const handleStop = async (id: string) => {
    setStoppingId(id);
    try {
      await fetch(`/api/processes/${encodeURIComponent(id)}/stop`, { method: 'POST' });
      await fetchProcesses();
    } finally {
      setStoppingId(null);
    }
  };

  const handleStopAll = async () => {
    setStoppingId('__all__');
    try {
      await fetch('/api/processes/stop-all', { method: 'POST' });
      await fetchProcesses();
    } finally {
      setStoppingId(null);
    }
  };

  const formatElapsed = (ms: number) => {
    const secs = Math.floor(ms / 1000);
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    return `${mins}m ${secs % 60}s`;
  };

  const finishedRuns = pastRuns.filter((r) => !processes.some((p) => p.id === r.id));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto', padding: '24px', background: 'var(--bg)', color: 'var(--text)' }}>
      <div style={{ maxWidth: '860px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>⚡</span> Tasks &amp; Running Processes
            </h2>
            <div style={{ fontSize: '13px', color: 'var(--muted)', marginTop: '3px' }}>
              Monitor active backend AI requests, stop slow tasks, or open completed runs and generated files.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            {processes.length > 0 && (
              <button
                type="button"
                disabled={stoppingId === '__all__'}
                onClick={handleStopAll}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  background: 'rgba(239, 68, 68, 0.12)',
                  color: '#ef4444',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                ⏹ End All ({processes.length})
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

        {/* Active Running Processes */}
        {loading ? (
          <div style={{ padding: '24px', borderRadius: '14px', background: 'var(--card)', border: '1px solid var(--border)', fontSize: '13px', color: 'var(--muted)' }}>
            Checking active backend processes...
          </div>
        ) : processes.length === 0 ? (
          <div style={{ padding: '28px 24px', borderRadius: '16px', background: 'var(--card)', border: '1px solid var(--border)', textAlign: 'center', boxShadow: 'var(--mac-shadow-sm)' }}>
            <div style={{ fontSize: '14px', fontWeight: 600 }}>All clear — no active backend processes</div>
            <div style={{ fontSize: '12.5px', color: 'var(--muted)', marginTop: '4px' }}>
              Any in-flight Chat or Autopilot AI requests will appear here with a live timer and End button.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {processes.map((proc) => (
              <div
                key={proc.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '14px',
                  padding: '14px 16px',
                  borderRadius: '14px',
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  boxShadow: 'var(--mac-shadow-sm)',
                  flexWrap: 'wrap'
                }}
              >
                <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: proc.kind === 'autopilot' ? 'rgba(16, 185, 129, 0.14)' : 'var(--accent-light)',
                        color: proc.kind === 'autopilot' ? '#10b981' : 'var(--accent)'
                      }}
                    >
                      {proc.kind === 'autopilot' ? 'Autopilot' : 'Chat'}
                    </span>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', fontFamily: 'monospace' }}>
                      {proc.id}
                    </span>
                    {(proc.provider || proc.model) && (
                      <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
                        · {proc.provider || ''} {proc.model ? `(${proc.model})` : ''}
                      </span>
                    )}
                    <span style={{ fontSize: '11px', fontWeight: 700, color: '#f59e0b' }}>
                      ⏱ {formatElapsed(proc.elapsedMs)}
                    </span>
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {proc.label}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                  {onOpenProcess && (
                    <button
                      type="button"
                      onClick={() => onOpenProcess(proc)}
                      style={{
                        padding: '7px 12px',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: 'var(--bg)',
                        color: 'var(--text)',
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      {proc.kind === 'autopilot' ? '↗ Open Run' : '↗ Open Chat'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={stoppingId === proc.id}
                    onClick={() => handleStop(proc.id)}
                    style={{
                      padding: '7px 14px',
                      borderRadius: '8px',
                      border: '1px solid rgba(239, 68, 68, 0.45)',
                      background: 'rgba(239, 68, 68, 0.12)',
                      color: '#ef4444',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      flexShrink: 0
                    }}
                  >
                    {stoppingId === proc.id ? 'Stopping...' : '⏹ End Process'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Completed & Recent Autopilot Tasks */}
        {finishedRuns.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Completed &amp; Recent Tasks ({finishedRuns.length})
            </div>
            {finishedRuns.slice(0, 10).map((r) => {
              const manifest = r.handoff_manifest_json ? (() => { try { return JSON.parse(r.handoff_manifest_json); } catch { return {}; } })() : {};
              const fileCount = Array.isArray(manifest.filesCreated) ? manifest.filesCreated.length : 0;
              const isCompleted = r.status === 'completed';
              const isFailed = r.status === 'failed';
              return (
                <div
                  key={r.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '13px 16px',
                    borderRadius: '14px',
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    boxShadow: 'var(--mac-shadow-sm)',
                    flexWrap: 'wrap'
                  }}
                >
                  <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          background: isCompleted ? 'rgba(16, 185, 129, 0.14)' : isFailed ? 'rgba(239, 68, 68, 0.14)' : 'var(--hover)',
                          color: isCompleted ? '#10b981' : isFailed ? '#ef4444' : 'var(--muted)'
                        }}
                      >
                        {r.status}
                      </span>
                      <span style={{ fontSize: '11.5px', color: 'var(--muted)', fontFamily: 'monospace' }}>{r.id}</span>
                      {manifest.projectFolder && (
                        <span style={{ fontSize: '11px', color: 'var(--muted)', fontFamily: 'monospace' }}>
                          · {manifest.projectFolder}/ ({fileCount} files)
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.prompt}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    {onShowFiles && (
                      <button
                        type="button"
                        onClick={() => onShowFiles()}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '6px 11px',
                          borderRadius: '8px',
                          border: '1px solid var(--border)',
                          background: 'var(--bg)',
                          color: 'var(--text)',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        <FolderIcon />
                        <span>Show Files</span>
                      </button>
                    )}
                    {fileCount > 0 && (
                      <a
                        href="/api/workspace/download-zip"
                        download="terramind-project.zip"
                        title="Download project ZIP"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '6px 11px',
                          borderRadius: '8px',
                          border: '1px solid var(--border)',
                          background: 'var(--bg)',
                          color: 'var(--text)',
                          fontSize: '12px',
                          fontWeight: 600,
                          textDecoration: 'none'
                        }}
                      >
                        <DownloadIcon />
                        <span>ZIP</span>
                      </a>
                    )}
                    {onOpenRunById && (
                      <button
                        type="button"
                        onClick={() => onOpenRunById(r.id)}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          border: 'none',
                          background: 'var(--accent)',
                          color: '#fff',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        ↗ Open Run
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

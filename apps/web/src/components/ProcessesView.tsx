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

interface ProcessesViewProps {
  onClose: () => void;
  onCountChange?: (count: number) => void;
  onOpenProcess?: (proc: ActiveProcess) => void;
}

export const ProcessesView: React.FC<ProcessesViewProps> = ({ onClose, onCountChange, onOpenProcess }) => {
  const [processes, setProcesses] = useState<ActiveProcess[]>([]);
  const [loading, setLoading] = useState(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const fetchProcesses = async () => {
    try {
      const res = await fetch('/api/processes');
      if (!res.ok) return;
      const data = await res.json();
      const list: ActiveProcess[] = data.processes || [];
      setProcesses(list);
      onCountChange?.(list.length);
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProcesses();
    const timer = window.setInterval(fetchProcesses, 1500);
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto', padding: '24px', background: 'var(--bg)', color: 'var(--text)' }}>
      <div style={{ maxWidth: '860px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>⚡</span> Running Processes
            </h2>
            <div style={{ fontSize: '13px', color: 'var(--muted)', marginTop: '3px' }}>
              Monitor active backend AI requests &amp; Autopilot runs. End any slow or stuck request immediately.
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
              onClick={onClose}
              style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)', fontSize: '12.5px', cursor: 'pointer' }}
            >
              Back to Chat
            </button>
          </div>
        </div>

        {loading ? (
          <div style={{ padding: '24px', borderRadius: '14px', background: 'var(--card)', border: '1px solid var(--border)', fontSize: '13px', color: 'var(--muted)' }}>
            Checking active backend processes...
          </div>
        ) : processes.length === 0 ? (
          <div style={{ padding: '36px 24px', borderRadius: '16px', background: 'var(--card)', border: '1px solid var(--border)', textAlign: 'center', boxShadow: 'var(--mac-shadow-sm)' }}>
            <div style={{ fontSize: '28px', marginBottom: '8px' }}>✅</div>
            <div style={{ fontSize: '15px', fontWeight: 600 }}>All clear — no active backend processes</div>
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
                      {proc.kind === 'autopilot' ? '🚀 Autopilot' : '💬 Chat'}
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
      </div>
    </div>
  );
};

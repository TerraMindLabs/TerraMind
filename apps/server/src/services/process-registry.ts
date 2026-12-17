export type ProcessKind = 'chat' | 'autopilot' | 'tool';

export interface ActiveProcessInfo {
  id: string;
  kind: ProcessKind;
  label: string;
  provider?: string;
  model?: string;
  targetId?: string;
  startedAt: string;
  elapsedMs: number;
}

interface TrackedProcess {
  id: string;
  kind: ProcessKind;
  label: string;
  provider?: string;
  model?: string;
  targetId?: string;
  startedAtMs: number;
  startedAt: string;
  abortController: AbortController;
  onStop?: () => void;
}

const activeProcesses = new Map<string, TrackedProcess>();

export function registerProcess(opts: {
  id: string;
  kind: ProcessKind;
  label: string;
  provider?: string;
  model?: string;
  targetId?: string;
  onStop?: () => void;
}): { id: string; signal: AbortSignal; controller: AbortController; finish: () => void } {
  const controller = new AbortController();
  const cleanLabel = (opts.label || '').replace(/\s+/g, ' ').trim().slice(0, 120) || opts.kind;

  const entry: TrackedProcess = {
    id: opts.id,
    kind: opts.kind,
    label: cleanLabel,
    provider: opts.provider,
    model: opts.model,
    targetId: opts.targetId,
    startedAtMs: Date.now(),
    startedAt: new Date().toISOString(),
    abortController: controller,
    onStop: opts.onStop
  };

  activeProcesses.set(opts.id, entry);

  const finish = () => {
    activeProcesses.delete(opts.id);
  };

  return { id: opts.id, signal: controller.signal, controller, finish };
}

export function listActiveProcesses(): ActiveProcessInfo[] {
  const now = Date.now();
  return Array.from(activeProcesses.values()).map((p) => ({
    id: p.id,
    kind: p.kind,
    label: p.label,
    provider: p.provider,
    model: p.model,
    targetId: p.targetId,
    startedAt: p.startedAt,
    elapsedMs: Math.max(0, now - p.startedAtMs)
  }));
}

export function stopProcess(id: string): boolean {
  const entry = activeProcesses.get(id);
  if (!entry) return false;
  try {
    entry.abortController.abort(new Error('Process stopped by user'));
  } catch {}
  try {
    entry.onStop?.();
  } catch {}
  activeProcesses.delete(id);
  return true;
}

export function stopAllProcesses(): number {
  const ids = Array.from(activeProcesses.keys());
  let count = 0;
  for (const id of ids) {
    if (stopProcess(id)) count++;
  }
  return count;
}

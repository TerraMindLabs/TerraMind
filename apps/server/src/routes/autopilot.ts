import { FastifyInstance } from 'fastify';
import { getAutopilotRun, getAutopilotTasksByRun, listAutopilotRuns } from '../db';
import {
  analyzeAndCreateRun,
  buildExecutionPlan,
  executeRun,
  approveTask,
  retryTask,
  subscribeRunEvents
} from '../services/orchestrator';

export default async function autopilotRoutes(fastify: FastifyInstance) {
  // 1. Analyze prompt & generate best-practice follow-up questions
  fastify.post('/api/autopilot/analyze', async (request, reply) => {
    try {
      const userId = (request.headers['x-user-id'] as string) || '';
      const body = (request.body as { prompt?: string; workspaceId?: string; provider?: 'ollama' | 'cloud'; model?: string }) || {};
      if (!body.prompt || !body.prompt.trim()) {
        return reply.status(400).send({ error: 'prompt is required' });
      }
      const result = await analyzeAndCreateRun({
        prompt: body.prompt.trim(),
        userId,
        workspaceId: body.workspaceId || '',
        aiConfig: { provider: body.provider, model: body.model }
      });
      return result;
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: err.message || 'Failed to analyze prompt' });
    }
  });

  // 2. Build 4-agent task plan & start execution
  fastify.post('/api/autopilot/:runId/start', async (request, reply) => {
    try {
      const { runId } = request.params as { runId: string };
      const body = (request.body as {
        answers?: Record<string, string>;
        skipAll?: boolean;
        provider?: 'ollama' | 'cloud';
        model?: string;
      }) || {};

      const plan = buildExecutionPlan(runId, { answers: body.answers, skipAll: body.skipAll });
      executeRun(runId, { provider: body.provider, model: body.model }).catch((e) =>
        fastify.log.error({ err: e }, 'Autopilot executeRun error')
      );
      return { success: true, run: plan.run, tasks: plan.tasks, manifest: plan.manifest };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(400).send({ error: err.message || 'Failed to start autopilot run' });
    }
  });

  // 3. SSE stream for live autopilot execution events
  fastify.get('/api/autopilot/:runId/stream', async (request, reply) => {
    const { runId } = request.params as { runId: string };
    const run = getAutopilotRun(runId);
    if (!run) {
      return reply.status(404).send({ error: 'Autopilot run not found' });
    }

    reply.hijack();
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache');
    reply.raw.setHeader('Connection', 'keep-alive');

    const send = (payload: any) => {
      try {
        reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {}
    };

    // Send initial snapshot so reconnecting clients stay in sync
    send({
      type: 'snapshot',
      runId,
      run: getAutopilotRun(runId),
      tasks: getAutopilotTasksByRun(runId)
    });

    const unsubscribe = subscribeRunEvents(runId, (ev) => {
      send({
        ...ev,
        run: getAutopilotRun(runId),
        tasks: getAutopilotTasksByRun(runId)
      });
    });

    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': keepalive\n\n');
      } catch {}
    }, 15000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // 4. Approve a gated task (e.g., terraform apply)
  fastify.post('/api/autopilot/:runId/tasks/:taskId/approve', async (request, reply) => {
    try {
      const { runId, taskId } = request.params as { runId: string; taskId: string };
      const body = (request.body as { skipApply?: boolean; provider?: 'ollama' | 'cloud'; model?: string }) || {};
      const task = await approveTask(runId, taskId, {
        skipApply: body.skipApply,
        aiConfig: { provider: body.provider, model: body.model }
      });
      return { success: true, task, run: getAutopilotRun(runId), tasks: getAutopilotTasksByRun(runId) };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(400).send({ error: err.message || 'Failed to approve task' });
    }
  });

  // 5. Retry a failed task
  fastify.post('/api/autopilot/:runId/tasks/:taskId/retry', async (request, reply) => {
    try {
      const { runId, taskId } = request.params as { runId: string; taskId: string };
      const body = (request.body as { provider?: 'ollama' | 'cloud'; model?: string }) || {};
      const task = await retryTask(runId, taskId, { provider: body.provider, model: body.model });
      return { success: true, task, run: getAutopilotRun(runId), tasks: getAutopilotTasksByRun(runId) };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(400).send({ error: err.message || 'Failed to retry task' });
    }
  });

  // 6. List past runs
  fastify.get('/api/autopilot/runs', async (request, reply) => {
    try {
      const userId = (request.headers['x-user-id'] as string) || '';
      const runs = listAutopilotRuns(userId);
      return { runs };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to list autopilot runs' });
    }
  });

  // 7. Get single run + tasks
  fastify.get('/api/autopilot/:runId', async (request, reply) => {
    const { runId } = request.params as { runId: string };
    const run = getAutopilotRun(runId);
    if (!run) {
      return reply.status(404).send({ error: 'Autopilot run not found' });
    }
    const tasks = getAutopilotTasksByRun(runId);
    return { run, tasks };
  });
}

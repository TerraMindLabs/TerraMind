import { FastifyInstance } from 'fastify';
import { listActiveProcesses, stopProcess, stopAllProcesses } from '../services/process-registry';

export async function processesRoutes(fastify: FastifyInstance) {
  fastify.get('/api/processes', async () => {
    return { processes: listActiveProcesses() };
  });

  fastify.post('/api/processes/:id/stop', async (request, reply) => {
    const { id } = request.params as { id: string };
    const stopped = stopProcess(id);
    if (!stopped) {
      return reply.status(404).send({ error: 'Process not found or already finished' });
    }
    return { success: true, id };
  });

  fastify.post('/api/processes/stop-all', async () => {
    const count = stopAllProcesses();
    return { success: true, stoppedCount: count };
  });
}

import { FastifyInstance } from 'fastify';
import path from 'path';
import fs from 'fs/promises';
import {
  WORKSPACE_PATH,
  listWorkspaceFiles,
  writeWorkspaceFile,
  deleteWorkspaceFile,
  runTerraformCommand,
  verifyWorkspaceFile,
  getExecutionEnvironmentInfo
} from '../services/terraform';
import {
  checkCliToolchain,
  installMissingCliTools,
  runTflint,
  runCheckov,
  runConftest,
  runKubeconform,
  runHelmLint,
  runActionlint,
  runTerraformDocs,
  getLiveProviderSchema,
  generateArchitectureGraph,
  createGitOpsPullRequest
} from '../services/devops-tools';
import { EVAL_BENCHMARKS, runEvalBenchmarkSuite } from '../services/eval-suite';
import { isOllamaRunning, isOllamaInstalled, startOllamaDaemon, installOllama, getOllamaBaseUrl } from '../services/ollama';
import { getSetting } from '../db';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, endRecord]);
}

export default async function workspaceRoutes(fastify: FastifyInstance) {
  // 1. Get workspace status and file list
  fastify.get('/api/workspace', async (request, reply) => {
    try {
      const [files, ollamaActive, executionEnv] = await Promise.all([
        listWorkspaceFiles(),
        isOllamaRunning(),
        getExecutionEnvironmentInfo()
      ]);
      return {
        path: WORKSPACE_PATH,
        files,
        ollamaActive,
        executionEnv
      };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to inspect workspace' });
    }
  });

  // 2. Run DevOps / Terraform CLI action
  fastify.post('/api/workspace/run', async (request, reply) => {
    const { action, targetFile, resourceType } = request.body as {
      action:
        | 'init'
        | 'fmt'
        | 'validate'
        | 'plan'
        | 'trivy'
        | 'tfsec'
        | 'infracost'
        | 'verify'
        | 'tflint'
        | 'checkov'
        | 'conftest'
        | 'kubeconform'
        | 'helm'
        | 'actionlint'
        | 'terraform-docs'
        | 'schema'
        | 'graph';
      targetFile?: string;
      resourceType?: string;
    };
    if (!action) {
      return reply.status(400).send({ error: 'action is required' });
    }

    try {
      switch (action) {
        case 'tflint':
          return await runTflint(targetFile);
        case 'checkov':
          return await runCheckov(targetFile);
        case 'conftest':
          return await runConftest(targetFile);
        case 'kubeconform':
          return await runKubeconform(targetFile);
        case 'helm':
          return await runHelmLint(targetFile);
        case 'actionlint':
          return await runActionlint(targetFile);
        case 'terraform-docs':
          return await runTerraformDocs(targetFile);
        case 'schema':
          return await getLiveProviderSchema(resourceType, targetFile);
        case 'graph':
          return await generateArchitectureGraph(targetFile);
        default:
          return await runTerraformCommand(action, targetFile);
      }
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to run workspace action' });
    }
  });

  // 2c. Query CLI toolchain installation status
  fastify.get('/api/workspace/tools', async (request, reply) => {
    try {
      const tools = await checkCliToolchain();
      return { tools };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to check CLI toolchain' });
    }
  });

  // 2c-ii. Auto-install missing DevOps CLIs into ~/.local/bin
  fastify.post('/api/workspace/tools/install', async (request, reply) => {
    try {
      const result = await installMissingCliTools();
      const tools = await checkCliToolchain();
      return { ...result, tools };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: err.message || 'Failed to install CLI tools' });
    }
  });

  // 2d. Generate Mermaid architecture graph from workspace
  fastify.get('/api/workspace/graph', async (request, reply) => {
    try {
      const { targetFile } = (request.query as { targetFile?: string }) || {};
      return await generateArchitectureGraph(targetFile);
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to generate architecture graph' });
    }
  });

  // 2e. GitOps / Pull Request Mode
  fastify.post('/api/workspace/gitops/pr', async (request, reply) => {
    try {
      const body = (request.body as {
        branchName?: string;
        commitMessage?: string;
        prTitle?: string;
        targetBase?: string;
      }) || {};
      return await createGitOpsPullRequest(body);
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to execute GitOps PR workflow' });
    }
  });

  // 2f. Automated Eval Benchmark Suite
  fastify.get('/api/workspace/evals', async () => {
    return { benchmarks: EVAL_BENCHMARKS };
  });

  fastify.post('/api/workspace/evals/run', async (request, reply) => {
    try {
      const body = (request.body as { provider?: 'ollama' | 'cloud'; model?: string; caseIds?: string[] }) || {};
      return await runEvalBenchmarkSuite(body);
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: err.message || 'Failed to run eval benchmark suite' });
    }
  });

  // 2b. Full pre-flight verification gate
  fastify.post('/api/workspace/verify', async (request, reply) => {
    const { filename } = (request.body as { filename?: string }) || {};
    try {
      const result = await verifyWorkspaceFile(filename);
      return { success: result.overallStatus === 'passed', verification: result };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to run verification gate' });
    }
  });

  // 3b. Read single file from workspace
  fastify.get('/api/workspace/file', async (request, reply) => {
    const { filename } = (request.query as { filename?: string }) || {};
    if (!filename || filename.includes('..')) {
      return reply.status(400).send({ error: 'Valid filename is required' });
    }
    const cleanRel = filename.replace(/^[\\\/]+/, '');
    const targetPath = path.resolve(WORKSPACE_PATH, cleanRel);
    const normalizedWs = path.resolve(WORKSPACE_PATH);
    if (!targetPath.toLowerCase().startsWith((normalizedWs + path.sep).toLowerCase())) {
      return reply.status(403).send({ error: 'Access denied' });
    }
    try {
      const content = await fs.readFile(targetPath, 'utf8');
      return { name: cleanRel, content };
    } catch {
      return reply.status(404).send({ error: 'File not found' });
    }
  });

  // 3c. Download single file from workspace
  fastify.get('/api/workspace/download', async (request, reply) => {
    const { filename } = (request.query as { filename?: string }) || {};
    if (!filename || filename.includes('..')) {
      return reply.status(400).send({ error: 'Valid filename is required' });
    }
    const cleanRel = filename.replace(/^[\\\/]+/, '');
    const targetPath = path.resolve(WORKSPACE_PATH, cleanRel);
    const normalizedWs = path.resolve(WORKSPACE_PATH);
    if (!targetPath.toLowerCase().startsWith((normalizedWs + path.sep).toLowerCase())) {
      return reply.status(403).send({ error: 'Access denied' });
    }
    try {
      const buf = await fs.readFile(targetPath);
      const base = path.basename(cleanRel);
      reply.header('Content-Disposition', `attachment; filename="${base}"`);
      reply.header('Content-Type', 'application/octet-stream');
      return reply.send(buf);
    } catch {
      return reply.status(404).send({ error: 'File not found' });
    }
  });

  // 3d. Download a project folder (or all workspace files) as a .zip archive
  fastify.get('/api/workspace/download-zip', async (request, reply) => {
    const { folder } = (request.query as { folder?: string }) || {};
    if (folder && folder.includes('..')) {
      return reply.status(400).send({ error: 'Invalid folder' });
    }
    const allFiles = await listWorkspaceFiles({ includeContent: true });
    const cleanFolder = folder ? folder.replace(/^[\\\/]+|[\\\/]+$/g, '') : '';
    const selected = cleanFolder
      ? allFiles.filter((f) => f.name.startsWith(`${cleanFolder}/`) || f.name === cleanFolder)
      : allFiles;

    if (selected.length === 0) {
      return reply.status(404).send({ error: 'No files found to download' });
    }

    const zipBuf = buildZipBuffer(
      selected.map((f) => ({
        name: cleanFolder && f.name.startsWith(`${cleanFolder}/`) ? f.name.slice(cleanFolder.length + 1) : f.name,
        data: Buffer.from(f.content || '', 'utf8')
      }))
    );
    const zipName = `${cleanFolder || 'terramind-project'}.zip`;
    reply.header('Content-Disposition', `attachment; filename="${zipName}"`);
    reply.header('Content-Type', 'application/zip');
    return reply.send(zipBuf);
  });

  // 3e. Delete code file from workspace
  fastify.delete('/api/workspace/file', async (request, reply) => {
    const body = (request.body as { filename?: string }) || {};
    const query = (request.query as { filename?: string }) || {};
    const filename = body.filename || query.filename;
    if (!filename) {
      return reply.status(400).send({ error: 'filename is required' });
    }
    try {
      const result = await deleteWorkspaceFile(filename);
      return { success: true, ...result };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: err.message || 'Failed to delete workspace file' });
    }
  });
  fastify.post('/api/workspace/save', async (request, reply) => {
    const { filename, content } = request.body as { filename: string; content: string };
    if (!filename || content === undefined) {
      return reply.status(400).send({ error: 'filename and content are required' });
    }

    try {
      const result = await writeWorkspaceFile(filename, content);
      return { success: true, ...result };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to save workspace file' });
    }
  });

  // 4. Query Ollama status (installed vs running)
  fastify.get('/api/ollama/status', async (request, reply) => {
    try {
      const running = await isOllamaRunning();
      const info = await isOllamaInstalled();
      const host = getOllamaBaseUrl();
      const autoStart = getSetting('ollama_auto_start') !== 'false';
      return {
        running,
        installed: info.installed,
        version: info.version,
        path: info.path,
        muslIncompatible: Boolean(info.muslIncompatible),
        muslError: info.error || undefined,
        platform: process.platform,
        host,
        autoStart,
        portForwardingReady: true,
        listenBinding: '0.0.0.0:11434'
      };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to query Ollama status' });
    }
  });

  // 5. Start local Ollama daemon
  fastify.post('/api/ollama/start', async (request, reply) => {
    try {
      const res = await startOllamaDaemon();
      return { online: res.running, ...res };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ online: false, success: false, error: err.message || 'Failed to start Ollama server' });
    }
  });

  // 6. Download & Install Ollama (SSE Streaming)
  fastify.post('/api/ollama/install', async (request, reply) => {
    reply.hijack();
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache');
    reply.raw.setHeader('Connection', 'keep-alive');

    const sendEvent = (data: any) => {
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent({ status: 'Starting Ollama automated installation...', log: 'Initializing installer...\n' });

    try {
      const result = await installOllama((chunk) => {
        sendEvent({ log: chunk });
      });

      if (result.success) {
        sendEvent({ success: true, status: 'Ollama installed and active on port 11434!' });
      } else {
        sendEvent({ error: result.error || 'Failed to install Ollama' });
      }
    } catch (err: any) {
      sendEvent({ error: err.message || 'Error executing Ollama installer' });
    } finally {
      reply.raw.write('data: [DONE]\n\n');
      reply.raw.end();
    }
  });
}

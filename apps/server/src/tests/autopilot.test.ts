import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import {
  createAutopilotRun,
  getAutopilotRun,
  createAutopilotTask,
  getAutopilotTask,
  getAutopilotTasksByRun,
  updateAutopilotTask
} from '../db';
import {
  parseQuestionsJson,
  buildFallbackQuestions,
  detectCloudAndK8s,
  buildExecutionPlan,
  approveTask
} from '../services/orchestrator';

describe('Autopilot Orchestrator & State Machine Tests', () => {
  test('1. parseQuestionsJson extracts valid fenced JSON and falls back on malformed input', () => {
    const validRaw =
      '```json\n' +
      JSON.stringify([
        {
          id: 'state_layout',
          category: 'State',
          question: 'Choose state layout',
          recommendedOptionId: 'modular',
          options: [
            { id: 'modular', label: 'Modular', description: 'Reusable modules' },
            { id: 'flat', label: 'Flat', description: 'Single root' }
          ]
        },
        {
          id: 'cost_mode',
          category: 'FinOps',
          question: 'Choose compute tier',
          recommendedOptionId: 'graviton',
          options: [
            { id: 'graviton', label: 'Graviton', description: 'ARM savings' },
            { id: 'x86', label: 'x86', description: 'Standard' }
          ]
        }
      ]) +
      '\n```';

    const parsed = parseQuestionsJson(validRaw, 'AWS EKS cluster');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].id, 'state_layout');

    const fallback = parseQuestionsJson('not valid json at all', 'AWS EKS cluster with Helm');
    assert.ok(fallback.length >= 4);
    assert.ok(fallback.some((q) => q.id === 'k8s_packaging'));
  });

  test('2. detectCloudAndK8s identifies cloud provider and Kubernetes usage', () => {
    const oci = detectCloudAndK8s('Deploy OCI OKE with Autonomous DB');
    assert.equal(oci.cloudProvider, 'oci');
    assert.equal(oci.usesKubernetes, true);

    const vpcOnly = detectCloudAndK8s('Create an AWS 3-tier VPC and S3 bucket');
    assert.equal(vpcOnly.cloudProvider, 'aws');
    assert.equal(vpcOnly.usesKubernetes, false);
    assert.equal(vpcOnly.usesCicd, false);

    const withCicd = detectCloudAndK8s('Deploy AWS EKS with GitHub Actions CI/CD pipeline');
    assert.equal(withCicd.usesKubernetes, true);
    assert.equal(withCicd.usesCicd, true);
  });

  test('3. buildExecutionPlan merges skipped defaults and auto-skips K8s & CI/CD when not needed', () => {
    const runId = `ap-test-${randomUUID().slice(0, 6)}`;
    const questions = buildFallbackQuestions('Create an AWS 3-tier VPC and S3 bucket');
    createAutopilotRun({
      id: runId,
      prompt: 'Create an AWS 3-tier VPC and S3 bucket',
      status: 'questions_ready',
      questionsJson: JSON.stringify(questions)
    });

    const plan = buildExecutionPlan(runId, { skipAll: true });
    assert.equal(plan.tasks.length, 4);
    assert.equal(plan.tasks[0].agent_id, 'terraform-devops-expert');
    assert.equal(plan.tasks[2].agent_id, 'k8s-gitops-engineer');
    assert.equal(plan.tasks[2].status, 'skipped');
    assert.equal(plan.tasks[3].agent_id, 'cicd-pipeline-engineer');
    assert.equal(plan.tasks[3].status, 'skipped');
    assert.equal(plan.manifest.selectedOptions.state_structure, 'modular_remote');

    const runId2 = `ap-skip1-${randomUUID().slice(0, 6)}`;
    const questionsWithCicd = buildFallbackQuestions('Create an AWS 3-tier VPC with GitHub Actions pipeline');
    createAutopilotRun({
      id: runId2,
      prompt: 'Create an AWS 3-tier VPC with GitHub Actions pipeline',
      status: 'questions_ready',
      questionsJson: JSON.stringify(questionsWithCicd)
    });
    const plan2 = buildExecutionPlan(runId2, { answers: { cicd_strategy: '__skip__' } });
    assert.equal(plan2.tasks[3].agent_id, 'cicd-pipeline-engineer');
    assert.equal(plan2.tasks[3].status, 'skipped');
  });

  test('4. Approval gate transitions awaiting_approval -> completed on skipApply', async () => {
    const runId = `ap-gate-${randomUUID().slice(0, 6)}`;
    createAutopilotRun({
      id: runId,
      prompt: 'Create AWS S3 bucket',
      status: 'awaiting_approval',
      questionsJson: '[]'
    });
    const taskId = `${runId}-t1`;
    createAutopilotTask({
      id: taskId,
      runId,
      agentId: 'terraform-devops-expert',
      stepOrder: 1,
      title: 'Scaffold Terraform',
      status: 'awaiting_approval'
    });
    // Mark remaining tasks completed so resume finishes cleanly without calling an LLM
    createAutopilotTask({
      id: `${runId}-t2`,
      runId,
      agentId: 'finops-optimizer',
      stepOrder: 2,
      title: 'FinOps',
      status: 'completed'
    });

    const approved = await approveTask(runId, taskId, { skipApply: true });
    assert.equal(approved.status, 'completed');
    const updatedTask = getAutopilotTask(taskId);
    assert.equal(updatedTask?.status, 'completed');
    assert.match(updatedTask?.logs || '', /dry-run/i);
    assert.ok(getAutopilotTasksByRun(runId).length === 2);
    assert.ok(getAutopilotRun(runId));
    // Clean up pending task status
    updateAutopilotTask(taskId, { status: 'completed' });
  });
});

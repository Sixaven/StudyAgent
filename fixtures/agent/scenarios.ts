import type { Evidence, KnowledgeResult } from '../../src/business/knowledge/index.js';
import type { Model, ModelAction } from '../../src/agent/contracts.js';

const demoText =
  '演示资料：Agent Runtime 调用模型，执行经过校验的工具，再把结果交回模型。长期学习状态由业务服务保存。';
export const demoEvidence: Evidence = {
  documentVersionId: 'demo-v1',
  chunkId: 'demo-chunk-1',
  text: demoText,
  title: '本地 Agent 教学样例（非外部检索结果）',
  sourceType: 'official_documentation',
  publishedAt: null,
  originalUrl: 'https://example.com/studyagent-demo',
  location: { sectionPath: ['演示'], start: 0, end: [...demoText].length },
};
export const demoEvidenceId = demoEvidence.documentVersionId + ':' + demoEvidence.chunkId;
export function demoKnowledge(query: string): KnowledgeResult {
  const metadata = { terms: [query], filter: {}, strategyVersion: 'demo-only' };
  if (/无资料|missing/i.test(query)) {
    return { ...metadata, status: 'no_evidence', evidence: [], reason: 'no_match' };
  }
  return { ...metadata, status: 'found', evidence: [structuredClone(demoEvidence)] };
}

/** Deterministic teaching script; never presented as a real model evaluation. */
export function createLearningScript(): Model {
  let serial = 0;
  return async (context) => {
    // Facts survive history pruning; a finished write must not restart the script.
    const facts = context.facts?.data as
      | {
          completion?: unknown;
          currentStep?: { status?: string };
        }
      | undefined;
    const evaluating = context.tools.some((tool) => tool.name === 'submit_evaluation');
    if (facts?.completion || (!evaluating && facts?.currentStep?.status === 'awaiting_answer')) {
      return { kind: 'final', text: '演示步骤已保存，请查看当前会话。' };
    }
    const tools = context.messages.filter((message) => message.role === 'tool');
    const has = (name: string) =>
      tools.some(
        (message) =>
          message.observation.toolName === name && message.observation.result.status === 'success',
      );
    const call = (name: string, args: unknown): ModelAction => ({
      kind: 'tools',
      calls: [{ callId: 'script-' + ++serial, name, arguments: args }],
    });
    const canEvaluate = context.tools.some((tool) => tool.name === 'submit_evaluation');
    if (!has('search_evidence')) {
      return call('search_evidence', { query: 'Agent', count: 1 });
    }
    const retrieval = tools.find((message) => message.observation.toolName === 'search_evidence')
      ?.observation.result;
    const data = retrieval?.status === 'success' ? retrieval.data : null;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { kind: 'final', text: '检索未成功，未生成教学内容。' };
    }
    const found = data as { status?: string; evidence?: { evidenceId: string }[] };
    const evidenceId = found.evidence?.[0]?.evidenceId;
    if (found.status !== 'found' || !evidenceId) {
      return { kind: 'final', text: '资料不足，未生成教学内容。' };
    }
    if (canEvaluate && !has('submit_evaluation')) {
      return call('submit_evaluation', {
        result: 'correct',
        feedback: '演示预设评价：回答已记录。',
      });
    }
    if (!has('save_step')) {
      if (canEvaluate) {
        return call('save_step', {
          kind: 'summary',
          content: '演示总结：模型提出调用意图，Runtime 执行受控工具。',
          evidenceIds: [evidenceId],
        });
      }
      return call('save_step', {
        kind: 'question',
        content: '演示题：谁负责执行模型提出的工具调用？',
        assessmentLevel: 1,
        evidenceIds: [evidenceId],
      });
    }
    if (canEvaluate && !has('complete_session')) {
      return call('complete_session', {});
    }
    return { kind: 'final', text: '演示步骤已保存，请查看当前会话。' };
  };
}

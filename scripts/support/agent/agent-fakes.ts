import type { ContextSnapshot, Model, ModelAction } from '../../../src/agent/contracts.js';
import type { ToolDefinition } from '../../../src/agent/tools/tools.js';

export function createScriptedModel(actions: readonly ModelAction[]) {
  const inputs: ContextSnapshot[] = [];
  const script = structuredClone(actions);
  let cursor = 0;
  const model: Model = async (context) => {
    inputs.push(structuredClone(context));
    const action = script[cursor];
    cursor += 1;
    if (!action) {
      throw new Error('Script has no next action');
    }
    return structuredClone(action);
  };
  return { model, inputs };
}

export function createDemoTool(): ToolDefinition {
  return {
    description: {
      name: 'lookup_concept',
      description: 'Read one fixed learning concept. This is demonstration data, not RAG.',
      kind: 'read',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string', enum: ['agent', 'tool'] } },
        required: ['topic'],
        additionalProperties: false,
      },
    },
    actions: ['start', 'continue'],
    validate(input) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Expected object');
      }
      const parameters = input as Record<string, unknown>;
      if (
        Object.keys(parameters).length !== 1 ||
        (parameters.topic !== 'agent' && parameters.topic !== 'tool')
      ) {
        throw new Error('Expected known topic');
      }
      return { topic: parameters.topic };
    },
    execute(input) {
      const topic = (input as { topic: string }).topic;
      const text =
        topic === 'agent'
          ? 'Agent Runtime repeats model decisions and controlled tool execution.'
          : 'A tool validates model arguments before calling a business capability.';
      return { status: 'success', data: { topic, text, source: 'local_demo' } };
    },
  };
}

export type DemoScenario = 'success' | 'fallback' | 'repeat' | 'cancel' | 'budget';
/** Models are deterministic so changes in the loop remain visible without an API key. */
export function createScenarioModel(scenario: DemoScenario): Model {
  let round = 0;
  return async (context, _signal, onDelta) => {
    round += 1;
    onDelta?.('demo round ' + round);
    const results = context.messages.filter((message) => message.role === 'tool');
    if (scenario === 'repeat') {
      return {
        kind: 'tools',
        calls: [
          { callId: 'repeat-' + round, name: 'lookup_concept', arguments: { topic: 'agent' } },
        ],
      };
    }
    if (scenario === 'fallback' && round === 1) {
      return {
        kind: 'tools',
        calls: [{ callId: 'bad', name: 'lookup_concept', arguments: { topic: 'unknown' } }],
      };
    }
    if (results.length === 0 || (scenario === 'fallback' && round === 2)) {
      return {
        kind: 'tools',
        calls: [
          { callId: 'lookup-' + round, name: 'lookup_concept', arguments: { topic: 'agent' } },
        ],
      };
    }
    return {
      kind: 'final',
      text: results.map((message) => JSON.stringify(message.observation.result)).join('\n'),
    };
  };
}

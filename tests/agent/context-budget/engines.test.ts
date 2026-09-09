import assert from 'node:assert/strict';
import test from 'node:test';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { ScriptedChatModel } from '../../support/langchain/scripted-model.js';
import { createScriptedModel, createDemoTool } from '../../../scripts/support/agent/agent-fakes.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';
import type { AgentEvent, TaskInput } from '../../../src/agent/contracts.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';

for (const engineName of ['manual', 'langchain'] as const) {
  test(`${engineName}: all-too-large results explain the budget and repeated searches stop`, async () => {
    let searches = 0;
    let rounds = 0;
    const tools = createToolRegistry([
      {
        ...createDemoTool(),
        description: { ...createDemoTool().description, name: 'search_evidence' },
        execute() {
          searches += 1;
          return {
            status: 'success',
            data: { status: 'found', evidence: [{ evidenceId: 'huge', text: 'x'.repeat(20000) }] },
          };
        },
      },
    ]);
    const engine = createScriptEngine(engineName, async (context) => {
      rounds += 1;
      if (rounds > 1) {
        const observation = context.messages.filter((message) => message.role === 'tool').at(-1)!;
        assert.match(JSON.stringify(observation), /evidence_budget_exceeded/);
        assert.doesNotMatch(JSON.stringify(observation), /no_evidence|unavailable|xxxx/);
      }
      return {
        kind: 'tools',
        calls: [{ callId: String(rounds), name: 'search_evidence', arguments: { topic: 'agent' } }],
      };
    });
    const result = await engine.run(
      {
        taskId: 't',
        scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
        text: 'Learn',
      },
      { tools, buildContext: createContextBuilder() },
    );
    assert.equal(result.reason, 'repeated_call');
    assert.equal(rounds, 3);
    assert.equal(searches, 2);
  });

  test(`${engineName}: next model input uses selected evidence, raw history stays intact`, async () => {
    const huge = { evidenceId: 'huge', text: 'OVERSIZED_CODE_BLOCK'.repeat(2000) };
    const small = { evidenceId: 'small', text: '完整证据🙂', location: { start: 3, end: 8 } };
    const tools = createToolRegistry([
      {
        ...createDemoTool(),
        description: { ...createDemoTool().description, name: 'search_evidence' },
        execute: () => ({ status: 'success', data: { status: 'found', evidence: [huge, small] } }),
      },
    ]);
    const call = { callId: 'search', name: 'search_evidence', arguments: { topic: 'agent' } };
    const manual = createScriptedModel([
      { kind: 'tools', calls: [call] },
      { kind: 'final', text: 'done' },
    ]);
    const langchain = new ScriptedChatModel([
      new AIMessage({
        content: '',
        tool_calls: [{ id: call.callId, name: call.name, args: call.arguments }],
      }),
      new AIMessage('done'),
    ]);
    const engine =
      engineName === 'manual' ? createManualEngine(manual.model) : createLangChainEngine(langchain);
    const events: AgentEvent[] = [];
    const input: TaskInput = {
      taskId: 't',
      scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
      text: 'Agent tools',
    };
    const result = await engine.run(input, {
      tools,
      buildContext: createContextBuilder(),
      events: (event) => events.push(event),
    });
    assert.equal(result.reason, 'completed');
    const next =
      engineName === 'manual'
        ? JSON.stringify(manual.inputs[1])
        : JSON.stringify(
            langchain.inputs[1]!.filter(ToolMessage.isInstance).map((message) =>
              JSON.parse(message.text),
            ),
          );
    assert.doesNotMatch(next, /OVERSIZED_CODE_BLOCK/);
    assert.match(next, /完整证据🙂/);
    assert.match(JSON.stringify(result.state.messages), /OVERSIZED_CODE_BLOCK/);
    assert.equal(events.filter((event) => event.type === 'context_built').length, 2);
    const overflowEvents: AgentEvent[] = [];
    const overflow = await engine.run(
      { ...input, text: 'x'.repeat(20000) },
      {
        tools,
        buildContext: createContextBuilder(),
        events: (event) => overflowEvents.push(event),
      },
    );
    assert.equal(overflow.reason, 'context_overflow');
    assert.equal(overflowEvents.filter((event) => event.type === 'context_overflow').length, 1);
  });
}

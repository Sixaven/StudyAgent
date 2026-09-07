import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfiguredEngine } from '../../../src/bootstrap/agent/engines/factory.js';
import { createChatReadUnit } from '../../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { LearningScriptModel } from '../../../fixtures/agent/langchain/script.js';
import type { EngineName, AgentEngine } from '../../../src/agent/engines/contracts.js';
import { chatFixture } from './chat-fixture.js';

export async function compareChat(engineName: EngineName, real = false) {
  const directory = mkdtempSync(join(tmpdir(), 'study-engine-config-'));
  try {
    const runtimePath = join(directory, 'runtime.json');
    writeFileSync(runtimePath, JSON.stringify({ engine: engineName }));
    const selected = createConfiguredEngine({
      runtimePath,
      mode: real ? 'real' : 'script',
      scripts: {
        manual: createChatScript,
        langchain: () => new LearningScriptModel(createChatScript()),
      },
    });
    const runs: { rounds: number; tools: string[]; reason: string }[] = [];
    let modelCalls = 0;
    const engine: AgentEngine = {
      name: selected.engine.name,
      model: (...args) => {
        modelCalls += 1;
        return selected.engine.model(...args);
      },
      async run(input, dependencies, signal) {
        const tools: string[] = [];
        const result = await selected.engine.run(
          input,
          {
            ...dependencies,
            events(event) {
              if (event.type === 'tool_started') {
                tools.push(event.toolName);
              }
              dependencies.events?.(event);
            },
          },
          signal,
        );
        runs.push({ rounds: result.state.round, tools, reason: result.reason });
        modelCalls += result.state.round;
        return result;
      },
    };
    const fixture = await chatFixture(engine, real ? 120_000 : 10_000, true, {
      modelTimeoutMs: selected.config.modelTimeoutMs,
      context: {
        totalTokens: selected.config.contextTokens,
        outputTokens: selected.config.maxOutputTokens,
      },
    });
    try {
      const actions = [
        '学习 Agent',
        '继续',
        '追问：Runtime 是什么？',
        '回答：Runtime 执行工具。',
        '继续',
      ];
      const tasks = [];
      for (const text of actions) {
        const accepted = await fixture.post(text);
        assert.equal(accepted.response.status, 202);
        const result = await fixture.finished(accepted.data.task.taskId);
        tasks.push(result);
      }
      const inspect = openBusinessSystem(fixture.business);
      try {
        const scope = { userId: 'alice', chatId: tasks[0]!.chatId };
        const sessionId = createChatReadUnit(inspect).run(
          (work) => work.tasks.getPointer(scope).currentSessionId,
        );
        assert.ok(sessionId);
        const snapshot = inspect.learning.context.getSession('alice', sessionId);
        const facts = {
          sessionStatus: snapshot.session.status,
          completed: !!snapshot.completion,
          levelBefore: snapshot.completion?.levelBefore ?? null,
          levelAfter: snapshot.completion?.levelAfter ?? null,
          reviewScheduled: !!snapshot.completion?.reviewTaskId,
          tasks: tasks.map((task) => ({
            status: task.status,
            outcome: task.outcome,
            runtimeReason: task.runtimeReason,
            messages: task.savedMessages.map((message) => ({
              role: message.role,
              origin: message.origin,
              citations: message.citations.length,
            })),
          })),
        };
        if (!real) {
          assert.equal(facts.sessionStatus, 'completed');
          assert.ok(facts.completed);
          assert.ok(facts.tasks.every((task) => task.status === 'completed'));
        }
        return { engine: engineName, model: selected.label, modelCalls, runs, facts };
      } finally {
        await inspect.close();
      }
    } finally {
      await fixture.close();
    }
  } finally {
    // This directory was created above solely for this run, never supplied by a caller.
    rmSync(directory, { recursive: true, force: true });
  }
}

import type { ContextDiagnostic } from '../../../src/agent/context/diagnostics.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';
import { ModelProtocolError, type Model } from '../../../src/agent/contracts.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { chatFixture as baseFixture } from '../../support/chat-api.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';
import { openChatApi, createChatReadUnit } from '../../../src/bootstrap/chat/api.js';
import { openBusinessSystem } from '../../../src/bootstrap/business.js';
import type { TaskSnapshot } from '../../../src/infrastructure/http/chat/dto.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { createLangChainChatModel } from '../../../src/infrastructure/models/langchain/model.js';
import { createManualEngine } from '../../../src/agent/engines/manual.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';

for (const name of ['manual', 'langchain'] as const) {
  for (const stage of ['route', 'learning', 'follow_up'] as const) {
    test(`${name}: native ${stage} provider overflow is correlated and keeps retry policy`, async () => {
      const config = loadModelConfig();
      const records: ContextDiagnostic[] = [];
      let requests = 0;
      const options = {
        environment: { [config.apiKeyEnv]: 'test-only' },
        fetch: (async (_url, init) => {
          requests += 1;
          const body = JSON.parse(String(init?.body));
          const route = String(body.messages[0].content).includes('CHAT_ROUTER');
          if (stage !== 'route' && route) {
            const action =
              stage === 'follow_up'
                ? { action: 'follow_up', followUpQuery: 'Agent tools' }
                : { action: 'start', topic: 'Agent' };
            return new Response(
              'data: ' +
                JSON.stringify({
                  choices: [
                    {
                      index: 0,
                      delta: { role: 'assistant', content: JSON.stringify(action) },
                      finish_reason: 'stop',
                    },
                  ],
                }) +
                '\n\ndata: [DONE]\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } },
            );
          }
          return new Response(
            JSON.stringify({
              error: { code: 'context_length_exceeded', message: 'private-provider-body' },
            }),
            { status: 400 },
          );
        }) as typeof fetch,
      };
      const engine =
        name === 'manual'
          ? createManualEngine(createChatModel(config, options))
          : createLangChainEngine(createLangChainChatModel(config, options));
      const f = await baseFixture(engine, 5000, true, {
        diagnostic: (record) => {
          records.push(record);
          throw new Error('logger unavailable');
        },
      });
      try {
        const accepted = await f.post('学习 Agent');
        const task = await f.finished(accepted.data.task.taskId);
        assert.equal(task.status, 'failed');
        assert.equal(task.reason, 'context_overflow');
        assert.equal(task.canRetry, false);
        assert.equal(requests, stage === 'route' ? 1 : 2);
        const record = records.find(
          (item) => item.outcome === 'overflow' && item.rejectionSource === 'provider',
        )!;
        assert.ok(record);
        assert.equal(record.stage, stage);
        assert.equal(record.taskId, task.taskId);
        assert.equal(record.requestId, accepted.requestId);
        assert.equal(record.runtimeTaskId !== null, stage === 'learning');
        assert.doesNotMatch(JSON.stringify({ task, records }), /private-provider-body|test-only/);
      } finally {
        await f.close();
      }
    });
  }
}

async function control(
  base: string,
  taskId: string,
  kind: 'stop' | 'retry',
  requestId = randomUUID(),
) {
  const response = await fetch(`${base}/tasks/${taskId}/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestId,
      expectedChatId: (
        (await fetch(base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
      ).data.chatId,
    }),
  });
  const body = (await response.json()) as {
    data: TaskSnapshot;
    error: { code: string; details?: { existingTaskId: string } };
  };
  return { response, ...body, requestId };
}

for (const engineName of ['manual', 'langchain'] as const) {
  function chatFixture(model: Model = createChatScript(), taskTimeoutMs = 5000) {
    return baseFixture(createScriptEngine(engineName, model), taskTimeoutMs);
  }
  test(`${engineName}: routing failures remain failed, safe and non-retryable without a trusted action`, async () => {
    const cases: {
      model: Model;
      reason: string;
      options?: {
        context?: { totalTokens: number; outputTokens: number };
        modelTimeoutMs?: number;
      };
    }[] = [
      {
        model: async () => ({ kind: 'final', text: 'private invalid JSON' }),
        reason: 'route_protocol_error',
      },
      {
        model: async () => ({
          kind: 'tools',
          calls: [{ callId: 'forbidden', name: 'write', arguments: {} }],
        }),
        reason: 'route_protocol_error',
      },
      {
        model: async () => {
          throw new Error('private provider details');
        },
        reason: 'model_error',
      },
      {
        model: async () => {
          throw new ModelProtocolError('private protocol details');
        },
        reason: 'model_protocol_error',
      },
      {
        model: async () => {
          throw new Error('must not call model');
        },
        reason: 'context_overflow',
        options: { context: { totalTokens: 1600, outputTokens: 512 } },
      },
      {
        model: () => new Promise(() => {}),
        reason: 'model_timeout',
        options: { modelTimeoutMs: 10 },
      },
    ];
    for (const scenario of cases) {
      const f = await baseFixture(
        createScriptEngine(engineName, scenario.model),
        5000,
        true,
        scenario.options,
      );
      try {
        const accepted = await f.post('学习 Agent');
        const failed = await f.finished(accepted.data.task.taskId);
        assert.equal(failed.status, 'failed');
        assert.equal(failed.outcome, null);
        assert.equal(failed.reason, scenario.reason);
        assert.equal(failed.error?.code, scenario.reason);
        assert.equal(failed.canRetry, false);
        assert.deepEqual(
          failed.savedMessages.map((message) => message.content),
          ['学习 Agent'],
        );
        assert.equal(JSON.stringify(failed).includes('private'), false);
        assert.equal(
          (await control(f.base, failed.taskId, 'retry')).error.code,
          'retry_not_allowed',
        );
      } finally {
        await f.close();
      }
    }
  });

  test(`${engineName}: completed session can start again without changing previous facts or citations`, async () => {
    const f = await chatFixture();
    const system = openBusinessSystem(f.business);
    try {
      const first = await f.finished((await f.post('学习 Agent')).data.task.taskId);
      const scope = { userId: 'alice', chatId: first.chatId };
      const unit = createChatReadUnit(system);
      const pointer = () => unit.run((work) => work.tasks.getPointer(scope));
      const previous = pointer().currentSessionId!;
      const completed = await f.finished(
        (await f.post('回答：Runtime 执行工具。')).data.task.taskId,
      );
      assert.equal(completed.status, 'completed');
      const facts = system.learning.context.getSession('alice', previous);
      assert.equal(facts.session.status, 'completed');
      const next = await f.finished((await f.post('学习 Agent')).data.task.taskId);
      assert.equal(next.status, 'completed');
      assert.notEqual(pointer().currentSessionId, previous);
      const preserved = system.learning.context.getSession('alice', previous);
      // The topic-wide state version advances when another session starts.
      assert.deepEqual(preserved.session, facts.session);
      assert.deepEqual(preserved.currentStep, facts.currentStep);
      assert.deepEqual(preserved.completion, facts.completion);
      assert.deepEqual((await f.finished(first.taskId)).savedMessages, first.savedMessages);
      const stored = unit.run((work) => work.tasks.getTask(scope, next.taskId))!;
      assert.equal(stored.action?.action, 'start');
      assert.equal(stored.action?.sessionId, pointer().currentSessionId);
    } finally {
      await system.close();
      await f.close();
    }
  });

  test(`${engineName}: clarification reasons and supplied slots persist with distinct replies`, async () => {
    let proposed: unknown = { action: 'clarify' };
    const f = await chatFixture(async () => ({ kind: 'final', text: JSON.stringify(proposed) }));
    const system = openBusinessSystem(f.business);
    try {
      for (const id of ['one', 'two']) {
        system.learning.topics.create({ id, name: id, aliases: ['shared'], parentId: null });
      }
      const replies = new Set<string>();
      for (const [action, reason] of [
        [{ action: 'clarify' }, 'intent_unclear'],
        [{ action: 'start', availableMinutes: 30, goal: '理解原理' }, 'missing_topic'],
        [{ action: 'start', topic: 'missing' }, 'topic_not_found'],
        [{ action: 'start', topic: 'shared' }, 'topic_ambiguous'],
        [{ action: 'submit_answer' }, 'action_conflict'],
      ] as const) {
        proposed = action;
        const done = await f.finished((await f.post('原始请求')).data.task.taskId);
        assert.equal(done.status, 'completed');
        assert.equal(done.outcome, 'needs_clarification');
        assert.equal(done.error, null);
        assert.equal(done.savedMessages.length, 2);
        const reply = done.savedMessages.find((message) => message.role === 'assistant')!;
        replies.add(reply.content);
        const unit = createChatReadUnit(system);
        const scope = { userId: 'alice', chatId: done.chatId };
        const stored = unit.run((work) => work.tasks.getTask(scope, done.taskId))!;
        assert.equal(stored.action?.clarificationReason, reason);
        assert.equal(unit.run((work) => work.tasks.getPointer(scope)).currentSessionId, null);
        if (reason === 'missing_topic') {
          assert.equal(stored.action?.pendingAction, 'start');
          assert.equal(stored.action?.availableMinutes, 30);
          assert.equal(stored.action?.goal, '理解原理');
        }
      }
      assert.equal(replies.size, 5);
    } finally {
      await system.close();
      await f.close();
    }
  });
  test(`${engineName}: stop during routing persists request, discards late output and never advances latest`, async () => {
    const f = await chatFixture(() => new Promise(() => {}));
    try {
      const first = await f.post('尚未路由');
      const stop = await control(f.base, first.data.task.taskId, 'stop');
      assert.equal(stop.response.status, 202);
      assert.equal(stop.data.status, 'stopping');
      const final = await f.finished(first.data.task.taskId);
      assert.equal(final.status, 'cancelled');
      assert.equal(final.reason, 'user_stop');
      assert.equal(final.canRetry, false);
      assert.equal(final.savedMessages.length, 1);
      const replay = await control(f.base, final.taskId, 'stop', stop.requestId);
      assert.equal(replay.response.status, 200);
      assert.equal(replay.data.revision, final.revision);
      const request = (await (await fetch(`${f.base}/chat/requests/${stop.requestId}`)).json()) as {
        data: { kind: string; task: TaskSnapshot };
      };
      assert.equal(request.data.kind, 'stop');
      assert.equal(request.data.task.taskId, final.taskId);
      assert.equal(
        (await control(f.base, final.taskId, 'retry', stop.requestId)).error.code,
        'request_conflict',
      );
      assert.equal((await control(f.base, final.taskId, 'retry')).error.code, 'retry_not_allowed');
    } finally {
      await f.close();
    }
  });

  test(`${engineName}: retry after saved evaluation continues without routing or evaluating again; unique successor and replay`, async () => {
    const script = createChatScript();
    let fail = true;
    let routes = 0;
    let evaluations = 0;
    const f = await chatFixture(async (context, signal) => {
      if (context.system.startsWith('CHAT_ROUTER')) {
        routes += 1;
      }
      if (
        fail &&
        context.messages.some(
          (m) =>
            m.role === 'tool' &&
            m.observation.toolName === 'submit_evaluation' &&
            m.observation.result.status === 'success',
        )
      ) {
        throw new Error('after evaluation');
      }
      const result = await script(context, signal);
      if (result.kind === 'tools') {
        evaluations += result.calls.filter((call) => call.name === 'submit_evaluation').length;
      }
      return result;
    });
    try {
      await f.finished((await f.post('学习 Agent')).data.task.taskId);
      const original = await f.post('回答：Runtime 执行工具。');
      const failed = await f.finished(original.data.task.taskId);
      assert.equal(failed.canRetry, true);
      const evaluated = failed.savedMessages.find((m) => m.content.includes('演示预设评价'))!;
      assert.ok(evaluated);
      const counts = { routes, evaluations };
      fail = false;
      const attempts = await Promise.all([
        control(f.base, failed.taskId, 'retry'),
        control(f.base, failed.taskId, 'retry'),
      ]);
      const accepted = attempts.find((item) => item.response.status === 202)!;
      const rejected = attempts.find((item) => item.response.status === 409)!;
      assert.ok(accepted);
      assert.equal(rejected.error.details?.existingTaskId, accepted.data.taskId);
      const done = await f.finished(accepted.data.taskId);
      assert.equal(done.status, 'completed');
      assert.equal(routes, counts.routes);
      assert.equal(evaluations, counts.evaluations);
      assert.ok(
        done.savedMessages.some(
          (m) => m.messageId === evaluated.messageId && m.taskId === failed.taskId,
        ),
      );
      assert.equal(done.savedMessages.filter((m) => m.role === 'user').length, 1);
      const replay = await control(f.base, failed.taskId, 'retry', accepted.requestId);
      assert.equal(replay.response.status, 200);
      assert.equal(replay.data.taskId, done.taskId);
      const old = await f.finished(failed.taskId);
      assert.equal(old.canRetry, false);
      assert.equal(old.revision, failed.revision + 1);
      const terminalStop = await control(f.base, done.taskId, 'stop');
      assert.equal(terminalStop.response.status, 200);
      assert.equal(terminalStop.data.status, 'completed');
    } finally {
      await f.close();
    }
  });

  test(`${engineName}: stop after saved question interrupts session; retry displays same question and new send invalidates retry`, async () => {
    const script = createChatScript();
    let held!: () => void;
    const ready = new Promise<void>((resolve) => {
      held = resolve;
    });
    const engine = createScriptEngine(engineName, script);
    const f = await baseFixture({
      ...engine,
      run(input, dependencies, signal) {
        return engine.run(
          input,
          {
            ...dependencies,
            tools: {
              ...dependencies.tools,
              async execute(call, invocation) {
                const observation = await dependencies.tools.execute(call, invocation);
                if (call.name === 'save_step' && observation.result.status === 'success') {
                  // Hold at the committed tool boundary, before delivery/cancellation checks.
                  held();
                  if (!invocation.signal.aborted) {
                    await new Promise<void>((resolve) =>
                      invocation.signal.addEventListener('abort', () => resolve(), { once: true }),
                    );
                  }
                }
                return observation;
              },
            },
          },
          signal,
        );
      },
    });
    try {
      const accepted = await f.post('学习 Agent');
      await ready;
      await control(f.base, accepted.data.task.taskId, 'stop');
      const cancelled = await f.finished(accepted.data.task.taskId);
      assert.equal(cancelled.canRetry, true);
      const inspect = openBusinessSystem(f.business);
      try {
        const task = createChatReadUnit(inspect).run((work) =>
          work.tasks.getTask(
            {
              userId: 'alice',
              chatId: cancelled.chatId,
            },
            cancelled.taskId,
          ),
        )!;
        assert.equal(
          inspect.learning.context.getSession('alice', task.action!.sessionId!).session.status,
          'interrupted',
        );
      } finally {
        await inspect.close();
      }
      const retry = await control(f.base, cancelled.taskId, 'retry');
      const display = await f.finished(retry.data.taskId);
      assert.equal(display.outcome, 'display');
      assert.deepEqual(
        display.savedMessages.map((m) => m.messageId),
        cancelled.savedMessages.map((m) => m.messageId),
      );
      await f.finished((await f.post('切换：不存在的主题')).data.task.taskId);
      assert.equal(
        (await control(f.base, cancelled.taskId, 'retry')).error.code,
        'retry_not_allowed',
      );
    } finally {
      await f.close();
    }
  });

  test(`${engineName}: next question after evaluation completes without a redundant model call or retry`, async () => {
    const script = createChatScript();
    let calls = 0;
    const f = await chatFixture(async (context, signal) => {
      calls += 1;
      const evaluated = context.messages.some(
        (m) =>
          m.role === 'tool' &&
          m.observation.toolName === 'submit_evaluation' &&
          m.observation.result.status === 'success',
      );
      if (
        evaluated &&
        context.messages.some(
          (m) =>
            m.role === 'tool' &&
            m.observation.toolName === 'save_step' &&
            m.observation.result.status === 'success',
        )
      ) {
        throw new Error('failure after next question commit');
      }
      const result = await script(context, signal);
      if (evaluated && result.kind === 'tools') {
        return {
          kind: 'tools',
          calls: result.calls.map((call) => {
            if (call.name === 'save_step') {
              return {
                ...call,
                arguments: {
                  ...(call.arguments as Record<string, unknown>),
                  kind: 'question',
                  assessmentLevel: 1,
                  content: '下一题：业务层负责什么？',
                },
              };
            }
            return call;
          }),
        };
      }
      return result;
    });
    try {
      await f.finished((await f.post('学习 Agent')).data.task.taskId);
      const original = await f.finished((await f.post('回答：Runtime。')).data.task.taskId);
      assert.equal(original.status, 'completed');
      assert.equal(original.runtimeReason, 'completed');
      assert.equal(original.canRetry, false);
      assert.ok(original.savedMessages.some((m) => m.content.startsWith('下一题')));
      const previousCalls = calls;
      const retried = await control(f.base, original.taskId, 'retry');
      assert.equal(retried.error.code, 'retry_not_allowed');
      const result = await f.finished((await f.post('继续')).data.task.taskId);
      assert.equal(result.outcome, 'display');
      assert.equal(calls, previousCalls + 1); // Only the new message is routed.
      const question = original.savedMessages.find((m) => m.content.startsWith('下一题'))!;
      assert.ok(result.savedMessages.some((m) => m.messageId === question.messageId));
    } finally {
      await f.close();
    }
  });

  test(`${engineName}: graceful close cancels a model ignoring abort and commits server_shutdown before database close`, async () => {
    const f = await chatFixture(() => new Promise(() => {}));
    try {
      const accepted = await f.post('hello');
      await f.api.close();
      const api = await openChatApi({ userId: 'alice', port: 0, business: f.business });
      try {
        assert.equal(api.pendingTaskId, null);
        assert.ok(api.address && typeof api.address === 'object');
        const response = await fetch(
          `http://127.0.0.1:${api.address.port}/api/v1/tasks/${accepted.data.task.taskId}`,
        );
        const body = (await response.json()) as { data: TaskSnapshot };
        assert.equal(body.data.reason, 'server_shutdown');
        assert.equal(body.data.status, 'failed');
      } finally {
        await api.close();
      }
    } finally {
      await f.close();
    }
  });

  for (const stage of ['router', 'submit_evaluation', 'save_step', 'stopping']) {
    test(`${engineName}: abrupt child process exit at ${stage}: startup reconciles original request without model replay`, async () => {
      const f = await chatFixture();
      await f.api.close();
      const child = fork(
        new URL('../../support/chat-process.js', import.meta.url),
        [f.business.config.databasePath, stage, engineName],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      );
      let childError = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        childError += chunk.toString();
      });
      let held = false;
      child.on('message', (message) => {
        if ((message as { type: string }).type === 'held') {
          held = true;
        }
      });
      try {
        const ready = await new Promise<{ address: { port: number } }>((resolve, reject) => {
          child.on('message', (message) => {
            if ((message as { type: string }).type === 'ready') {
              resolve(message as { address: { port: number } });
            }
          });
          child.once('exit', () => reject(new Error(childError)));
        });
        const base = `http://127.0.0.1:${ready.address.port}/api/v1`;
        async function send(text: string) {
          const requestId = randomUUID();
          const response = await fetch(base + '/chat/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requestId,
              expectedChatId: (
                (await fetch(base + '/chat').then((r) => r.json())) as { data: { chatId: string } }
              ).data.chatId,
              text,
            }),
          });
          assert.equal(response.status, 202);
          return { ...((await response.json()) as { data: { task: TaskSnapshot } }), requestId };
        }
        let accepted = await send(stage === 'router' ? 'hello' : '学习 Agent');
        if (stage === 'submit_evaluation') {
          for (let i = 0; i < 500; i += 1) {
            const snapshot = (await (
              await fetch(base + '/tasks/' + accepted.data.task.taskId)
            ).json()) as { data: TaskSnapshot };
            if (snapshot.data.status === 'completed') {
              break;
            }
            await setTimeout(10);
          }
          accepted = await send('回答：Runtime。');
        }
        for (let i = 0; i < 500 && !held; i += 1) {
          await setTimeout(10);
        }
        assert.equal(held, true);
        let stopRequest: Promise<unknown> | undefined;
        if (stage === 'stopping') {
          const stopped = new Promise<void>((resolve) =>
            child.on('message', (message) => {
              if ((message as { type: string }).type === 'stop-held') {
                resolve();
              }
            }),
          );
          stopRequest = control(base, accepted.data.task.taskId, 'stop').catch(() => {});
          await stopped;
        }
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
        await stopRequest;
        let calls = 0;
        const api = await openChatApi({
          userId: 'alice',
          port: 0,
          business: f.business,
          model: async () => {
            calls += 1;
            return { kind: 'final', text: '{"action":"clarify"}' };
          },
        });
        try {
          assert.equal(api.pendingTaskId, accepted.data.task.taskId);
          assert.ok(api.address && typeof api.address === 'object');
          const recoveredBase = `http://127.0.0.1:${api.address.port}/api/v1`;
          const result = (await (
            await fetch(recoveredBase + '/chat/requests/' + accepted.requestId)
          ).json()) as { data: { task: TaskSnapshot } };
          const task = result.data.task;
          assert.equal(task.status, 'failed');
          assert.equal(task.reason, 'server_restarted');
          assert.equal(task.canRetry, !['router', 'stopping'].includes(stage));
          if (stage === 'submit_evaluation') {
            assert.ok(task.savedMessages.some((m) => m.content.includes('演示预设评价')));
          }
          assert.equal(calls, 0);
          const stop = await control(recoveredBase, task.taskId, 'stop');
          assert.equal(stop.response.status, 200);
          assert.equal(stop.data.revision, task.revision);
        } finally {
          await api.close();
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit');
          child.kill('SIGKILL');
          await exited;
        }
        await f.close();
      }
    });
  }
}

for (const engineName of ['manual', 'langchain'] as const) {
  for (const stage of ['route', 'learning', 'follow_up'] as const) {
    test(`${engineName}: ${stage} diagnostic is correlated, private and independent of logger failure`, async () => {
      const records: ContextDiagnostic[] = [];
      const script = createChatScript();
      let calls = 0;
      const model: Model = async (context, signal, delta) => {
        calls += 1;
        if (context.system.startsWith('CHAT_ROUTER')) {
          const action =
            stage === 'follow_up'
              ? { action: 'follow_up', followUpQuery: 'Agent tools' }
              : { action: 'start', topic: 'Agent' };
          return { kind: 'final', text: JSON.stringify(action) };
        }
        return script(context, signal, delta);
      };
      const fixture = await baseFixture(createScriptEngine(engineName, model), 5000, true, {
        modelName: 'offline-fixture',
        context: {
          totalTokens: 20000,
          outputTokens: 0,
          protocolTokens: 123,
          estimate: (value) => {
            const text = JSON.stringify(value);
            let isTarget = text.includes('"role":"system"') && !text.includes('CHAT_ROUTER');
            if (stage === 'route') {
              isTarget = text.includes('CHAT_ROUTER');
            } else if (stage === 'follow_up') {
              isTarget = text.includes('CHAT_FOLLOW_UP');
            }
            return isTarget ? 30000 : 100;
          },
        },
        diagnostic: (record) => {
          records.push(structuredClone(record));
          return Promise.reject(new Error('logging unavailable'));
        },
      });
      try {
        const accepted = await fixture.post('start Agent private-marker');
        const task = await fixture.finished(accepted.data.task.taskId);
        assert.equal(task.status, 'failed');
        const diagnostic = records.find(
          (record) => record.stage === stage && record.outcome === 'overflow',
        );
        assert.ok(diagnostic);
        assert.equal(diagnostic.requestId, accepted.requestId);
        assert.equal(diagnostic.taskId, accepted.data.task.taskId);
        assert.equal(diagnostic.engine, engineName);
        assert.equal(diagnostic.model, 'offline-fixture');
        assert.equal(diagnostic.rejectionSource, 'local');
        assert.equal(diagnostic.budget.reservedProtocol, 123);
        assert.equal(diagnostic.runtimeTaskId !== null, stage === 'learning');
        assert.ok(diagnostic.round >= 1);
        assert.equal(calls, stage === 'route' ? 0 : 1);
        assert.doesNotMatch(JSON.stringify(records), /private-marker|CHAT_ROUTER|CHAT_FOLLOW_UP/);
        assert.doesNotMatch(JSON.stringify(task), /estimatorKind|estimatedBeforeTrimming/);
      } finally {
        await fixture.close();
      }
    });
  }
  test(`${engineName}: throwing diagnostic sink does not prevent successful saved results`, async () => {
    const fixture = await baseFixture(
      createScriptEngine(engineName, createChatScript()),
      5000,
      true,
      {
        diagnostic: () => {
          throw new Error('logger failed');
        },
      },
    );
    try {
      const accepted = await fixture.post('学习 Agent');
      const task = await fixture.finished(accepted.data.task.taskId);
      assert.equal(task.status, 'completed');
    } finally {
      await fixture.close();
    }
  });
}

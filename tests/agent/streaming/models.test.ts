import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ModelProtocolError,
  type ContextSnapshot,
  type Model,
  type ToolCallDelta,
} from '../../../src/agent/contracts.js';
import { createChatModel } from '../../../src/infrastructure/models/chat-model.js';
import { readChatStream } from '../../../src/infrastructure/models/chat-stream.js';
import {
  asProjectModel,
  createLangChainChatModel,
  toolCallDeltas,
} from '../../../src/infrastructure/models/langchain/model.js';
import { loadModelConfig } from '../../../src/infrastructure/models/model-config.js';
import { createLangChainEngine } from '../../../src/agent/engines/langchain/engine.js';
import { createContextBuilder } from '../../../src/agent/runtime/context.js';
import { createToolRegistry } from '../../../src/agent/tools/tools.js';

const context: ContextSnapshot = {
  system: 'Rules',
  messages: [{ role: 'user', text: 'Explain Agent tools' }],
  tools: [],
};

function frame(delta: unknown, finish: string | null = null): string {
  return (
    'data: ' +
    JSON.stringify({
      id: 'offline',
      object: 'chat.completion.chunk',
      model: 'offline',
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  );
}

function stream(deltas: readonly unknown[], finish: string | null = 'tool_calls'): Response {
  const ending = finish === null ? '' : frame({}, finish);
  return new Response(deltas.map((delta) => frame(delta)).join('') + ending + 'data: [DONE]\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function adapter(engine: 'manual' | 'langchain', request: typeof fetch): Model {
  const config = loadModelConfig();
  const options = { environment: { [config.apiKeyEnv]: 'offline-only' }, fetch: request };
  if (engine === 'manual') {
    return createChatModel(config, options);
  }
  return asProjectModel(createLangChainChatModel(config, options));
}

const tools = [
  {
    role: 'assistant',
    tool_calls: [
      {
        index: 0,
        id: 'step-call',
        type: 'function',
        function: { name: 'save_', arguments: '{"content":' },
      },
      {
        index: 1,
        id: 'feedback-call',
        type: 'function',
        function: { name: 'submit_evaluation', arguments: '{"feedback":"你' },
      },
    ],
  },
  {
    tool_calls: [
      { index: 1, function: { arguments: '答对了"}' } },
      { index: 0, function: { name: 'step', arguments: '"Agent 通过工具行动"}' } },
    ],
  },
];

for (const engine of ['manual', 'langchain'] as const) {
  test(`${engine}: separate ordinary text from interleaved tool name/argument fragments`, async () => {
    const text: string[] = [];
    const deltas: ToolCallDelta[] = [];
    const model = adapter(engine, async () =>
      stream([{ role: 'assistant', content: 'Thinking aloud' }, ...tools]),
    );
    const action = await model(
      context,
      new AbortController().signal,
      (part) => text.push(part),
      (delta) => deltas.push(delta),
    );

    assert.equal(text.join(''), 'Thinking aloud');
    assert.deepEqual(action, {
      kind: 'tools',
      calls: [
        { callId: 'step-call', name: 'save_step', arguments: { content: 'Agent 通过工具行动' } },
        {
          callId: 'feedback-call',
          name: 'submit_evaluation',
          arguments: { feedback: '你答对了' },
        },
      ],
    });
    for (const [index, name, content] of [
      [0, 'save_step', '{"content":"Agent 通过工具行动"}'],
      [1, 'submit_evaluation', '{"feedback":"你答对了"}'],
    ] as const) {
      const selected = deltas.filter((delta) => delta.index === index);
      assert.equal(selected.map((delta) => delta.nameDelta ?? '').join(''), name);
      assert.equal(selected.map((delta) => delta.argumentsDelta ?? '').join(''), content);
    }
    assert.equal(deltas[0]?.id, 'step-call');
    assert.ok(deltas.some((delta) => delta.index === 1 && !delta.id && delta.argumentsDelta));
  });

  test(`${engine}: tool-only fragments arrive before the complete model result`, async () => {
    const encoder = new TextEncoder();
    let release!: () => void;
    let observed!: () => void;
    const ready = new Promise<void>((resolve) => {
      observed = resolve;
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame(tools[0])));
        release = () => {
          controller.enqueue(
            encoder.encode(frame(tools[1]) + frame({}, 'tool_calls') + 'data: [DONE]\n\n'),
          );
          controller.close();
        };
      },
    });
    const model = adapter(
      engine,
      async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    );
    let completed = false;
    let ordinary = 0;
    const pending = model(
      context,
      new AbortController().signal,
      () => {
        ordinary += 1;
      },
      () => observed(),
    ).then((action) => {
      completed = true;
      return action;
    });

    await ready;
    assert.equal(completed, false);
    assert.equal(ordinary, 0);
    release();
    assert.equal((await pending).kind, 'tools');
  });

  test(`${engine}: failed observers do not change results or repeat requests`, async () => {
    let requests = 0;
    const model = adapter(engine, async () => {
      requests += 1;
      return stream([{ role: 'assistant', content: 'Preface' }, ...tools]);
    });
    const action = await model(
      context,
      new AbortController().signal,
      () => {
        throw new Error('Text observer unavailable');
      },
      () => {
        throw new Error('Tool observer unavailable');
      },
    );

    assert.equal(action.kind, 'tools');
    assert.equal(requests, 1);
  });

  test(`${engine}: preview delivery preserves final JSON and completion validation`, async () => {
    for (const [argumentsText, finish] of [
      ['{"content":oops}', 'tool_calls'],
      ['{"content":"partial"', 'tool_calls'],
      ['{"content":"partial"}', 'length'],
      ['{"content":"partial"}', null],
    ] as const) {
      let observations = 0;
      const model = adapter(engine, async () =>
        stream(
          [
            {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'invalid-call',
                  type: 'function',
                  function: { name: 'save_step', arguments: argumentsText },
                },
              ],
            },
          ],
          finish,
        ),
      );
      await assert.rejects(
        model(context, new AbortController().signal, undefined, () => {
          observations += 1;
        }),
        ModelProtocolError,
      );
      assert.equal(observations, 1);
    }
  });

  test(`${engine}: cancellation stops late tool and ordinary callbacks`, async () => {
    const controller = new AbortController();
    let observed = 0;
    let lateText = 0;
    const model = adapter(engine, async () =>
      stream([...tools, { content: 'late text after cancellation' }]),
    );
    await assert.rejects(
      model(
        context,
        controller.signal,
        () => {
          lateText += 1;
        },
        () => {
          observed += 1;
          controller.abort();
        },
      ),
    );
    assert.equal(observed, 1);
    assert.equal(lateText, 0);
  });
}

test('manual stream preserves its fourth usage callback while appending tool observation', async () => {
  let usage: unknown;
  let toolsObserved = 0;
  const response = new Response(
    frame(tools[0]) +
      frame(tools[1], 'tool_calls') +
      'data: {"choices":[],"usage":{"prompt_tokens":12}}\n\ndata: [DONE]\n\n',
  );
  await readChatStream(
    response,
    new AbortController().signal,
    undefined,
    (value) => {
      usage = value;
    },
    () => {
      toolsObserved += 1;
    },
  );
  assert.deepEqual(usage, { prompt_tokens: 12 });
  assert.equal(toolsObserved, 4);
});

test('LangChain normalization does not invent missing or malformed source indices', () => {
  assert.deepEqual(toolCallDeltas(null), []);
  assert.deepEqual(toolCallDeltas({ tool_call_chunks: 'invalid' }), []);
  assert.deepEqual(
    toolCallDeltas({
      tool_call_chunks: [
        { name: 'save_step', args: '{' },
        { index: -1, args: '{' },
        { index: 1, id: 42 },
        { index: 2, id: null, name: null, args: '"text"' },
      ],
    }),
    [{ index: 2, argumentsDelta: '"text"' }],
  );
});

test('existing three-parameter script models still satisfy the Model contract', async () => {
  const model: Model = async (_context, _signal, onDelta) => {
    onDelta?.('offline');
    return { kind: 'final', text: 'offline' };
  };
  let text = '';
  let toolFragments = 0;
  const action = await model(
    context,
    new AbortController().signal,
    (delta) => {
      text += delta;
    },
    () => {
      toolFragments += 1;
    },
  );
  assert.equal(text, 'offline');
  assert.equal(toolFragments, 0);
  assert.deepEqual(action, { kind: 'final', text: 'offline' });
});

test('native LangChain engine requires complete JSON and uses the complete fragmented name', async () => {
  for (const complete of [false, true]) {
    let requests = 0;
    const saved: unknown[] = [];
    const config = loadModelConfig();
    const model = createLangChainChatModel(config, {
      environment: { [config.apiKeyEnv]: 'offline-only' },
      fetch: async () => {
        requests += 1;
        return stream([
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'native-save',
                type: 'function',
                function: { name: 'save_', arguments: '{"content":"Validated body"' },
              },
            ],
          },
          {
            tool_calls: [{ index: 0, function: { name: 'step', arguments: complete ? '}' : '' } }],
          },
        ]);
      },
    });
    const result = await createLangChainEngine(model).run(
      {
        taskId: 'native-stream',
        scope: { userId: 'u', sessionId: 's', requestId: 'r', action: 'start' },
        text: 'Learn tools',
      },
      {
        tools: createToolRegistry([
          {
            description: {
              name: 'save_step',
              description: 'Save a validated body',
              kind: 'write',
              parameters: {
                type: 'object',
                properties: { content: { type: 'string' } },
                required: ['content'],
              },
            },
            actions: ['start'],
            validate: (value) => value as { content: string },
            execute(value) {
              saved.push(value);
              return { status: 'success', data: { stepId: 'saved-step' } };
            },
          },
        ]),
        buildContext: createContextBuilder(),
        afterToolReason: () => 'completed',
      },
    );
    assert.equal(requests, 1);
    assert.equal(result.reason, complete ? 'completed' : 'model_protocol_error');
    assert.deepEqual(saved, complete ? [{ content: 'Validated body' }] : []);
  }
});

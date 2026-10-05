import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chatFixture } from '../../../scripts/support/langchain/chat-fixture.js';
import { openChatApi } from '../../../src/bootstrap/chat/api.js';
import { loadDebugConfig, validateDebugConfig } from '../../../src/bootstrap/debug/config.js';
import { createScriptEngine } from '../../../fixtures/agent/langchain/script.js';
import { createChatScript } from '../../../fixtures/agent/chat-script.js';

test('capacity configuration cannot exceed the public page and preview wire limits', () => {
  assert.throws(
    () => validateDebugConfig({ ...loadDebugConfig(), maxEventPageBytes: 131073 }),
    /capacity/,
  );
  assert.throws(
    () => validateDebugConfig({ ...loadDebugConfig(), maxModelPreviewBytes: 65537 }),
    /capacity/,
  );
});

test('read-only, real labels, langchain and disabled debug reflect startup', async () => {
  const fixture = await chatFixture(createScriptEngine('langchain', createChatScript()));
  try {
    const env = (await fetch(fixture.base + '/debug/environment').then((r) => r.json())) as any;
    assert.equal(env.data.engine, 'langchain');
    const api = await openChatApi({ userId: 'alice', port: 0, business: fixture.business });
    try {
      assert.ok(api.address && typeof api.address === 'object');
      const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/debug/environment`);
      const { data } = (await response.json()) as any;
      assert.equal(data.serviceMode, 'read');
      assert.equal(data.engine, null);
      assert.equal(data.model, null);
      assert.equal(data.capabilities.execution, false);
      assert.notEqual(data.serverInstanceId, env.data.serverInstanceId);
    } finally {
      await api.close();
    }
  } finally {
    await fixture.close();
  }
  const real = await chatFixture(createChatScript(), 5000, true, {
    serviceMode: 'real',
    modelName: 'local-provider-test',
  });
  try {
    const { data } = (await fetch(real.base + '/debug/environment').then((r) => r.json())) as any;
    assert.equal(data.serviceMode, 'real');
    assert.equal(data.model, 'local-provider-test');
  } finally {
    await real.close();
  }
  const disabled = await chatFixture(createChatScript(), 5000, true, {
    debug: { ...loadDebugConfig(), enabled: false },
  });
  try {
    for (const path of [
      '/environment',
      '/tasks/latest',
      '/tasks/task',
      '/tasks/task/events',
      '/tasks/task/model-calls/call',
      '/learning-context',
      '/reset-learning',
      '/reset-learning/requests/' + randomUUID(),
    ]) {
      const response = await fetch(
        disabled.base + '/debug' + path,
        path === '/reset-learning' ? { method: 'POST' } : {},
      );
      assert.equal(response.status, 404);
      assert.equal(((await response.json()) as any).error.code, 'debug_disabled');
    }
    assert.equal((await disabled.post('你好')).response.status, 202);
  } finally {
    await disabled.close();
  }
  await assert.rejects(
    openChatApi({ userId: 'alice', port: 0, debug: { ...loadDebugConfig(), maxEventsPerTask: 0 } }),
    /configuration/,
  );
});

test('environment exposes actual startup and does not run a model', async () => {
  const f = await chatFixture();
  try {
    const response = await fetch(f.base + '/debug/environment');
    assert.equal(response.status, 200);
    const { data } = (await response.json()) as any;
    assert.equal(data.protocolVersion, '0.4');
    assert.equal(data.debugProtocolVersion, '1.0');
    assert.equal(data.serviceMode, 'script');
    assert.equal(data.engine, 'manual');
    assert.equal(data.model, 'offline-script');
    assert.equal(data.capabilities.execution, true);
    assert.ok(data.serverInstanceId);
  } finally {
    await f.close();
  }
});

test('identity is mandatory and stale identity precedes task acceptance and controls', async () => {
  const f = await chatFixture();
  try {
    const { data: chat } = (await fetch(f.base + '/chat').then((r) => r.json())) as any;
    const send = (body: unknown) =>
      fetch(f.base + '/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal((await send({ requestId: randomUUID(), text: '你好' })).status, 400);
    const stale = await send({ requestId: randomUUID(), expectedChatId: 'old', text: '你好' });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as any).error.code, 'stale_chat');
    const input = { requestId: randomUUID(), expectedChatId: chat.chatId, text: '你好' };
    const accepted = await send(input);
    assert.equal(accepted.status, 202);
    const body = (await accepted.json()) as any;
    assert.equal((await send(input)).status, 200);
    for (const action of ['stop', 'retry']) {
      const response = await fetch(f.base + '/tasks/' + body.data.task.taskId + '/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: randomUUID(), expectedChatId: 'old' }),
      });
      assert.equal(response.status, 409);
      assert.equal(((await response.json()) as any).error.code, 'stale_chat');
    }
    await f.finished(body.data.task.taskId);
  } finally {
    await f.close();
  }
});

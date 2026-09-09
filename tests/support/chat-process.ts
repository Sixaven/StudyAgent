import { createScriptEngine } from '../../fixtures/agent/langchain/script.js';
import { openChatApi } from '../../src/bootstrap/chat/api.js';
import { loadConfig } from '../../src/bootstrap/config.js';
import { createChatScript } from '../../fixtures/agent/chat-script.js';
import { persistentSource } from '../../scripts/support/agent/persistent-fixture.js';

const [databasePath, stage, engineName = 'manual'] = process.argv.slice(2);
const script = createChatScript();
const engine = createScriptEngine(
  engineName === 'langchain' ? 'langchain' : 'manual',
  async (context, signal) => {
    process.send?.({ type: 'model' });
    if (['router', 'stopping'].includes(stage!) && context.system.startsWith('CHAT_ROUTER')) {
      process.send?.({ type: 'held' });
      if (stage === 'stopping') {
        signal.addEventListener(
          'abort',
          () => {
            process.send?.({ type: 'stop-held' });
            // Freeze after the real stop transaction, before execution can finalize.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
          },
          { once: true },
        );
      }
      return new Promise(() => {});
    }
    return script(context, signal);
  },
);
const api = await openChatApi({
  userId: 'alice',
  port: 0,
  business: {
    config: loadConfig({ STUDY_DATABASE_PATH: databasePath }),
    sources: [persistentSource],
  },
  engine: {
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
              if (call.name === stage && observation.result.status === 'success') {
                // The committed write survives process exit, even without another model round.
                process.send?.({ type: 'held' });
                await new Promise(() => {});
              }
              return observation;
            },
          },
        },
        signal,
      );
    },
  },
});
process.send?.({ type: 'ready', address: api.address });
process.on('message', (message) => {
  if (message === 'close') {
    void api.close().then(() => process.disconnect?.());
  }
});

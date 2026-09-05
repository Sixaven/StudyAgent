import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { openBusiness } from '../../src/bootstrap/business.js';
import { loadConfig } from '../../src/bootstrap/config.js';

// Isolated demo database: never use STUDY_DATABASE_PATH or normal user records.
const config = loadConfig({
  STUDY_DATABASE_PATH: resolve('var/demo/learning.sqlite'),
});
const app = openBusiness({
  config,
});
const userId = 'demo-user';
const operationId = () => randomUUID();
const command = process.argv[2] ?? 'run';

try {
  if (command === 'inspect') {
    const sessionId = process.argv[3];

    if (sessionId) {
      console.log(
        JSON.stringify(
          {
            context: app.context.getSession(userId, sessionId),
            steps: app.context.getSteps(userId, sessionId, {
              offset: 0,
              limit: 100,
            }),
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        JSON.stringify(
          app.context.getProfile({
            userId,
            topicId: 'demo-mcp',
          }),
          null,
          2,
        ),
      );
    }
  } else if (command === 'run') {
    app.topics.create({
      id: 'demo-mcp',
      name: 'MCP',
      aliases: ['模型上下文协议'],
      parentId: null,
    });

    const session = app.sessions.start({
      userId,
      topicId: 'demo-mcp',
      originalRequest: '我有 30 分钟，想学习 MCP',
      availableMinutes: 30,
      goal: '理解客户端和服务端的关系',
      operationId: operationId(),
    });

    app.steps.append({
      userId,
      sessionId: session.id,
      operationId: operationId(),
      sequence: 0,
      kind: 'explanation',
      content: '固定业务样例：MCP 客户端连接服务端，调用服务端提供的工具。本演示不调用模型。',
      references: [],
    });

    const question = app.steps.append({
      userId,
      sessionId: session.id,
      operationId: operationId(),
      sequence: 1,
      kind: 'question',
      assessmentLevel: 2,
      content: '客户端和服务端分别承担什么职责？',
      references: [],
    });

    app.sessions.interrupt({
      userId,
      sessionId: session.id,
      operationId: operationId(),
    });
    app.close();

    const reopened = openBusiness({
      config,
    });

    try {
      const restored = reopened.sessions.resume({
        userId,
        sessionId: session.id,
        operationId: operationId(),
      });

      reopened.steps.submit({
        userId,
        sessionId: session.id,
        stepId: question.id,
        operationId: operationId(),
        answer: '客户端请求工具调用，服务端提供并执行工具。',
        evaluation: {
          result: 'correct',
          feedback: '固定结构化评价：职责区分正确。',
        },
      });

      const result = reopened.completion.complete({
        userId,
        sessionId: session.id,
        operationId: operationId(),
      });
      const repeated = reopened.completion.complete({
        userId,
        sessionId: session.id,
        operationId: operationId(),
      });

      console.log(
        JSON.stringify(
          {
            database: config.databasePath,
            sessionId: session.id,
            restoredStatus: restored.status,
            completion: result,
            duplicateCompletionUnchanged: JSON.stringify(result) === JSON.stringify(repeated),
            profile: reopened.context.getProfile({
              userId,
              topicId: 'demo-mcp',
            }),
          },
          null,
          2,
        ),
      );
    } finally {
      reopened.close();
    }
  } else {
    throw new Error('Usage: npm run learning:demo -- [run | inspect [sessionId]]');
  }
} finally {
  app.close();
}

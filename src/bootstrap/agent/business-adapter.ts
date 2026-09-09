import type { AgentBusinessPort } from '../../agent/learning/business-port.js';
import type { openBusinessSystem } from '../business.js';

/** Bind methods explicitly: neither management, stores nor close escape to tools. */
export function createAgentBusiness(
  system: Pick<ReturnType<typeof openBusinessSystem>, 'learning' | 'knowledge'>,
): AgentBusinessPort {
  const { learning, knowledge } = system;
  return {
    topics: {
      get: learning.topics.get.bind(learning.topics),
      resolve: learning.topics.resolve.bind(learning.topics),
      list: learning.topics.list.bind(learning.topics),
    },
    sessions: {
      start: learning.sessions.start.bind(learning.sessions),
      resume: learning.sessions.resume.bind(learning.sessions),
      interrupt: learning.sessions.interrupt.bind(learning.sessions),
      fail: learning.sessions.fail.bind(learning.sessions),
    },
    steps: {
      append: learning.steps.append.bind(learning.steps),
      submit: learning.steps.submit.bind(learning.steps),
    },
    completion: { complete: learning.completion.complete.bind(learning.completion) },
    context: {
      getSession: learning.context.getSession.bind(learning.context),
      getSubmission: learning.context.getSubmission.bind(learning.context),
      getHistory: learning.context.getHistory.bind(learning.context),
    },
    knowledge: { query: knowledge.query.query.bind(knowledge.query) },
  };
}

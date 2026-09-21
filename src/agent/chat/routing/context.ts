import type { ChatTurnContext } from '../../../application/chat/services/execution.js';
import type { RoutingContext } from '../contracts.js';
import type { LearningSnapshot } from '../../learning/business-port.js';
import { contextBudget, type BudgetInput } from '../../context/budget.js';
import type { ContextSnapshot } from '../../contracts.js';
import type { Evidence } from '../../../business/knowledge/index.js';
import { selectCompleteItems } from '../../context/evidence-selection.js';
import { referenceId, uniqueEvidence } from '../../context/projection.js';

export function followUpModelContext(
  system: string,
  data: RoutingContext & Record<string, unknown>,
  candidates: readonly Evidence[],
  inputBudget: BudgetInput,
) {
  const accounting = contextBudget(inputBudget);
  const items = uniqueEvidence(candidates);
  const initial = chatModelContext(system, { ...data, evidence: items }, inputBudget);
  const message = initial.messages[0]!;
  const payload = JSON.parse(message.role === 'user' ? message.text : '{}') as RoutingContext &
    Record<string, unknown>;
  // Freeze the history decision while trying candidates; all candidates share one budget.
  const make = (selected: readonly Evidence[]): ContextSnapshot => ({
    system,
    tools: [],
    messages: [
      {
        role: 'user',
        text: JSON.stringify({
          ...payload,
          evidence: selected,
          evidenceStatus: selected.length ? 'found' : 'evidence_budget_exceeded',
        }),
      },
    ],
  });
  const selection = selectCompleteItems(
    items,
    (selected) => accounting.cost(make(selected)) <= accounting.inputLimit,
    referenceId,
    3,
  );
  const context = make(selection.selected);
  const report = chatModelContext(
    system,
    {
      ...payload,
      evidence: selection.selected,
      evidenceStatus: selection.selected.length ? 'found' : 'evidence_budget_exceeded',
    },
    inputBudget,
  ).budget!;
  return {
    evidence: selection.selected,
    context: {
      ...context,
      budget: {
        ...report,
        estimatedBeforeTrimming:
          initial.budget!.estimatedBeforeTrimming ?? initial.budget!.estimatedInput,
        estimatedBeforeEvidenceSelection: initial.budget!.estimatedInput,
        removed: initial.budget!.removed,
        evidenceSelection: [
          {
            callId: 'follow_up',
            selected: selection.selected.map(referenceId),
            skipped: selection.skipped,
          },
        ],
      },
    },
  };
}

/** Drop optional old history before rejecting an oversized required input. */
export function chatModelContext(
  system: string,
  data: RoutingContext & Record<string, unknown>,
  inputBudget: BudgetInput,
): ContextSnapshot {
  const accounting = contextBudget(inputBudget);
  const removed: string[] = [];
  const payload: RoutingContext & Record<string, unknown> = { ...data, history: [...data.history] };
  const snapshot = (): ContextSnapshot => ({
    system,
    messages: [{ role: 'user', text: JSON.stringify(payload) }],
    tools: [],
  });
  const before = accounting.cost(snapshot());
  while (payload.history.length && accounting.cost(snapshot()) > accounting.inputLimit) {
    removed.push(`history:${removed.length}`);
    payload.history.shift();
    payload.historyTruncated = true;
  }
  const result = snapshot();
  const budget = accounting.report(result, before, removed);
  // The chat payload is one user message, but diagnostics attribute its data by source.
  return {
    ...result,
    budget: {
      ...budget,
      components: {
        ...budget.components,
        currentInput: accounting.estimate({ text: payload.text, query: payload.query }),
        history: accounting.estimate(payload.history),
        facts: accounting.estimate({
          current: payload.current,
          pending: payload.pending,
          topics: payload.topics,
          topicsTruncated: payload.topicsTruncated,
        }),
        evidence: accounting.estimate(payload.evidence ?? []),
      },
    },
  };
}

/** Keep recent context within a small budget; never read the full conversation. */
export function buildRoutingContext(
  snapshot: LearningSnapshot | null,
  topicName: string | null,
  turn: ChatTurnContext | undefined,
  inputBudget: BudgetInput,
): RoutingContext {
  const accounting = contextBudget(inputBudget);
  const previous = turn?.previousAction;
  const pending =
    previous?.action === 'clarify' && previous.sessionId === (snapshot?.session.id ?? null)
      ? {
          action: previous.pendingAction ?? null,
          reason: previous.clarificationReason ?? 'intent_unclear',
          topic: previous.topic,
          availableMinutes: previous.defaultMinutes ? null : previous.availableMinutes,
          goal: previous.goal,
        }
      : null;
  const step = snapshot?.currentStep;
  const preview = Array.from(step?.content ?? '')
    .slice(0, 400)
    .join('');
  const context: RoutingContext = {
    current: snapshot
      ? {
          topic: topicName,
          status: snapshot.session.status,
          step: step
            ? {
                kind: step.kind,
                status: step.status,
                content: preview,
                contentTruncated: preview !== step.content,
              }
            : null,
        }
      : null,
    pending,
    history: [],
    historyTruncated: false,
  };
  const messages = turn?.page.messages.slice(-6) ?? [];
  // A foreign session is a boundary: even unlinked messages before it are stale.
  let boundary = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const foreign = turn?.page.links.some(
      (link) => link.messageId === messages[index]!.id && link.sessionId !== snapshot?.session.id,
    );
    if (foreign) {
      boundary = index;
    }
  }
  const historyBudget = Math.max(0, Math.min(3000, Math.floor(accounting.inputLimit / 3)));
  for (const message of messages.slice(boundary + 1).reverse()) {
    const item = { role: message.role, text: message.content };
    if (accounting.estimate([...context.history, item]) > historyBudget) {
      context.historyTruncated = true;
      break;
    }
    context.history.unshift(item);
  }
  context.historyTruncated ||= boundary >= 0 || turn?.page.nextBeforeSequence != null;
  return context;
}

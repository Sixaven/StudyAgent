import { modelPreview, debugBudget, evidenceMetadata } from './model-preview.js';
import type {
  ExecutionObserver,
  ObservationScope,
  ExecutionObservation,
} from '../../agent/observability/contracts.js';
import type { DebugTraceStore } from '../../application/debug/ports/trace-store.js';
import type {
  DebugEventRecord,
  DebugModelCallRead,
} from '../../application/debug/contracts/trace.js';
export function createEventProjection(
  store: DebugTraceStore,
  instance: string,
  model: string | null,
  maxPreviewBytes: number,
): ExecutionObserver {
  return (scope: ObservationScope, record: ExecutionObservation) => {
    if (record.kind === 'execution_started') {
      store.begin(scope);
      return;
    }
    const snapshot = store.read(scope);
    let stage: DebugEventRecord['stage'] = 'learning';
    let round: number | null = null;
    let callId: string | null = null;
    let elapsedMs: number | null = null;
    let tool: DebugEventRecord['tool'] = null;
    let runtimeTaskId: string | null = null;
    let kind: DebugEventRecord['kind'];
    let summary: string;
    if (record.kind === 'model_input') {
      const call = snapshot.calls.find((c) => c.call.callId === record.callId);
      if (call) {
        store.call(scope, {
          ...call,
          preview: modelPreview(record.source, record.input, record.submitted, maxPreviewBytes),
        });
      }
      return;
    }
    if (record.kind === 'model_started') {
      stage = record.stage;
      round = record.round;
      callId = record.callId;
      kind = 'model_started';
      summary = '模型调用开始';
      const call: DebugModelCallRead = {
        chatId: scope.chatId,
        taskId: scope.taskId,
        serverInstanceId: instance,
        checkedAt: record.occurredAt,
        call: {
          callId,
          stage: record.stage,
          round,
          model,
          startedAt: record.occurredAt,
          finishedAt: null,
          status: 'running',
        },
        elapsedMs: null,
        rejectionSource: null,
        stateVersion: record.context?.facts?.stateVersion ?? null,
        evidence: evidenceMetadata(record.context?.fragments),
        budget: record.context?.budget ? debugBudget(record.context.budget) : null,
        usage: null,
        preview: null,
      };
      store.call(scope, call);
    } else if (record.kind === 'model_finished' || record.kind === 'model_diagnostic') {
      const call = snapshot.calls.find((c) => c.call.callId === record.callId);
      if (!call) {
        return;
      }
      stage = call.call.stage;
      round = call.call.round;
      callId = record.callId;
      if (record.kind === 'model_diagnostic') {
        const diagnostic = record.diagnostic;
        store.call(scope, {
          ...call,
          budget: debugBudget(diagnostic.budget),
          usage: diagnostic.outcome === 'usage' ? (diagnostic.usage ?? null) : call.usage,
          rejectionSource: diagnostic.rejectionSource ?? call.rejectionSource,
        });
        store.append(scope, {
          taskId: scope.taskId,
          runtimeTaskId: null,
          stage,
          kind: 'context_checked',
          round,
          callId,
          summary: diagnostic.outcome,
          elapsedMs: null,
          tool: null,
          occurredAt: new Date().toISOString(),
        });
        return;
      }
      kind = 'model_finished';
      summary = record.status;
      elapsedMs = record.elapsedMs;
      store.call(scope, {
        ...call,
        call: { ...call.call, status: record.status, finishedAt: record.occurredAt },
        elapsedMs,
        rejectionSource: record.rejectionSource,
      });
    } else if (record.kind === 'agent') {
      const event = record.event;
      runtimeTaskId = event.taskId;
      if (event.type === 'tool_started') {
        kind = 'tool_started';
        round = event.round;
        callId = event.callId;
        summary = event.toolName;
        tool = {
          name: event.toolName,
          inputSummary: '',
          validation: 'not_checked',
          resultStatus: 'running',
          outputSummary: null,
          evidence: [],
          truncated: false,
        };
      } else if (event.type === 'tool_finished') {
        const o = event.observation;
        kind = 'tool_finished';
        round = o.round;
        callId = o.callId;
        summary = o.toolName;
        elapsedMs = o.elapsedMs;
        let validation: NonNullable<DebugEventRecord['tool']>['validation'] = 'not_checked';
        if (o.validation === 'passed') {
          validation = 'valid';
        } else if (o.validation === 'rejected') {
          validation = 'invalid';
        }
        let resultStatus: NonNullable<DebugEventRecord['tool']>['resultStatus'] = 'failed';
        if (o.result.status === 'success') {
          resultStatus = 'succeeded';
        } else if (
          o.result.status === 'unavailable' &&
          ['Call cancelled', 'Call cancelled before execution'].includes(o.result.reason)
        ) {
          resultStatus = 'cancelled';
        }
        tool = {
          name: o.toolName,
          inputSummary: o.inputSummary.slice(0, 2048),
          validation,
          resultStatus,
          outputSummary: o.outputSummary.slice(0, 2048),
          evidence: evidenceMetadata(o.result),
          truncated: o.inputSummary.length > 2048 || o.outputSummary.length > 2048,
        };
      } else if (event.type === 'context_built' || event.type === 'context_overflow') {
        kind = 'context_checked';
        round = event.round;
        summary = event.type;
      } else {
        return;
      }
    } else {
      kind = record.kind;
      summary = record.summary;
      stage = kind === 'route_resolved' ? 'route' : 'settlement';
    }
    store.append(scope, {
      taskId: scope.taskId,
      runtimeTaskId,
      stage,
      kind,
      round,
      callId,
      summary,
      elapsedMs,
      tool,
      occurredAt: new Date().toISOString(),
    });
  };
}

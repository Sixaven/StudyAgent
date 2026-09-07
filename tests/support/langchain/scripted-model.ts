import { BaseChatModel, type BindToolsInput } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';

type ScriptStep = AIMessage | ((signal?: AbortSignal) => Promise<AIMessage>);

// 真正继承框架模型基类，让 createAgent 执行循环；只有远程推理被固定脚本替代。
export class ScriptedChatModel extends BaseChatModel {
  readonly inputs: BaseMessage[][] = [];
  readonly boundTools: BindToolsInput[][] = [];
  attempts = 0;

  constructor(private readonly steps: readonly ScriptStep[]) {
    super({ maxRetries: 0, cache: false });
  }

  _llmType(): string {
    return 'studyagent-offline-script';
  }

  bindTools(tools: BindToolsInput[]) {
    this.boundTools.push(tools);
    return this;
  }

  async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
  ): Promise<ChatResult> {
    this.inputs.push(messages);
    const step = this.steps[this.inputs.length - 1];
    const message = await this.caller.callWithOptions(
      options.signal ? { signal: options.signal } : {},
      async () => {
        this.attempts += 1;
        options.signal?.throwIfAborted();
        if (!step) {
          throw new Error('离线模型脚本已用完');
        }
        if (typeof step === 'function') {
          return step(options.signal);
        }
        return step;
      },
    );
    return { generations: [{ message, text: message.text }] };
  }
}

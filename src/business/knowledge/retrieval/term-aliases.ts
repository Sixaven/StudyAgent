export const aliasVersion = 'terms-v1';
export const termAliases: Readonly<Record<string, readonly string[]>> = {
  模型上下文协议: ['mcp', 'model context protocol'],
  检索增强生成: ['rag', 'retrieval augmented generation'],
  工具调用: ['tool calling', 'function calling'],
  智能体: ['agent'],
  上下文: ['context'],
  推理: ['inference'],
  人工智能编程: ['ai coding'],
};

export function queryTerms(query: string, extra: readonly string[]): string[] {
  const text = query.toLowerCase();
  const aliases = Object.entries(termAliases)
    .filter(([key]) => text.includes(key))
    .flatMap(([, values]) => [...values]);
  const tokens = text.match(/[\p{L}\p{N}_]+/gu) ?? [];

  return [...new Set([...aliases, ...extra.map((s) => s.trim().toLowerCase()), ...tokens])]
    .filter((s) => s && s.length <= 64)
    .slice(0, 10);
}

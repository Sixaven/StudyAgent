import { tool } from 'langchain';
import type { ToolDescription } from '../../contracts.js';

// Schema 提供给模型；实际调用在 wrapToolCall 中交给已有 registry 校验和执行。
export function frameworkTools(descriptions: readonly ToolDescription[]) {
  return descriptions.map((description) =>
    tool(
      () => {
        throw new Error('Controlled tool bridge required');
      },
      {
        name: description.name,
        description: description.description,
        schema: description.parameters as Record<string, unknown>,
      },
    ),
  );
}

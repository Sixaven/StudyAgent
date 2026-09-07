import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { compareChat } from '../../support/langchain/comparison.js';

const { values } = parseArgs({ options: { real: { type: 'boolean', default: false } } });
console.log(
  values.real
    ? '真实模型对照：两套临时 SQLite；自由文本和教学质量需要人工评估。'
    : '离线脚本对照：框架与 SQLite/HTTP 实际执行，回答和评价为预设。',
);
const manual = await compareChat('manual', values.real);
const langchain = await compareChat('langchain', values.real);
console.log(JSON.stringify({ manual, langchain }, null, 2));
if (!values.real) {
  assert.deepEqual(langchain.facts, manual.facts);
  assert.deepEqual(langchain.runs, manual.runs);
  console.log(
    'PASS: business facts, API states and tool order match; temporary databases removed.',
  );
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTokenCounter } from '../../../src/infrastructure/models/tokenizer/counter.js';

test('missing, corrupted and mismatched resources fail explicitly', async () => {
  assert.throws(() => createTokenCounter('missing-tokenizer-dir', 'deepseek-v4-flash'));
  assert.throws(() => createTokenCounter('assets/tokenizers/deepseek', 'unrelated-model'), /model/);
  const directory = mkdtempSync(join(tmpdir(), 'study-tokenizer-'));
  try {
    cpSync('assets/tokenizers/deepseek', directory, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
    manifest.files['tokenizer.json'] = '0'.repeat(64);
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
    assert.throws(() => createTokenCounter(directory, 'deepseek-v4-flash'), /hash/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

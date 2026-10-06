import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODELS, PROFILE, RESOURCE_REVISION, TEMPLATE_REVISION } from './profile.js';

export function loadTokenizerResources(directory: string, model: string) {
  if (!MODELS.includes(model)) {
    throw new Error('Unsupported tokenizer model: ' + model);
  }
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  if (
    manifest.profile !== PROFILE ||
    manifest.revision !== RESOURCE_REVISION ||
    manifest.templateRevision !== TEMPLATE_REVISION
  ) {
    throw new Error('Tokenizer resource profile/revision mismatch');
  }
  function read(name: string): object {
    const bytes = readFileSync(join(directory, name));
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (manifest.files?.[name] !== hash) {
      throw new Error('Tokenizer resource hash mismatch: ' + name);
    }
    return JSON.parse(bytes.toString('utf8'));
  }
  return { tokenizer: read('tokenizer.json'), config: read('tokenizer_config.json') };
}

import {
  mkdirSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  readFileSync,
  unlinkSync,
  lstatSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { BusinessError, utcTimestamp } from '../../business/shared/contracts.js';
import type { RawArchive, ArchivedResponse } from '../../business/ingestion/ports/raw-archive.js';

export class LocalArchive implements RawArchive {
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
    mkdirSync(this.root, {
      recursive: true,
    });
  }

  put(input: ArchivedResponse): string {
    if (
      !(input.bytes instanceof Uint8Array) ||
      !input.metadata.sourceId?.trim() ||
      !input.metadata.contentType?.trim()
    ) {
      throw new BusinessError('invalid_input', 'Invalid raw response');
    }

    utcTimestamp(input.metadata.fetchedAt);

    const data = JSON.stringify({
      metadata: input.metadata,
      base64: Buffer.from(input.bytes).toString('base64'),
    });
    const id = createHash('sha256').update(data).digest('hex');
    const target = join(this.root, `${id}.json`);

    if (this.get(id)) {
      return id;
    }

    const temporary = join(this.root, `${id}.${randomUUID()}.tmp`);
    let descriptor: number | undefined;

    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, data);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, target);

      return id;
    } catch {
      throw new BusinessError('unavailable', 'Raw archive write failed');
    } finally {
      if (descriptor !== undefined) {
        closeSync(descriptor);
      }

      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new BusinessError('unavailable', 'Archive temporary cleanup failed');
        }
      }
    }
  }

  get(id: string): ArchivedResponse | null {
    if (!/^[a-f0-9]{64}$/.test(id)) {
      throw new BusinessError('invalid_input', 'Invalid archive ID');
    }

    try {
      const target = join(this.root, `${id}.json`);

      if (!lstatSync(target).isFile()) {
        throw new Error('Not a regular archive file');
      }

      const data = readFileSync(target, 'utf8');

      if (createHash('sha256').update(data).digest('hex') !== id) {
        throw new Error('Corrupt archive');
      }

      const parsed = JSON.parse(data) as {
        metadata: ArchivedResponse['metadata'];
        base64: string;
      };

      return {
        metadata: parsed.metadata,
        bytes: Buffer.from(parsed.base64, 'base64'),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }

      throw new BusinessError('unavailable', 'Raw archive read failed');
    }
  }
}

import type { KnowledgeChunk, SourceDocument } from '../domain/models.js';
import { BusinessError } from '../../shared/contracts.js';
import { hashContent } from './normalization.js';

interface Block {
  start: number;
  end: number;
  path: string[];
  protected: boolean;
}

/** All offsets are Unicode code points. Preserve fenced/indented code and complete lists. */
export function chunkDocument(document: SourceDocument, target = 2000): KnowledgeChunk[] {
  if (!Number.isSafeInteger(target) || target < 1) {
    throw new BusinessError('invalid_input', 'Invalid chunk target');
  }

  const points = Array.from(document.body);
  const lines = document.body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const blocks: Block[] = [];
  let offset = 0;
  let path: string[] = [];
  let active: Block | undefined;
  let fence: string | undefined;
  const flush = () => {
    if (active) {
      blocks.push(active);
    }

    active = undefined;
  };

  for (const line of lines) {
    const start = offset;

    offset += Array.from(line).length;

    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);

    if (fence) {
      active!.end = offset;

      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) {
        fence = undefined;
        flush();
      }

      continue;
    }

    if (marker) {
      flush();
      fence = marker[1]!;
      active = {
        start,
        end: offset,
        path: [...path],
        protected: true,
      };
      continue;
    }

    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);

    if (heading) {
      flush();
      path = [...path.slice(0, heading[1]!.length - 1), heading[2]!];
      blocks.push({
        start,
        end: offset,
        path: [...path],
        protected: true,
      });
      continue;
    }

    if (!line.trim()) {
      if (active?.protected) {
        active.end = offset;
      } else {
        flush();
      }

      continue;
    }

    const list = /^\s*(?:[-+*]|\d+[.)])\s+/.test(line);
    const indented = /^(?: {4}|\t)/.test(line);

    if (active?.protected && !list && !indented) {
      flush();
    }

    if (list && active && !active.protected) {
      flush();
    }

    active ??= {
      start,
      end: offset,
      path: [...path],
      protected: list || indented,
    };
    active.end = offset;
  }
  flush();

  const pieces: Block[] = [];

  for (const b of blocks) {
    if (b.protected || b.end - b.start <= target) {
      pieces.push(b);
      continue;
    }

    const text = points.slice(b.start, b.end).join('');
    let cursor = b.start;

    // Split only after sentence punctuation; every character remains represented.
    for (const sentence of text.match(/[^.!?。！？]*[.!?。！？]+\s*|[^.!?。！？]+$/gu) ?? [text]) {
      const end = cursor + Array.from(sentence).length;

      pieces.push({
        ...b,
        start: cursor,
        end,
      });
      cursor = end;
    }

    if (cursor < b.end) {
      pieces.push({
        ...b,
        start: cursor,
        end: b.end,
      });
    }
  }

  const groups: Block[] = [];

  for (const b of pieces) {
    const last = groups.at(-1);

    if (
      last &&
      JSON.stringify(last.path) === JSON.stringify(b.path) &&
      b.end - last.start <= target
    ) {
      last.end = b.end;
    } else {
      groups.push({
        ...b,
      });
    }
  }

  return groups
    .filter((b) => points.slice(b.start, b.end).join('').trim())
    .map((b, sequence) => ({
      id: `chunk_${hashContent(`${document.id}:${sequence}:${b.start}:${b.end}`)}`,
      documentVersionId: document.id,
      sequence,
      text: points.slice(b.start, b.end).join(''),
      location: {
        sectionPath: b.path,
        start: b.start,
        end: b.end,
      },
    }));
}

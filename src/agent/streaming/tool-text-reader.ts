export interface ToolTextSnapshot {
  readonly text: string;
  readonly targetComplete: boolean;
  readonly complete: boolean;
  readonly invalid: boolean;
  readonly failureReason?: 'invalid_generation' | 'preview_unavailable';
}

type ObjectFrame = {
  kind: 'object';
  state: 'first_key' | 'key' | 'colon' | 'value' | 'after_value';
  key: string | null;
  root: boolean;
};
type ArrayFrame = { kind: 'array'; state: 'first_value' | 'value' | 'after_value' };
type Frame = ObjectFrame | ArrayFrame;
type NumberState =
  | 'minus'
  | 'zero'
  | 'integer'
  | 'fraction_start'
  | 'fraction'
  | 'exponent_start'
  | 'exponent_sign'
  | 'exponent';
type Token =
  | {
      kind: 'string';
      role: 'key' | 'value';
      target: boolean;
      key: string;
      escaped: boolean;
      unicode: string | null;
    }
  | { kind: 'number'; state: NumberState }
  | { kind: 'literal'; expected: string; position: number };

const defaultLimit = 128 * 1024;

function whitespace(character: string): boolean {
  return character === ' ' || character === '\t' || character === '\n' || character === '\r';
}

function digit(character: string): boolean {
  return character >= '0' && character <= '9';
}

function highSurrogate(character: string): boolean {
  const code = character.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

function lowSurrogate(character: string): boolean {
  const code = character.charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Count split surrogate pairs as their eventual UTF-8 character, not two replacements. */
export function utf8FragmentSize(fragment: string, precedingHigh: boolean): number {
  const paired = precedingHigh && fragment.length > 0 && lowSurrogate(fragment[0]!);
  return Buffer.byteLength(fragment, 'utf8') - (paired ? 2 : 0);
}

/** The state machine consumes each code unit once; it never reparses accumulated JSON. */
export function createToolTextReader(
  field: 'content' | 'feedback',
  options: { maxParameterBytes?: number; maxTextBytes?: number } = {},
) {
  const parameterLimit = options.maxParameterBytes ?? defaultLimit;
  const textLimit = options.maxTextBytes ?? defaultLimit;
  const frames: Frame[] = [];
  let token: Token | null = null;
  let started = false;
  let complete = false;
  let invalid = false;
  let unavailable = false;
  let ended = false;
  let targetSeen = false;
  let targetComplete = false;
  let text = '';
  let textBytes = 0;
  let parameterBytes = 0;
  let precedingHigh = false;
  let pendingHigh = '';

  function snapshot(): ToolTextSnapshot {
    const current = { text, targetComplete, complete, invalid };
    if (!invalid) {
      return current;
    }
    let failureReason: ToolTextSnapshot['failureReason'] = 'invalid_generation';
    if (unavailable) {
      failureReason = 'preview_unavailable';
    }
    return { ...current, failureReason };
  }

  function appendText(character: string): void {
    let decoded = character;
    if (pendingHigh) {
      if (!lowSurrogate(character)) {
        invalid = true;
        return;
      }
      decoded = pendingHigh + character;
      pendingHigh = '';
    } else if (highSurrogate(character)) {
      pendingHigh = character;
      return;
    } else if (lowSurrogate(character)) {
      invalid = true;
      return;
    }

    textBytes += Buffer.byteLength(decoded, 'utf8');
    if (textBytes > textLimit) {
      invalid = true;
      unavailable = true;
      return;
    }
    text += decoded;
  }

  function decodedString(character: string): void {
    if (token?.kind !== 'string') {
      invalid = true;
      return;
    }
    if (token.role === 'key') {
      token.key += character;
    } else if (token.target) {
      appendText(character);
    }
  }

  function valueEnded(): void {
    const parent = frames.at(-1);
    if (!parent) {
      complete = true;
      return;
    }
    if (parent.kind === 'object' && parent.state === 'value') {
      parent.state = 'after_value';
    } else if (
      parent.kind === 'array' &&
      (parent.state === 'value' || parent.state === 'first_value')
    ) {
      parent.state = 'after_value';
    } else {
      invalid = true;
    }
  }

  function endString(): void {
    if (token?.kind !== 'string') {
      invalid = true;
      return;
    }
    const string = token;
    token = null;
    if (string.role === 'key') {
      const frame = frames.at(-1);
      if (frame?.kind !== 'object') {
        invalid = true;
        return;
      }
      frame.key = string.key;
      frame.state = 'colon';
      if (frame.root && string.key === field) {
        if (targetSeen) {
          invalid = true;
          return;
        }
        targetSeen = true;
      }
      return;
    }
    if (string.target) {
      if (pendingHigh) {
        invalid = true;
        return;
      }
      targetComplete = true;
    }
    valueEnded();
  }

  function consumeString(character: string): void {
    if (token?.kind !== 'string') {
      return;
    }
    if (token.unicode !== null) {
      if (!/^[0-9a-fA-F]$/.test(character)) {
        invalid = true;
        return;
      }
      token.unicode += character;
      if (token.unicode.length === 4) {
        const decoded = String.fromCharCode(Number.parseInt(token.unicode, 16));
        token.unicode = null;
        decodedString(decoded);
      }
      return;
    }
    if (token.escaped) {
      token.escaped = false;
      if (character === 'u') {
        token.unicode = '';
        return;
      }
      const escapes: Record<string, string> = {
        '"': '"',
        '\\': '\\',
        '/': '/',
        b: '\b',
        f: '\f',
        n: '\n',
        r: '\r',
        t: '\t',
      };
      const decoded = escapes[character];
      if (decoded === undefined) {
        invalid = true;
        return;
      }
      decodedString(decoded);
      return;
    }
    if (character === '"') {
      endString();
    } else if (character === '\\') {
      token.escaped = true;
    } else if (character.charCodeAt(0) < 0x20) {
      invalid = true;
    } else {
      decodedString(character);
    }
  }

  function numberEnded(): boolean {
    return (
      token?.kind === 'number' && ['zero', 'integer', 'fraction', 'exponent'].includes(token.state)
    );
  }

  /** Return false when the same delimiter must be consumed by the container. */
  function consumeNumber(character: string): boolean {
    if (token?.kind !== 'number') {
      return true;
    }
    const state = token.state;
    if (state === 'minus') {
      if (character === '0') {
        token.state = 'zero';
      } else if (character >= '1' && character <= '9') {
        token.state = 'integer';
      } else {
        invalid = true;
      }
      return true;
    }
    if ((state === 'integer' || state === 'fraction' || state === 'exponent') && digit(character)) {
      return true;
    }
    if ((state === 'zero' || state === 'integer') && character === '.') {
      token.state = 'fraction_start';
      return true;
    }
    if (
      (state === 'zero' || state === 'integer' || state === 'fraction') &&
      (character === 'e' || character === 'E')
    ) {
      token.state = 'exponent_start';
      return true;
    }
    if (state === 'exponent_start' && (character === '+' || character === '-')) {
      token.state = 'exponent_sign';
      return true;
    }
    if (
      (state === 'fraction_start' || state === 'exponent_start' || state === 'exponent_sign') &&
      digit(character)
    ) {
      token.state = state === 'fraction_start' ? 'fraction' : 'exponent';
      return true;
    }
    if (!numberEnded()) {
      invalid = true;
      return true;
    }
    token = null;
    valueEnded();
    return false;
  }

  function beginValue(character: string, frame: Frame): void {
    const target = frame.kind === 'object' && frame.root && frame.key === field;
    if (target && character !== '"') {
      invalid = true;
      return;
    }
    if (character === '"') {
      token = { kind: 'string', role: 'value', target, key: '', escaped: false, unicode: null };
    } else if (character === '{') {
      frames.push({ kind: 'object', state: 'first_key', key: null, root: false });
    } else if (character === '[') {
      frames.push({ kind: 'array', state: 'first_value' });
    } else if (character === '-' || digit(character)) {
      let state: NumberState = 'integer';
      if (character === '-') {
        state = 'minus';
      } else if (character === '0') {
        state = 'zero';
      }
      token = { kind: 'number', state };
    } else if (character === 't' || character === 'f' || character === 'n') {
      let expected = 'null';
      if (character === 't') {
        expected = 'true';
      } else if (character === 'f') {
        expected = 'false';
      }
      token = { kind: 'literal', expected, position: 1 };
    } else {
      invalid = true;
    }
  }

  function consume(character: string): void {
    if (token?.kind === 'string') {
      consumeString(character);
      return;
    }
    if (token?.kind === 'literal') {
      if (character !== token.expected[token.position]) {
        invalid = true;
        return;
      }
      token.position += 1;
      if (token.position === token.expected.length) {
        token = null;
        valueEnded();
      }
      return;
    }
    if (token?.kind === 'number' && consumeNumber(character)) {
      return;
    }
    if (invalid || whitespace(character)) {
      return;
    }
    if (complete) {
      invalid = true;
      return;
    }
    if (!started) {
      if (character !== '{') {
        invalid = true;
        return;
      }
      started = true;
      frames.push({ kind: 'object', state: 'first_key', key: null, root: true });
      return;
    }
    const frame = frames.at(-1);
    if (!frame) {
      invalid = true;
      return;
    }
    if (frame.kind === 'object') {
      if (frame.state === 'first_key' || frame.state === 'key') {
        if (character === '}' && frame.state === 'first_key') {
          frames.pop();
          valueEnded();
        } else if (character === '"') {
          token = {
            kind: 'string',
            role: 'key',
            target: false,
            key: '',
            escaped: false,
            unicode: null,
          };
        } else {
          invalid = true;
        }
      } else if (frame.state === 'colon') {
        if (character === ':') {
          frame.state = 'value';
        } else {
          invalid = true;
        }
      } else if (frame.state === 'value') {
        beginValue(character, frame);
      } else if (character === ',') {
        frame.state = 'key';
        frame.key = null;
      } else if (character === '}') {
        frames.pop();
        valueEnded();
      } else {
        invalid = true;
      }
    } else if (frame.state === 'first_value' || frame.state === 'value') {
      if (character === ']' && frame.state === 'first_value') {
        frames.pop();
        valueEnded();
      } else {
        beginValue(character, frame);
      }
    } else if (character === ',') {
      frame.state = 'value';
    } else if (character === ']') {
      frames.pop();
      valueEnded();
    } else {
      invalid = true;
    }
  }

  return {
    append(fragment: string): ToolTextSnapshot {
      if (ended || invalid) {
        return snapshot();
      }
      parameterBytes += utf8FragmentSize(fragment, precedingHigh);
      if (fragment.length) {
        precedingHigh = highSurrogate(fragment.at(-1)!);
      }
      if (parameterBytes > parameterLimit) {
        invalid = true;
        unavailable = true;
        return snapshot();
      }
      for (let index = 0; index < fragment.length && !invalid; index += 1) {
        consume(fragment[index]!);
      }
      return snapshot();
    },
    finish(): ToolTextSnapshot {
      ended = true;
      if (!complete || !targetComplete || token !== null || pendingHigh) {
        invalid = true;
      }
      return snapshot();
    },
    snapshot,
  };
}

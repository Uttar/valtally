import { HelperError, MAX_OUTPUT_BYTES, SOCKET_TIMEOUT_MS } from './protocol.ts';

export function oneJson(value: unknown, maximum = MAX_OUTPUT_BYTES): string {
  let output: string;
  try {
    output = `${JSON.stringify(value)}\n`;
  } catch {
    throw new HelperError('invalid_output');
  }
  if (Buffer.byteLength(output) > maximum) throw new HelperError('output_too_large');
  return output;
}

export function boundedError(code: string): {
  readonly ok: false;
  readonly error: { readonly code: string };
} {
  const safeCode = /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'internal_error';
  return { ok: false, error: { code: safeCode } };
}

export function writeResult(value: unknown, maximum = MAX_OUTPUT_BYTES): void {
  process.stdout.write(oneJson(value, maximum));
}

type InputChunk = Uint8Array | string;

export interface EventInput {
  on(event: 'data', listener: (chunk: InputChunk) => void): EventInput;
  on(event: 'end', listener: () => void): EventInput;
  on(event: 'error', listener: () => void): EventInput;
  off(event: 'data', listener: (chunk: InputChunk) => void): EventInput;
  off(event: 'end', listener: () => void): EventInput;
  off(event: 'error', listener: () => void): EventInput;
  destroy(): void;
}

export function readBoundedStream(
  stream: EventInput,
  maximum: number,
  tooLargeCode: string,
  timeoutCode: string,
  timeoutMs = SOCKET_TIMEOUT_MS,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    const signal = AbortSignal.timeout(timeoutMs);
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const wipeChunks = () => {
      for (const chunk of chunks) chunk.fill(0);
    };
    const fail = (error: HelperError) => {
      cleanup();
      wipeChunks();
      stream.destroy();
      reject(error);
    };
    const onData = (chunk: InputChunk) => {
      const value = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      length += value.length;
      if (length > maximum) {
        value.fill(0);
        fail(new HelperError(tooLargeCode));
        return;
      }
      chunks.push(value);
    };
    const onEnd = () => {
      cleanup();
      const result = Buffer.concat(chunks, length);
      wipeChunks();
      resolve(result);
    };
    const onError = () => fail(new HelperError('input_read_failed'));
    const onAbort = () => fail(new HelperError(timeoutCode));
    stream.on('data', onData).on('end', onEnd).on('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

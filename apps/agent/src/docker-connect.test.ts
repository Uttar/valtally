import { Buffer } from 'node:buffer';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const modulePath = fileURLToPath(new URL('../../../docker/agent/connect.js', import.meta.url));
const { readToken, connectionArguments } = (await import(modulePath)) as {
  readToken: (input: PassThrough, output: PassThrough) => Promise<Buffer>;
  connectionArguments: (args: string[]) => string[];
};
const spaceId = '11111111-1111-4111-8111-111111111111';

function terminal() {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(value: boolean) {
      this.isRaw = value;
    },
  });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  let text = '';
  output.on('data', (chunk: Buffer) => {
    text += chunk.toString();
  });
  return { input, output, text: () => text };
}

describe('Docker owner token connection', () => {
  it('reads exact hidden bytes, supports backspace and restores terminal state', async () => {
    const tty = terminal();
    const token = readToken(tty.input, tty.output);
    expect(tty.input.isRaw).toBe(true);
    tty.input.write(Buffer.from('synthetic-x\u007fpat\r'));
    const bytes = await token;
    expect(bytes.toString()).toBe('synthetic-pat');
    expect(tty.text()).not.toContain('synthetic');
    expect(tty.input.isRaw).toBe(false);
    expect(tty.input.listenerCount('data')).toBe(0);
    bytes.fill(0);
  });

  it.each(['\u0003', '\u0004', '\u001b', '\r', 'x'.repeat(513)])(
    'cancels empty, interrupted or oversized input without disclosure (%#)',
    async (input) => {
      const tty = terminal();
      const token = readToken(tty.input, tty.output);
      tty.input.write(Buffer.from(input));
      await expect(token).rejects.toThrow('token_input_cancelled');
      expect(tty.input.isRaw).toBe(false);
      expect(tty.text()).not.toContain('xxx');
    },
  );

  it('refuses piped input/output instead of collecting a token through logs', async () => {
    const tty = terminal();
    tty.output.isTTY = false;
    await expect(readToken(tty.input, tty.output)).rejects.toThrow('terminal_required');
    expect(tty.text()).toBe('');
    expect(tty.input.isRaw).toBe(false);
  });

  it('fixes the API destination/socket/descriptor while preserving exact selected files', () => {
    const sources = '["/sources/selected history.csv"]';
    const args = connectionArguments(['--space-id', spaceId, '--sources', sources]);
    expect(args).toEqual([
      'serve',
      '--base-url',
      'http://app:8080',
      '--socket',
      '/run/valtally-agent/helper.sock',
      '--token-fd',
      '3',
      '--space-id',
      spaceId,
      '--sources',
      sources,
    ]);
  });

  it.each([
    ['--token', 'synthetic'],
    ['--token-fd', '0'],
    ['--base-url', 'https://example.invalid'],
    ['--socket', '/tmp/other'],
    ['--sources', '["/sources/../private"]'],
    ['--source-profile', '/outside/profile.json'],
    ['--sources', '{}'],
    ['--space-id', spaceId],
    ['--sources'],
  ])('rejects credential/destination overrides and unselected paths (%#)', (...args: string[]) => {
    expect(() => connectionArguments(['--space-id', spaceId, ...args])).toThrow();
  });
});

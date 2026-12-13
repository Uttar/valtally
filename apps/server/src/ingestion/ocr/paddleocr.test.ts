import { describe, expect, it, vi } from 'vitest';
import { createPaddleOcrProvider, decodePaddleOcr } from './paddleocr.js';
const response = (texts: unknown = ['Synthetic item', '12.34'], scores: unknown = [0.9, 0.8]) => ({
  errorCode: 0,
  result: { ocrResults: [{ prunedResult: { rec_texts: texts, rec_scores: scores } }] },
});
describe('PaddleOCR preparation', () => {
  it('preserves text as untrusted draft without guessing financial fields', () => {
    const result = decodePaddleOcr(response());
    expect(result.fields).toEqual({});
    expect(result.items).toEqual([]);
    expect(result.blocks[1]?.text).toBe('12.34');
    expect(result.warnings).toContain('receipt_structure_unresolved');
  });
  it('rejects inconsistent, excessive and invalid confidence responses', () => {
    for (const value of [
      response(['a'], []),
      response(['a'], [NaN]),
      response(['a'], [1.1]),
      response(Array(2001).fill('a'), Array(2001).fill(1)),
      { errorCode: 1, errorMsg: 'synthetic private text' },
    ])
      expect(() => decodePaddleOcr(value)).toThrow('invalid_response');
  });
  it('only sends a bounded inline image with visualization disabled through injected transport', async () => {
    const transport = vi.fn().mockResolvedValue(response());
    const provider = createPaddleOcrProvider(transport);
    const signal = new AbortController().signal;
    await provider.recognize(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), signal);
    expect(transport).toHaveBeenCalledWith(
      { file: 'iVBORw0KGgo=', fileType: 1, visualize: false },
      signal,
    );
    await expect(provider.recognize(new Uint8Array(10), signal)).rejects.toThrow('invalid_image');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('redacts transport failures and never retries after abort', async () => {
    const transport = vi.fn().mockRejectedValue(new Error('synthetic private provider payload'));
    const provider = createPaddleOcrProvider(transport);
    const image = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await expect(provider.recognize(image, new AbortController().signal)).rejects.toThrow(
      /^provider_unavailable$/,
    );
    const controller = new AbortController();
    controller.abort();
    await expect(provider.recognize(image, controller.signal)).rejects.toThrow(
      /^provider_unavailable$/,
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

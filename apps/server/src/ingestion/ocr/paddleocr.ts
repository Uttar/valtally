import {
  ReceiptOcrFailure,
  type ReceiptOcrDraft,
  type ReceiptOcrProvider,
  type ReceiptTextBlock,
} from './provider.js';

/** Injected at deployment, never selected by an uploaded document or public request URL.
 * The future HTTP transport must bound response bytes, honor abort, refuse redirects,
 * redact bodies/errors, and use the configured /ocr endpoint. No network is wired here.
 */
export type PaddleOcrTransport = (
  body: { readonly file: string; readonly fileType: 1; readonly visualize: false },
  signal: AbortSignal,
) => Promise<unknown>;
const object = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const invalid = (): never => {
  throw new ReceiptOcrFailure('invalid_response');
};
export function decodePaddleOcr(response: unknown): ReceiptOcrDraft {
  const root = object(response);
  if (!root || root['errorCode'] !== 0) return invalid();
  const pages = object(root['result'])?.['ocrResults'];
  if (!Array.isArray(pages) || pages.length !== 1) return invalid();
  const pruned = object(object(pages[0])?.['prunedResult']);
  const texts = pruned?.['rec_texts'];
  const scores = pruned?.['rec_scores'];
  const polygons = pruned?.['rec_polys'];
  if (
    !Array.isArray(texts) ||
    texts.length > 2000 ||
    !Array.isArray(scores) ||
    scores.length !== texts.length ||
    (polygons !== undefined && (!Array.isArray(polygons) || polygons.length !== texts.length))
  )
    return invalid();
  const blocks: ReceiptTextBlock[] = [];
  let length = 0;
  for (let i = 0; i < texts.length; i++) {
    const text: unknown = texts[i];
    const confidence: unknown = scores[i];
    if (
      typeof text !== 'string' ||
      text.length > 2000 ||
      text.includes('\u0000') ||
      /[\p{Cs}]/u.test(text) ||
      typeof confidence !== 'number' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    )
      return invalid();
    length += text.length;
    if (length > 100000) return invalid();
    let polygon: [number, number][] | undefined;
    if (Array.isArray(polygons)) {
      const points: unknown = polygons[i];
      if (!Array.isArray(points) || points.length !== 4) return invalid();
      polygon = [];
      for (const point of points as unknown[]) {
        if (
          !Array.isArray(point) ||
          point.length !== 2 ||
          !point.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000)
        )
          return invalid();
        polygon.push([point[0] as number, point[1] as number]);
      }
    }
    blocks.push({ text, confidence, ...(polygon ? { polygon } : {}) });
  }
  // General OCR extracts text/layout, not receipt semantics. Never guess money or categories.
  return {
    provider: 'paddleocr',
    blocks,
    fields: {},
    items: [],
    warnings: ['receipt_structure_unresolved', ...(blocks.length ? [] : ['empty_text' as const])],
  };
}
export function createPaddleOcrProvider(transport: PaddleOcrTransport): ReceiptOcrProvider {
  return {
    id: 'paddleocr',
    async recognize(image, signal) {
      const png = [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => image[i] === n);
      const jpeg = image[0] === 255 && image[1] === 216 && image[2] === 255;
      if (image.byteLength < 8 || image.byteLength > 10 * 1024 * 1024 || (!png && !jpeg))
        throw new ReceiptOcrFailure('invalid_image');
      try {
        signal.throwIfAborted();
        const response = await transport(
          { file: Buffer.from(image).toString('base64'), fileType: 1, visualize: false },
          signal,
        );
        signal.throwIfAborted();
        return decodePaddleOcr(response);
      } catch (error) {
        if (error instanceof ReceiptOcrFailure) throw error;
        // Do not carry provider prose, image data, URL or exception cause into diagnostics.
        throw new ReceiptOcrFailure('provider_unavailable');
      }
    },
  };
}

/** Local fixed-adapter profile v1; see easyfinance-csv-v1.md for tighter local bounds. */
export const EASYFINANCE_LIMITS_V1 = {
  fileBytes: 16 * 1024 * 1024,
  sourceSetBytes: 16 * 1024 * 1024,
  files: 16,
  rows: 100_000,
  fieldBytes: 64 * 1024,
  columns: 15,
  recordBytes: 15 * (2 * 64 * 1024 + 3),
  pageRows: 200,
  outputBytes: 1024 * 1024,
  retainedBytes: 64 * 1024 * 1024,
  selectionBytes: 16_384,
  pathBytes: 4096,
  pathSegments: 64,
} as const;

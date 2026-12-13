import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = new URL('../', import.meta.url);
const unsafeCss =
  /(?:overflow-wrap|word-wrap)\s*:\s*(?:anywhere|break-word)|word-break\s*:\s*(?:break-all|break-word)/i;
const identifierRules: Record<string, readonly string[]> = {
  'styles/base.css': [':where(code)'],
  'routes/workspace.module.css': ['bdi.structureAddress'],
  'plugins/crypto/view.module.css': ['bdi.address'],
};
const unsafeInline =
  /['"`]?(?:overflowWrap|wordWrap|wordBreak)['"`]?\s*:\s*['"`](?:anywhere|break-word|break-all)['"`]/;

function unsafeRules(css: string, file: string): string[] {
  const violations: string[] = [];
  const selectors: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  for (const token of text.matchAll(/([^{}]*)([{}])/g)) {
    const selector = selectors.at(-1) ?? '';
    if (unsafeCss.test(token[1]!) && !identifierRules[file]?.includes(selector)) {
      violations.push(`${file}: ${selector}`);
    }
    if (token[2] === '{') selectors.push(token[1]!.slice(token[1]!.lastIndexOf(';') + 1).trim());
    else selectors.pop();
  }
  return violations;
}

describe('whole-word UI wrapping', () => {
  it('limits character wrapping to technical identifiers, never containers or labels', () => {
    const violations: string[] = [];
    for (const file of globSync('**/*.css', { cwd: source })) {
      violations.push(...unsafeRules(readFileSync(new URL(file, source), 'utf8'), file));
    }
    expect(
      violations,
      'Keep words whole; reserve character wrapping for identifier elements.',
    ).toEqual([]);
  });

  it('does not bypass the wrapping policy through inline styles', () => {
    const violations: string[] = [];
    for (const file of globSync('**/*.{ts,tsx}', {
      cwd: source,
      exclude: ['api/generated/**', '**/*.test.ts', '**/*.test.tsx'],
    })) {
      const text = readFileSync(new URL(file, source), 'utf8');
      if (unsafeInline.test(text)) {
        violations.push(file);
      }
    }
    expect(
      violations,
      'Use the identifier element styles instead of inline character wrapping.',
    ).toEqual([]);
  });

  it('catches nested CSS and alternative inline literal syntax in new components', () => {
    expect(
      unsafeRules('.label { overflow-wrap: anywhere; &:hover { color: red; } }', 'new.css'),
    ).toEqual(['new.css: .label']);
    expect(unsafeInline.test("{ 'overflowWrap': 'anywhere' }")).toBe(true);
    expect(unsafeInline.test('{ wordBreak: `break-all` }')).toBe(true);
  });
});

/** Reviewed build-time data only. No selectors, CSS strings, URLs or executable slots. */
export type AppearanceMode = 'system' | 'light' | 'dark';
export type Region = 'filters' | 'summary' | 'journal';
const colorNames = [
  'surface',
  'surface-raised',
  'surface-subtle',
  'ink',
  'ink-muted',
  'line',
  'accent',
  'on-accent',
  'accent-soft',
  'danger',
  'expense-soft',
  'income',
  'income-soft',
  'transfer',
  'focus',
  'backdrop',
] as const;
type Colors = Record<(typeof colorNames)[number], string>;
export interface ThemeDefinition {
  readonly version: 1;
  readonly id: string;
  readonly light: Colors;
  readonly dark: Colors;
  readonly radius: number;
  readonly spacing: number;
  readonly shadow: 'none' | 'soft';
}
export interface LayoutDefinition {
  readonly version: 1;
  readonly id: string;
  readonly desktop: readonly Region[];
  readonly mobile: readonly Region[];
  readonly accountPanel: 'start' | 'end';
}
// Navy ink and emerald actions on quiet mint surfaces, following the Valtally mark.
const light: Colors = {
  surface: '#f4f7f6',
  'surface-raised': '#ffffff',
  'surface-subtle': '#eaf2ef',
  ink: '#0b3040',
  'ink-muted': '#496164',
  line: '#dce6e3',
  accent: '#006958',
  'on-accent': '#ffffff',
  'accent-soft': '#deefe9',
  danger: '#b42b3a',
  'expense-soft': '#faeded',
  income: '#006958',
  'income-soft': '#deefe9',
  transfer: '#315ba8',
  focus: '#136b9b',
  backdrop: '#0b304066',
};
const dark: Colors = {
  surface: '#0a191e',
  'surface-raised': '#13282e',
  'surface-subtle': '#1b373e',
  ink: '#f1f5f7',
  'ink-muted': '#b8c7d1',
  line: '#2b474e',
  accent: '#6ee7c4',
  'on-accent': '#08271e',
  'accent-soft': '#1a3a35',
  danger: '#fb8b96',
  'expense-soft': '#402a32',
  income: '#6ee7b7',
  'income-soft': '#17382d',
  transfer: '#a5b4c5',
  focus: '#6ee7c4',
  backdrop: '#03080cb8',
};
export const builtInTheme: ThemeDefinition = {
  version: 1,
  id: 'leaf',
  light,
  dark,
  radius: 12,
  spacing: 8,
  shadow: 'soft',
};
export const builtInLayout: LayoutDefinition = {
  version: 1,
  id: 'journal',
  desktop: ['filters', 'summary', 'journal'],
  mobile: ['filters', 'summary', 'journal'],
  accountPanel: 'start',
};
// A second bundled declaration exercises the same rendering seam, without a component fork.
const indigo: ThemeDefinition = {
  ...builtInTheme,
  id: 'indigo',
  light: { ...light, accent: '#4f4aa6', 'accent-soft': '#eeedfc' },
  dark: { ...dark, accent: '#bbb6ff', 'on-accent': '#201c40', 'accent-soft': '#363256' },
  radius: 10,
  spacing: 7,
  shadow: 'none',
};
const summaryFirst: LayoutDefinition = {
  ...builtInLayout,
  id: 'summary-first',
  desktop: ['summary', 'filters', 'journal'],
  mobile: ['summary', 'filters', 'journal'],
  accountPanel: 'end',
};
function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === 'string' &&
        Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'),
    )
  );
}
function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
function colors(value: unknown): value is Colors {
  return (
    record(value) &&
    keys(value, colorNames) &&
    colorNames.every(
      (key) =>
        typeof value[key] === 'string' &&
        (key === 'backdrop' ? /^#[0-9a-f]{8}$/i : /^#[0-9a-f]{6}$/i).test(value[key]),
    )
  );
}
// WCAG relative luminance is presentation math only; financial quantities never enter here.
function luminance(color: string): number {
  const channels = [1, 3, 5].map((start) => {
    const component = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}
function contrast(a: string, b: string): number {
  const first = luminance(a),
    second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
function readable(palette: Colors): boolean {
  const surfaces = ['surface', 'surface-raised', 'surface-subtle', 'accent-soft'] as const;
  const text = ['ink', 'ink-muted', 'accent', 'danger', 'income', 'transfer'] as const;
  return (
    surfaces.every(
      (surface) =>
        text.every((token) => contrast(palette[token], palette[surface]) >= 4.5) &&
        contrast(palette.focus, palette[surface]) >= 3,
    ) &&
    contrast(palette['on-accent'], palette.accent) >= 4.5 &&
    contrast(palette.danger, palette['expense-soft']) >= 4.5 &&
    contrast(palette.income, palette['income-soft']) >= 4.5
  );
}
export function validateTheme(value: unknown): value is ThemeDefinition {
  return (
    record(value) &&
    keys(value, ['version', 'id', 'light', 'dark', 'radius', 'spacing', 'shadow']) &&
    value['version'] === 1 &&
    typeof value['id'] === 'string' &&
    /^[a-z][a-z0-9-]{0,31}$/.test(value['id']) &&
    colors(value['light']) &&
    colors(value['dark']) &&
    readable(value['light']) &&
    readable(value['dark']) &&
    Number.isInteger(value['radius']) &&
    Number(value['radius']) >= 8 &&
    Number(value['radius']) <= 16 &&
    Number.isInteger(value['spacing']) &&
    Number(value['spacing']) >= 6 &&
    Number(value['spacing']) <= 10 &&
    (value['shadow'] === 'none' || value['shadow'] === 'soft')
  );
}
function regions(value: unknown): value is Region[] {
  return (
    Array.isArray(value) &&
    Object.getPrototypeOf(value) === Array.prototype &&
    Reflect.ownKeys(value).length === 4 &&
    ['0', '1', '2', 'length'].every((key) =>
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'),
    ) &&
    value.length === 3 &&
    value[2] === 'journal' &&
    ((value[0] === 'filters' && value[1] === 'summary') ||
      (value[0] === 'summary' && value[1] === 'filters'))
  );
}
export function validateLayout(value: unknown): value is LayoutDefinition {
  return (
    record(value) &&
    keys(value, ['version', 'id', 'desktop', 'mobile', 'accountPanel']) &&
    value['version'] === 1 &&
    typeof value['id'] === 'string' &&
    /^[a-z][a-z0-9-]{0,31}$/.test(value['id']) &&
    regions(value['desktop']) &&
    regions(value['mobile']) &&
    (value['accountPanel'] === 'start' || value['accountPanel'] === 'end')
  );
}
export const themes: readonly ThemeDefinition[] = [builtInTheme, indigo].filter(validateTheme);
export const layouts: readonly LayoutDefinition[] = [builtInLayout, summaryFirst].filter(
  validateLayout,
);
export interface Appearance {
  readonly mode: AppearanceMode;
  readonly theme: string;
  readonly layout: string;
}
export function resolveMode(value: unknown, dark: boolean): 'light' | 'dark' {
  return value === 'light' || value === 'dark' ? value : dark ? 'dark' : 'light';
}
export function resolveAppearance(value: unknown): Appearance {
  const source = record(value) ? value : {};
  return {
    mode: source['mode'] === 'light' || source['mode'] === 'dark' ? source['mode'] : 'system',
    theme: themes.find((theme) => theme.id === source['theme'])?.id ?? builtInTheme.id,
    layout: layouts.find((layout) => layout.id === source['layout'])?.id ?? builtInLayout.id,
  };
}

let names: { locale: string; formatter: Intl.DisplayNames } | undefined;

/** Currency names are CLDR display data; owner-supplied labels remain verbatim. */
export function currencyName(code: string, kind: 'fiat' | 'crypto', locale: string): string {
  if (kind === 'crypto' || !/^[A-Z]{3}$/.test(code)) return code;
  if (!names || names.locale !== locale)
    names = { locale, formatter: new Intl.DisplayNames([locale], { type: 'currency' }) };
  return names.formatter.of(code) ?? code;
}

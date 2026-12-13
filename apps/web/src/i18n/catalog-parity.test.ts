import { readFileSync } from 'node:fs';
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

import { describe, expect, it } from 'vitest';

import { SOURCE_LOCALE, productionLocales } from './registry.js';

/**
 * What the committed catalogs must hold for every locale this release promises.
 *
 * These rules grade data, not behaviour, so each is stated once and then run twice:
 * against the real catalogs, and against a deliberately broken catalog. A rule that
 * cannot fail is not a rule, and the fixtures are what prove these can.
 *
 * The generators themselves — extraction, compilation, and pseudolocale generation —
 * are graded by the `i18n` check in `scripts/verify.sh`, which regenerates every
 * artifact and rejects any difference.
 */

/** Compare parsed ICU arguments/tags, never literal text inside select/plural branches. */
function messageNames(message: string): { placeholders: string[]; tags: string[] } {
  const placeholders = new Set<string>();
  const tags = new Set<string>();
  function visit(elements: readonly MessageFormatElement[]) {
    for (const element of elements) {
      if (element.type === TYPE.tag) {
        tags.add(element.value);
        visit(element.children);
      } else if (element.type !== TYPE.literal && element.type !== TYPE.pound) {
        placeholders.add(element.value);
        if (element.type === TYPE.select || element.type === TYPE.plural)
          for (const option of Object.values(element.options)) visit(option.value);
      }
    }
  }
  visit(parse(message));
  return { placeholders: [...placeholders].sort(), tags: [...tags].sort() };
}

export interface SourceEntry {
  readonly defaultMessage: string;
  readonly description?: string;
}

export type SourceCatalog = Readonly<Record<string, SourceEntry>>;
export type TranslationCatalog = Readonly<Record<string, string>>;

/** Identifiers the translation is missing, and identifiers it keeps that no longer exist. */
function coverageViolations(source: SourceCatalog, translation: TranslationCatalog): string[] {
  const missing = Object.keys(source)
    .filter((id) => !Object.hasOwn(translation, id))
    .map((id) => `missing: ${id}`);
  const obsolete = Object.keys(translation)
    .filter((id) => !Object.hasOwn(source, id))
    .map((id) => `obsolete: ${id}`);
  return [...missing, ...obsolete].sort();
}

/** A translation that drops, renames, or invents a placeholder or a tag breaks at runtime. */
function shapeViolations(source: SourceCatalog, translation: TranslationCatalog): string[] {
  return Object.entries(source)
    .flatMap(([id, entry]) => {
      const translated = translation[id];
      if (translated === undefined) {
        return [];
      }
      const differences: string[] = [];
      const sourceNames = messageNames(entry.defaultMessage);
      const translatedNames = messageNames(translated);
      for (const what of ['placeholders', 'tags'] as const) {
        const expected = sourceNames[what];
        const actual = translatedNames[what];
        if (expected.join(',') !== actual.join(',')) {
          differences.push(
            `${id}: ${what} ${expected.join('+') || 'none'} became ${actual.join('+') || 'none'}`,
          );
        }
      }
      return differences;
    })
    .sort();
}

/** A message a translator cannot read the intent of is a message they will get wrong. */
function descriptionViolations(source: SourceCatalog): string[] {
  return Object.entries(source)
    .filter(([, entry]) => (entry.description ?? '').trim() === '')
    .map(([id]) => `undescribed: ${id}`)
    .sort();
}

function emptyMessageViolations(translation: TranslationCatalog): string[] {
  return Object.entries(translation)
    .filter(([, message]) => message.trim() === '')
    .map(([id]) => `empty: ${id}`)
    .sort();
}

function readCatalog<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../../../../locales/web/${name}.json`, import.meta.url), 'utf8'),
  ) as T;
}

const source = readCatalog<SourceCatalog>(SOURCE_LOCALE);
const translated = productionLocales()
  .filter((entry) => entry.tag !== SOURCE_LOCALE)
  .map((entry) => ({ tag: entry.tag, catalog: readCatalog<TranslationCatalog>(entry.tag) }));

describe('the committed message catalogs', () => {
  it('extracts at least the messages the M0 surface already declares', () => {
    expect(Object.keys(source).length).toBeGreaterThan(0);
  });

  it('gives every source message a translator description', () => {
    expect(descriptionViolations(source)).toEqual([]);
  });

  it('rejects a source message whose description is missing or blank', () => {
    expect(
      descriptionViolations({
        kept: { defaultMessage: 'Kept', description: 'Why this exists.' },
        blank: { defaultMessage: 'Blank', description: '   ' },
        absent: { defaultMessage: 'Absent' },
      }),
    ).toEqual(['undescribed: absent', 'undescribed: blank']);
  });

  it.each(translated)('covers exactly the source identifiers in $tag', ({ catalog }) => {
    expect(coverageViolations(source, catalog)).toEqual([]);
  });

  it('rejects a translation that is missing a message or keeps one that is gone', () => {
    expect(
      coverageViolations(
        { present: { defaultMessage: 'Present' }, absent: { defaultMessage: 'Absent' } },
        { present: 'Присутствует', removed: 'Удалено' },
      ),
    ).toEqual(['missing: absent', 'obsolete: removed']);
  });

  it.each(translated)(
    'keeps every placeholder and tag its English default declares in $tag',
    ({ catalog }) => {
      expect(shapeViolations(source, catalog)).toEqual([]);
    },
  );

  it('rejects a translation that drops, renames, or invents a placeholder', () => {
    expect(
      shapeViolations(
        {
          dropped: { defaultMessage: 'Signed in as {username}.' },
          renamed: { defaultMessage: 'Signed in as {username}.' },
          invented: { defaultMessage: 'Signed in.' },
          intact: { defaultMessage: 'Signed in as {username}.' },
        },
        {
          dropped: 'Вы вошли.',
          renamed: 'Вы вошли как {user}.',
          invented: 'Вы вошли как {username}.',
          intact: 'Вы вошли как {username}.',
        },
      ),
    ).toEqual([
      'dropped: placeholders username became none',
      'invented: placeholders none became username',
      'renamed: placeholders username became user',
    ]);
  });

  it('rejects a translation that drops a rich-text tag', () => {
    expect(
      shapeViolations(
        { linked: { defaultMessage: 'Read the <guide>guide</guide>.' } },
        { linked: 'Прочитайте руководство.' },
      ),
    ).toEqual(['linked: tags guide became none']);
  });

  it('ignores translated branch text and retains nested ICU arguments and rich tags', () => {
    const source = {
      schedule: {
        defaultMessage:
          '{hours, select, manual {Manually} other {<link>{count, plural, one {# day for {name}} other {# days for {name}}}</link>}}',
      },
    };
    const translated =
      '{hours, select, manual {Вручную} other {<link>{count, plural, one {# день для {name}} other {# дней для {name}}}</link>}}';
    expect(shapeViolations(source, { schedule: translated })).toEqual([]);
    expect(
      shapeViolations(source, { schedule: translated.replaceAll('{name}', '{person}') }),
    ).toEqual(['schedule: placeholders count+hours+name became count+hours+person']);
    expect(shapeViolations(source, { schedule: translated.replaceAll(/<\/?link>/g, '') })).toEqual([
      'schedule: tags link became none',
    ]);
  });

  it.each(translated)('leaves no message blank in $tag', ({ catalog }) => {
    expect(emptyMessageViolations(catalog)).toEqual([]);
  });

  it('rejects a translation that blanks a message instead of translating it', () => {
    expect(emptyMessageViolations({ done: 'Готово', blank: '  ' })).toEqual(['empty: blank']);
  });
});

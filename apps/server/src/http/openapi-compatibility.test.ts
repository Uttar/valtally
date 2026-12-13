import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from './cookies.js';

type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
interface JsonObject {
  [key: string]: JsonValue;
}

const BASELINE = fileURLToPath(
  new URL('../../../../openapi/valtally-v1-compatibility-baseline.json', import.meta.url),
);
const CURRENT = fileURLToPath(new URL('../../../../openapi/valtally-v1.json', import.meta.url));

const fixture: JsonObject = {
  openapi: '3.1.0',
  paths: {
    '/api/v1/things': {
      get: {
        operationId: 'listThings',
        parameters: [
          {
            in: 'query',
            name: 'limit',
            required: false,
            schema: { type: 'string', pattern: '^[1-9]$', maxLength: 1 },
          },
        ],
        responses: {
          '200': {
            headers: {
              'X-Request-Id': {
                required: true,
                schema: { type: 'string', format: 'uuid' },
              },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Thing' } },
            },
          },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'PAT' },
    },
    schemas: {
      Thing: {
        type: 'object',
        required: ['id', 'kind'],
        properties: {
          id: { type: 'string', format: 'uuid', maxLength: 36 },
          kind: { type: 'string', enum: ['alpha', 'beta'] },
        },
        additionalProperties: false,
        unevaluatedProperties: false,
      },
    },
  },
};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectAt(value: JsonValue, ...path: string[]): JsonObject {
  let current = value;
  for (const segment of path) {
    if (!isObject(current) || !(segment in current)) {
      throw new Error(`fixture path is absent: ${path.join('/')}`);
    }
    current = current[segment] as JsonValue;
  }
  if (!isObject(current)) {
    throw new Error(`fixture path is not an object: ${path.join('/')}`);
  }
  return current;
}

function arrayAt(value: JsonValue, ...path: string[]): JsonValue[] {
  let current = value;
  for (const segment of path) {
    if (!isObject(current) || !(segment in current)) {
      throw new Error(`fixture path is absent: ${path.join('/')}`);
    }
    current = current[segment] as JsonValue;
  }
  if (!Array.isArray(current)) {
    throw new Error(`fixture path is not an array: ${path.join('/')}`);
  }
  return current;
}

function changed(mutator: (document: JsonObject) => void): JsonObject {
  const document = structuredClone(fixture);
  mutator(document);
  return document;
}

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace']);
const EXACT_SCHEMA_KEYWORDS = [
  '$ref',
  'type',
  'const',
  'enum',
  'format',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'additionalProperties',
  'unevaluatedProperties',
] as const;

function sameJson(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// New opt-in PAT scopes extend the vocabulary without changing existing grants.
// Keep this narrow: unrelated unions, response enums and array bounds remain frozen.
const PAT_SCOPE_PATHS = [
  '#/components/schemas/PersonalAccessToken/properties/scopes',
  '#/paths//api/v1/spaces/{space_id}/personal-access-tokens/post/requestBody/content/application/json/schema/properties/scopes',
];
function additivePatScopes(baseline: JsonObject, current: JsonObject, place: string): JsonObject {
  if (!PAT_SCOPE_PATHS.includes(place)) return current;
  const before = isObject(baseline['items']) ? baseline['items']['anyOf'] : undefined;
  const after = isObject(current['items']) ? current['items']['anyOf'] : undefined;
  if (!Array.isArray(before) || !Array.isArray(after) || after.length <= before.length)
    return current;
  const additions = after.slice(before.length);
  if (
    !sameJson(before, after.slice(0, before.length)) ||
    !sameJson(additions, [
      { type: 'string', enum: ['budgets:read'] },
      { type: 'string', enum: ['budgets:write'] },
    ]) ||
    baseline['maxItems'] !== before.length ||
    current['maxItems'] !== after.length
  )
    return current;
  return {
    ...current,
    maxItems: baseline['maxItems'],
    items: { ...(current['items'] as JsonObject), anyOf: before },
  };
}

type SchemaDirection = 'input' | 'output' | 'frozen';

// Only the shipped category vocabulary may extend the original nullable icon field.
// Keep unrelated enums and every legacy icon/type/null guarantee frozen.
function additiveCategoryIcons(
  baseline: JsonObject,
  current: JsonObject,
  place: string,
): JsonObject {
  const places = [
    '#/components/schemas/Category/properties/icon',
    '#/paths//api/v1/spaces/{space_id}/categories/post/requestBody/content/application/json/schema/properties/icon',
    '#/paths//api/v1/spaces/{space_id}/categories/{resource_id}/get/responses/200/content/application/json/schema/properties/icon',
    '#/paths//api/v1/spaces/{space_id}/categories/{resource_id}/configuration/post/requestBody/content/application/json/schema/properties/icon',
  ];
  if (!places.includes(place)) return current;
  const oldIcons = [
    'food',
    'home',
    'transport',
    'shopping',
    'health',
    'leisure',
    'income',
    'other',
  ];
  const newIcons = [
    ...oldIcons,
    'groceries',
    'cafe',
    'car',
    'clothing',
    'electronics',
    'tools',
    'communication',
    'subscriptions',
    'travel',
    'family',
    'pets',
    'education',
    'payments',
    'gift',
    'charity',
    'business',
  ];
  const before = baseline['anyOf'],
    after = current['anyOf'];
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    before.length !== 2 ||
    after.length !== 2 ||
    !sameJson(before[0], { anyOf: oldIcons.map((icon) => ({ type: 'string', enum: [icon] })) }) ||
    !isObject(after[0]) ||
    Object.keys(after[0]).length !== 2 ||
    after[0]['type'] !== 'string' ||
    !sameJson(after[0]['enum'], newIcons)
  )
    return current;
  return { ...current, anyOf: [before[0]!, after[1]!] };
}

// These exact output vocabulary additions already ship in v1. Preserve the historical
// document and reject removals, unknown additions and changes at every other path.
function additiveShippedVocabulary(
  baseline: JsonObject,
  current: JsonObject,
  place: string,
): JsonObject {
  const locales = [
    '#/components/schemas/Space/properties/default_locale',
    '#/paths//api/v1/preferences/get/responses/200/content/application/json/schema/properties/ui_locale/anyOf/0',
    '#/paths//api/v1/preferences/put/responses/200/content/application/json/schema/properties/ui_locale/anyOf/0',
  ];
  const calendar =
    '#/paths//api/v1/spaces/{space_id}/plugins/calendar/get/responses/200/content/application/json/schema/properties/schedules/items/properties/occurrences/items/properties/status';
  const values = locales.includes(place)
    ? ['en', 'ru']
    : place === calendar
      ? ['planned', 'posted', 'skipped']
      : undefined;
  if (!values) return current;
  const before = values.map((value) => ({ type: 'string', enum: [value] }));
  const after = [...before, { type: 'string', enum: [place === calendar ? 'blocked' : 'fr'] }];
  if (!sameJson(baseline['anyOf'], before) || !sameJson(current['anyOf'], after)) return current;
  return { ...current, anyOf: baseline['anyOf']! };
}

function schemaProblems(
  baseline: JsonValue | undefined,
  current: JsonValue | undefined,
  place: string,
  direction: SchemaDirection = 'frozen',
): string[] {
  if (!isObject(baseline) || !isObject(current)) {
    return sameJson(baseline, current) ? [] : [`${place}: schema changed or disappeared`];
  }

  current = additivePatScopes(baseline, current, place);
  current = additiveCategoryIcons(baseline, current, place);
  current = additiveShippedVocabulary(baseline, current, place);
  // A pure input anyOf retains every previously accepted value when it includes
  // the entire original reference; siblings or overlapping oneOf can narrow it.
  if (
    direction === 'input' &&
    typeof baseline['$ref'] === 'string' &&
    Array.isArray(current['anyOf']) &&
    Object.keys(current).every((key) => key === 'anyOf') &&
    current['anyOf'].some((branch) => sameJson(branch, baseline))
  )
    current = baseline;
  const problems: string[] = [];
  for (const keyword of EXACT_SCHEMA_KEYWORDS) {
    if (keyword in baseline !== keyword in current) {
      problems.push(`${place}/${keyword}: compatibility keyword appeared or disappeared`);
    } else if (keyword in baseline && !sameJson(baseline[keyword], current[keyword])) {
      problems.push(`${place}/${keyword}: compatibility keyword changed`);
    }
  }

  const baselineRequired = Array.isArray(baseline['required']) ? baseline['required'] : [];
  const currentRequired = Array.isArray(current['required']) ? current['required'] : [];
  const baselineRequiredNames = new Set(
    baselineRequired.filter((name): name is string => typeof name === 'string'),
  );
  const currentRequiredNames = new Set(
    currentRequired.filter((name): name is string => typeof name === 'string'),
  );
  for (const name of baselineRequiredNames) {
    if (!currentRequiredNames.has(name) && direction !== 'input') {
      problems.push(`${place}/required/${name}: required property disappeared`);
    }
  }
  for (const name of currentRequiredNames) {
    const newOutputProperty =
      direction === 'output' &&
      isObject(baseline['properties']) &&
      isObject(current['properties']) &&
      !(name in baseline['properties']) &&
      name in current['properties'];
    if (!baselineRequiredNames.has(name) && !newOutputProperty) {
      problems.push(`${place}/required/${name}: existing schema gained a requirement`);
    }
  }

  if (isObject(baseline['properties'])) {
    const currentProperties = current['properties'];
    if (!isObject(currentProperties)) {
      problems.push(`${place}/properties: property catalog disappeared`);
    } else {
      for (const [name, property] of Object.entries(baseline['properties'])) {
        if (!(name in currentProperties)) {
          problems.push(`${place}/properties/${name}: property disappeared`);
        } else {
          problems.push(
            ...schemaProblems(
              property,
              currentProperties[name],
              `${place}/properties/${name}`,
              direction,
            ),
          );
        }
      }
    }
  }

  if ('items' in baseline) {
    problems.push(
      ...schemaProblems(baseline['items'], current['items'], `${place}/items`, direction),
    );
  }
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (!(keyword in baseline)) continue;
    const baselineMembers = baseline[keyword];
    const currentMembers = current[keyword];
    if (!Array.isArray(baselineMembers) || !Array.isArray(currentMembers)) {
      problems.push(`${place}/${keyword}: composition disappeared`);
      continue;
    }
    // Appending alternatives to an input anyOf accepts all previously valid requests.
    // Output, oneOf (overlapping branches can narrow it) and allOf stay frozen.
    const inputAlternatives =
      direction === 'input' &&
      keyword === 'anyOf' &&
      currentMembers.length >= baselineMembers.length;
    if (baselineMembers.length !== currentMembers.length && !inputAlternatives) {
      problems.push(`${place}/${keyword}: composition members changed`);
      continue;
    }
    baselineMembers.forEach((member, index) => {
      problems.push(
        ...schemaProblems(
          member,
          currentMembers[index],
          `${place}/${keyword}/${String(index)}`,
          direction,
        ),
      );
    });
  }
  return problems;
}

function contentProblems(
  baseline: JsonValue | undefined,
  current: JsonValue | undefined,
  place: string,
  direction: SchemaDirection,
): string[] {
  if (!isObject(baseline)) return [];
  if (!isObject(current)) return [`${place}: content disappeared`];
  const problems: string[] = [];
  for (const [mediaType, baselineMedia] of Object.entries(baseline)) {
    const currentMedia = current[mediaType];
    if (!isObject(baselineMedia) || !isObject(currentMedia)) {
      problems.push(`${place}/${mediaType}: media type disappeared`);
      continue;
    }
    problems.push(
      ...schemaProblems(
        baselineMedia['schema'],
        currentMedia['schema'],
        `${place}/${mediaType}/schema`,
        direction,
      ),
    );
  }
  return problems;
}

function headerProblems(
  baseline: JsonValue | undefined,
  current: JsonValue | undefined,
  place: string,
): string[] {
  if (!isObject(baseline) || !isObject(current)) {
    return sameJson(baseline, current) ? [] : [`${place}: response header disappeared`];
  }
  const problems: string[] = [];
  if (!sameJson(baseline['required'], current['required'])) {
    problems.push(`${place}/required: response header requirement changed`);
  }
  if ('$ref' in baseline || '$ref' in current) {
    if (!sameJson(baseline['$ref'], current['$ref'])) {
      problems.push(`${place}/$ref: response header reference changed`);
    }
  } else {
    problems.push(...schemaProblems(baseline['schema'], current['schema'], `${place}/schema`));
  }
  return problems;
}

function headersProblems(
  baseline: JsonValue | undefined,
  current: JsonValue | undefined,
  place: string,
): string[] {
  if (!isObject(baseline)) return [];
  if (!isObject(current)) return [`${place}: response headers disappeared`];
  const problems: string[] = [];
  for (const [name, header] of Object.entries(baseline)) {
    if (!(name in current)) {
      problems.push(`${place}/${name}: response header disappeared`);
    } else {
      problems.push(...headerProblems(header, current[name], `${place}/${name}`));
    }
  }
  return problems;
}

// Larger journal and export pages are opt-in: omitted limit still means 50. Normalize
// only the shipped optional limit/response-cap pair; all other schemas stay frozen.
function additiveJournalExportPages(
  baseline: JsonObject,
  current: JsonObject,
  place: string,
): JsonObject {
  const extension =
    place === '#/paths//api/v1/spaces/{space_id}/journal/export/get'
      ? { operationId: 'exportJournal', pattern: '^(?:[1-9][0-9]{0,2}|1000)$', maximum: 1000 }
      : place === '#/paths//api/v1/spaces/{space_id}/journal/get'
        ? {
            operationId: 'listJournal',
            pattern: '^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$',
            maximum: 200,
          }
        : undefined;
  if (
    !extension ||
    baseline['operationId'] !== extension.operationId ||
    current['operationId'] !== extension.operationId
  )
    return current;
  const limit = (operation: JsonObject) => {
    const parameters = operation['parameters'];
    return Array.isArray(parameters)
      ? parameters.find(
          (value): value is JsonObject =>
            isObject(value) && value['in'] === 'query' && value['name'] === 'limit',
        )
      : undefined;
  };
  const rows = (operation: JsonObject) => {
    let value: JsonValue | undefined = operation;
    for (const name of [
      'responses',
      '200',
      'content',
      'application/json',
      'schema',
      'properties',
      'operations',
    ]) {
      if (!isObject(value)) return undefined;
      value = value[name];
    }
    return isObject(value) ? value : undefined;
  };
  const beforeLimit = limit(baseline),
    afterLimit = limit(current);
  const beforeRows = rows(baseline),
    afterRows = rows(current);
  const exactLimit = (value: JsonValue | undefined, pattern: string) =>
    isObject(value) &&
    Object.keys(value).length === 2 &&
    value['type'] === 'string' &&
    value['pattern'] === pattern;
  if (
    !beforeLimit ||
    !afterLimit ||
    !beforeRows ||
    !afterRows ||
    beforeLimit['required'] === true ||
    afterLimit['required'] === true ||
    !exactLimit(beforeLimit['schema'], '^(?:[1-9]|[1-4][0-9]|50)$') ||
    !exactLimit(afterLimit['schema'], extension.pattern) ||
    beforeRows['maxItems'] !== 50 ||
    afterRows['maxItems'] !== extension.maximum
  )
    return current;
  const normalized = structuredClone(current);
  limit(normalized)!['schema'] = structuredClone(beforeLimit['schema']!);
  rows(normalized)!['maxItems'] = 50;
  return normalized;
}

// Calendar view pages are opt-in; requests without view retain the original 25-row cap.
// Accept only the shipped optional vocabulary/cap pair, leaving item schemas frozen.
function additiveCalendarViewPages(
  baseline: JsonObject,
  current: JsonObject,
  place: string,
): JsonObject {
  if (
    place !== '#/paths//api/v1/spaces/{space_id}/plugins/calendar/get' ||
    baseline['operationId'] !== 'listSchedules' ||
    current['operationId'] !== 'listSchedules'
  )
    return current;
  const views = (operation: JsonObject) => {
    const parameters = operation['parameters'];
    return Array.isArray(parameters)
      ? parameters.filter(
          (value): value is JsonObject =>
            isObject(value) && value['in'] === 'query' && value['name'] === 'view',
        )
      : [];
  };
  const rows = (operation: JsonObject) => {
    let value: JsonValue | undefined = operation;
    for (const name of [
      'responses',
      '200',
      'content',
      'application/json',
      'schema',
      'properties',
      'schedules',
    ]) {
      if (!isObject(value)) return undefined;
      value = value[name];
    }
    return isObject(value) ? value : undefined;
  };
  const afterViews = views(current),
    beforeRows = rows(baseline),
    afterRows = rows(current);
  if (
    views(baseline).length !== 0 ||
    afterViews.length !== 1 ||
    afterViews[0]!['required'] !== false ||
    !sameJson(afterViews[0]!['schema'], {
      anyOf: [
        { type: 'string', enum: ['month'] },
        { type: 'string', enum: ['overdue'] },
        { type: 'string', enum: ['management'] },
      ],
    }) ||
    beforeRows?.['maxItems'] !== 25 ||
    afterRows?.['maxItems'] !== 100
  )
    return current;
  const normalized = structuredClone(current);
  rows(normalized)!['maxItems'] = 25;
  return normalized;
}

function operationProblems(baseline: JsonObject, current: JsonObject, place: string): string[] {
  current = additiveJournalExportPages(baseline, current, place);
  current = additiveCalendarViewPages(baseline, current, place);
  const problems: string[] = [];
  if (!sameJson(baseline['operationId'], current['operationId'])) {
    problems.push(`${place}/operationId: operation identifier changed`);
  }
  if (!sameJson(baseline['security'], current['security'])) {
    problems.push(`${place}/security: operation security changed`);
  }

  const baselineResponses = baseline['responses'];
  const currentResponses = current['responses'];
  if (isObject(baselineResponses)) {
    if (!isObject(currentResponses)) {
      problems.push(`${place}/responses: responses disappeared`);
    } else {
      for (const [status, baselineResponse] of Object.entries(baselineResponses)) {
        const currentResponse = currentResponses[status];
        if (!isObject(baselineResponse) || !isObject(currentResponse)) {
          problems.push(`${place}/responses/${status}: response disappeared`);
          continue;
        }
        problems.push(
          ...headersProblems(
            baselineResponse['headers'],
            currentResponse['headers'],
            `${place}/responses/${status}/headers`,
          ),
          ...contentProblems(
            baselineResponse['content'],
            currentResponse['content'],
            `${place}/responses/${status}/content`,
            'output',
          ),
        );
      }
    }
  }

  const baselineParameters = baseline['parameters'];
  const currentParameters = current['parameters'];
  if (Array.isArray(baselineParameters)) {
    const candidates = Array.isArray(currentParameters) ? currentParameters : [];
    for (const parameter of baselineParameters) {
      if (!isObject(parameter)) continue;
      const parameterIn =
        typeof parameter['in'] === 'string' ? parameter['in'] : 'unknown-location';
      const parameterName =
        typeof parameter['name'] === 'string' ? parameter['name'] : 'unknown-parameter';
      const candidate = candidates.find(
        (value) =>
          isObject(value) && value['in'] === parameter['in'] && value['name'] === parameter['name'],
      );
      const parameterPlace = `${place}/parameters/${parameterIn}/${parameterName}`;
      if (!isObject(candidate)) {
        problems.push(`${parameterPlace}: parameter disappeared`);
        continue;
      }
      if (!sameJson(parameter['required'], candidate['required'])) {
        problems.push(`${parameterPlace}/required: parameter requirement changed`);
      }
      problems.push(
        ...schemaProblems(
          parameter['schema'],
          candidate['schema'],
          `${parameterPlace}/schema`,
          'input',
        ),
      );
    }
  }

  if (isObject(baseline['requestBody'])) {
    const currentRequest = current['requestBody'];
    if (!isObject(currentRequest)) {
      problems.push(`${place}/requestBody: request body disappeared`);
    } else {
      if (!sameJson(baseline['requestBody']['required'], currentRequest['required'])) {
        problems.push(`${place}/requestBody/required: request requirement changed`);
      }
      problems.push(
        ...contentProblems(
          baseline['requestBody']['content'],
          currentRequest['content'],
          `${place}/requestBody/content`,
          'input',
        ),
      );
    }
  }
  return problems;
}

function compatibilityProblems(baseline: JsonObject, current: JsonObject): readonly string[] {
  const problems: string[] = [];
  if (!sameJson(baseline['security'], current['security'])) {
    problems.push('#/security: root security changed');
  }
  const baselinePaths = baseline['paths'];
  const currentPaths = current['paths'];
  if (!isObject(baselinePaths) || !isObject(currentPaths)) {
    return ['#/paths: path catalog disappeared'];
  }
  for (const [path, baselinePath] of Object.entries(baselinePaths)) {
    const currentPath = currentPaths[path];
    if (!isObject(baselinePath) || !isObject(currentPath)) {
      problems.push(`#/paths/${path}: path disappeared`);
      continue;
    }
    for (const [method, baselineOperation] of Object.entries(baselinePath)) {
      if (!HTTP_METHODS.has(method)) continue;
      const currentOperation = currentPath[method];
      if (!isObject(baselineOperation) || !isObject(currentOperation)) {
        problems.push(`#/paths/${path}/${method}: method disappeared`);
        continue;
      }
      problems.push(
        ...operationProblems(baselineOperation, currentOperation, `#/paths/${path}/${method}`),
      );
    }
  }

  const baselineComponents = baseline['components'];
  const currentComponents = current['components'];
  if (!isObject(baselineComponents) || !isObject(currentComponents)) {
    problems.push('#/components: component catalog disappeared');
    return problems;
  }
  for (const [category, baselineCategory] of Object.entries(baselineComponents)) {
    const currentCategory = currentComponents[category];
    if (!isObject(baselineCategory) || !isObject(currentCategory)) {
      problems.push(`#/components/${category}: component category disappeared`);
      continue;
    }
    for (const [name, baselineComponent] of Object.entries(baselineCategory)) {
      if (!(name in currentCategory)) {
        problems.push(`#/components/${category}/${name}: component disappeared`);
      } else if (category === 'schemas') {
        problems.push(
          ...schemaProblems(
            baselineComponent,
            currentCategory[name],
            `#/components/${category}/${name}`,
          ),
        );
      } else if (
        category === 'securitySchemes' &&
        !sameJson(baselineComponent, currentCategory[name])
      ) {
        problems.push(`#/components/${category}/${name}: security scheme changed`);
      }
    }
  }
  return problems;
}

describe('the frozen v1 compatibility algorithm', () => {
  it('accepts only the shipped additive budget scopes while retaining every old scope and constraint', () => {
    const prior: JsonObject = {
      type: 'array',
      minItems: 1,
      maxItems: 1,
      uniqueItems: true,
      items: { anyOf: [{ type: 'string', enum: ['space:read'] }] },
    };
    const next: JsonObject = {
      ...prior,
      maxItems: 3,
      items: {
        anyOf: [
          { type: 'string', enum: ['space:read'] },
          { type: 'string', enum: ['budgets:read'] },
          { type: 'string', enum: ['budgets:write'] },
        ],
      },
    };
    for (const place of PAT_SCOPE_PATHS) {
      expect(schemaProblems(prior, next, place)).toEqual([]);
      for (const mutate of [
        (value: JsonObject) => {
          value['maxItems'] = 4;
        },
        (value: JsonObject) => {
          value['minItems'] = 2;
        },
        (value: JsonObject) => {
          value['uniqueItems'] = false;
        },
        (value: JsonObject) => {
          arrayAt(value, 'items', 'anyOf').shift();
        },
        (value: JsonObject) => {
          arrayAt(value, 'items', 'anyOf')[0] = { type: 'string', enum: ['accounts:write'] };
        },
        (value: JsonObject) => {
          arrayAt(value, 'items', 'anyOf')[2] = { type: 'string', enum: ['unknown:write'] };
        },
      ]) {
        const changed = structuredClone(next);
        mutate(changed);
        expect(schemaProblems(prior, changed, place)).not.toEqual([]);
      }
    }
    expect(schemaProblems(prior, next, '#/components/schemas/Other/properties/scopes')).not.toEqual(
      [],
    );
  });
  it.each([
    [
      'operation security',
      (document: JsonObject) => {
        objectAt(document, 'paths', '/api/v1/things', 'get')['security'] = [{ bearer: [] }];
      },
    ],
    [
      'root security',
      (document: JsonObject) => {
        document['security'] = [{ bearer: [] }];
      },
    ],
    [
      'security scheme',
      (document: JsonObject) => {
        objectAt(document, 'components', 'securitySchemes', 'bearer')['scheme'] = 'basic';
      },
    ],
    [
      'response header required',
      (document: JsonObject) => {
        objectAt(
          document,
          'paths',
          '/api/v1/things',
          'get',
          'responses',
          '200',
          'headers',
          'X-Request-Id',
        )['required'] = false;
      },
    ],
    [
      'response header schema',
      (document: JsonObject) => {
        objectAt(
          document,
          'paths',
          '/api/v1/things',
          'get',
          'responses',
          '200',
          'headers',
          'X-Request-Id',
          'schema',
        )['format'] = 'date-time';
      },
    ],
    [
      'response header reference',
      (document: JsonObject) => {
        objectAt(
          document,
          'paths',
          '/api/v1/things',
          'get',
          'responses',
          '200',
          'headers',
          'X-Request-Id',
        )['$ref'] = '#/components/headers/Other';
      },
    ],
    [
      'closed-object additional properties',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing')['additionalProperties'] = true;
      },
    ],
    [
      'closed-object unevaluated properties',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing')['unevaluatedProperties'] = true;
      },
    ],
  ] as const)('rejects %s compatibility mutations', (_name, mutate) => {
    expect(compatibilityProblems(fixture, changed(mutate))).not.toEqual([]);
  });

  it('allows new paths, methods, and optional properties', () => {
    const current = changed((document) => {
      objectAt(document, 'paths')['/api/v1/other'] = {
        post: { operationId: 'createOther', responses: { '204': {} } },
      };
      objectAt(document, 'paths', '/api/v1/things')['post'] = {
        operationId: 'createThing',
        responses: { '201': {} },
      };
      objectAt(document, 'components', 'schemas', 'Thing', 'properties')['note'] = {
        type: 'string',
      };
    });
    expect(compatibilityProblems(fixture, current)).toEqual([]);
  });

  it.each([
    [
      'path removal',
      (document: JsonObject) => delete objectAt(document, 'paths')['/api/v1/things'],
    ],
    [
      'method removal',
      (document: JsonObject) => delete objectAt(document, 'paths', '/api/v1/things')['get'],
    ],
    [
      'operation identifier change',
      (document: JsonObject) => {
        objectAt(document, 'paths', '/api/v1/things', 'get')['operationId'] = 'renamedThings';
      },
    ],
    [
      'response removal',
      (document: JsonObject) =>
        delete objectAt(document, 'paths', '/api/v1/things', 'get', 'responses')['200'],
    ],
    [
      'component removal',
      (document: JsonObject) => delete objectAt(document, 'components', 'schemas')['Thing'],
    ],
    [
      'property removal',
      (document: JsonObject) =>
        delete objectAt(document, 'components', 'schemas', 'Thing', 'properties')['id'],
    ],
    [
      'reference change',
      (document: JsonObject) => {
        objectAt(
          document,
          'paths',
          '/api/v1/things',
          'get',
          'responses',
          '200',
          'content',
          'application/json',
          'schema',
        )['$ref'] = '#/components/schemas/Other';
      },
    ],
    [
      'type change',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing', 'properties', 'id')['type'] =
          'integer';
      },
    ],
    [
      'enum mutation',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing', 'properties', 'kind')['enum'] = [
          'alpha',
          'gamma',
        ];
      },
    ],
    [
      'constraint change',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing', 'properties', 'id')['maxLength'] = 35;
      },
    ],
    [
      'new restrictive constraint',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing', 'properties', 'id')['minLength'] = 1;
      },
    ],
    [
      'new required property',
      (document: JsonObject) => {
        objectAt(document, 'components', 'schemas', 'Thing', 'properties')['note'] = {
          type: 'string',
        };
        arrayAt(document, 'components', 'schemas', 'Thing', 'required').push('note');
      },
    ],
  ] as const)('rejects %s', (_name, mutate) => {
    expect(compatibilityProblems(fixture, changed(mutate))).not.toEqual([]);
  });

  it('preserves nested required guarantees while allowing additive input/output shapes', () => {
    const before: JsonObject = {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
        },
      },
    };
    const optional = structuredClone(before);
    objectAt(optional, 'properties', 'rows', 'items')['required'] = [];
    expect(schemaProblems(before, optional, '#', 'input')).toEqual([]);
    expect(schemaProblems(before, optional, '#', 'output')).not.toEqual([]);
    expect(schemaProblems(before, optional, '#')).not.toEqual([]);
    const additive = structuredClone(before);
    objectAt(additive, 'properties', 'rows', 'items', 'properties')['note'] = { type: 'string' };
    arrayAt(additive, 'properties', 'rows', 'items', 'required').push('note');
    expect(schemaProblems(before, additive, '#', 'output')).toEqual([]);
    expect(schemaProblems(before, additive, '#', 'input')).not.toEqual([]);
    expect(schemaProblems(before, additive, '#')).not.toEqual([]);
  });

  it('propagates request and response directions through operation content', () => {
    const baseline = structuredClone(fixture);
    const operation = objectAt(baseline, 'paths', '/api/v1/things', 'get');
    const body = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    operation['requestBody'] = {
      required: true,
      content: { 'application/json': { schema: body } },
    };
    objectAt(operation, 'responses', '200', 'content', 'application/json')['schema'] =
      structuredClone(body);
    const current = structuredClone(baseline);
    objectAt(
      current,
      'paths',
      '/api/v1/things',
      'get',
      'requestBody',
      'content',
      'application/json',
      'schema',
    )['required'] = [];
    const response = objectAt(
      current,
      'paths',
      '/api/v1/things',
      'get',
      'responses',
      '200',
      'content',
      'application/json',
      'schema',
    );
    objectAt(response, 'properties')['note'] = { type: 'string' };
    arrayAt(response, 'required').push('note');
    expect(compatibilityProblems(baseline, current)).toEqual([]);
    const missingGuarantee = structuredClone(current);
    objectAt(
      missingGuarantee,
      'paths',
      '/api/v1/things',
      'get',
      'responses',
      '200',
      'content',
      'application/json',
      'schema',
    )['required'] = ['note'];
    expect(compatibilityProblems(baseline, missingGuarantee)).not.toEqual([]);
    const newRequirement = structuredClone(current);
    const request = objectAt(
      newRequirement,
      'paths',
      '/api/v1/things',
      'get',
      'requestBody',
      'content',
      'application/json',
      'schema',
    );
    objectAt(request, 'properties')['note'] = { type: 'string' };
    request['required'] = ['note'];
    expect(compatibilityProblems(baseline, newRequirement)).not.toEqual([]);
  });

  it('allows only additive input anyOf alternatives, retaining every old branch', () => {
    const before = { anyOf: [{ type: 'string', enum: ['skip'] }, { type: 'integer' }] };
    const added = { anyOf: [...before.anyOf, { type: 'string', enum: ['link'] }] };
    expect(schemaProblems(before, added, '#/request', 'input')).toEqual([]);
    expect(schemaProblems(before, added, '#/response', 'output')).not.toEqual([]);
    expect(schemaProblems(before, added, '#/component', 'frozen')).not.toEqual([]);
    expect(schemaProblems(before, { anyOf: [added.anyOf[0]!] }, '#/request', 'input')).not.toEqual(
      [],
    );
    expect(
      schemaProblems(
        before,
        { anyOf: [added.anyOf[0]!, { type: 'number' }, added.anyOf[2]!] },
        '#/request',
        'input',
      ),
    ).not.toEqual([]);
    for (const keyword of ['allOf', 'oneOf']) {
      expect(
        schemaProblems(
          { [keyword]: before.anyOf },
          { [keyword]: added.anyOf },
          '#/request',
          'input',
        ),
      ).not.toEqual([]);
    }
  });

  it('allows additive query alternatives while rejecting removal or changes to old branches', () => {
    const before = structuredClone(fixture);
    const parameter = arrayAt(
      before,
      'paths',
      '/api/v1/things',
      'get',
      'parameters',
    )[0] as JsonObject;
    parameter['schema'] = { anyOf: [{ type: 'string', enum: ['id'] }] };
    const after = structuredClone(before);
    const next = arrayAt(after, 'paths', '/api/v1/things', 'get', 'parameters')[0] as JsonObject;
    next['schema'] = {
      anyOf: [
        { type: 'string', enum: ['id'] },
        { type: 'string', enum: ['alphabetical'] },
      ],
    };
    expect(compatibilityProblems(before, after)).toEqual([]);
    next['schema']['anyOf'] = [{ type: 'string', enum: ['alphabetical'] }];
    expect(compatibilityProblems(before, after)).not.toEqual([]);
  });

  it.each([
    {
      path: '/api/v1/spaces/{space_id}/journal/export',
      operationId: 'exportJournal',
      pattern: '^(?:[1-9][0-9]{0,2}|1000)$',
      maximum: 1000,
    },
    {
      path: '/api/v1/spaces/{space_id}/journal',
      operationId: 'listJournal',
      pattern: '^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$',
      maximum: 200,
    },
  ])(
    'allows only the paired opt-in $operationId page extension',
    ({ path, operationId, pattern, maximum }) => {
      const before: JsonObject = {
        components: {},
        paths: {
          [path]: {
            get: {
              operationId,
              parameters: [
                {
                  in: 'query',
                  name: 'limit',
                  required: false,
                  schema: { type: 'string', pattern: '^(?:[1-9]|[1-4][0-9]|50)$' },
                },
              ],
              responses: {
                '200': {
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          operations: { type: 'array', maxItems: 50, items: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };
      const after = structuredClone(before);
      const next = objectAt(after, 'paths', path, 'get');
      const limit = arrayAt(next, 'parameters')[0] as JsonObject;
      (limit['schema'] as JsonObject)['pattern'] = pattern;
      const rows = objectAt(
        next,
        'responses',
        '200',
        'content',
        'application/json',
        'schema',
        'properties',
        'operations',
      );
      rows['maxItems'] = maximum;
      expect(compatibilityProblems(before, after)).toEqual([]);
      for (const mutate of [
        (value: JsonObject) => {
          objectAt(
            value,
            'paths',
            path,
            'get',
            'responses',
            '200',
            'content',
            'application/json',
            'schema',
            'properties',
            'operations',
          )['maxItems'] = 50;
        },
        (value: JsonObject) => {
          (
            (arrayAt(value, 'paths', path, 'get', 'parameters')[0] as JsonObject)[
              'schema'
            ] as JsonObject
          )['pattern'] = '^(?:[1-9]|[1-4][0-9]|50)$';
        },
        (value: JsonObject) => {
          objectAt(
            value,
            'paths',
            path,
            'get',
            'responses',
            '200',
            'content',
            'application/json',
            'schema',
            'properties',
            'operations',
          )['maxItems'] = maximum + 1;
        },
        (value: JsonObject) => {
          (arrayAt(value, 'paths', path, 'get', 'parameters')[0] as JsonObject)['required'] = true;
        },
        (value: JsonObject) => {
          (
            (arrayAt(value, 'paths', path, 'get', 'parameters')[0] as JsonObject)[
              'schema'
            ] as JsonObject
          )['pattern'] = '^[1-9][0-9]*$';
        },
        (value: JsonObject) => {
          (
            (arrayAt(value, 'paths', path, 'get', 'parameters')[0] as JsonObject)[
              'schema'
            ] as JsonObject
          )['default'] = String(maximum);
        },
        (value: JsonObject) => {
          objectAt(
            value,
            'paths',
            path,
            'get',
            'responses',
            '200',
            'content',
            'application/json',
            'schema',
            'properties',
            'operations',
            'items',
          )['type'] = 'number';
        },
      ]) {
        const changed = structuredClone(after);
        mutate(changed);
        expect(compatibilityProblems(before, changed)).not.toEqual([]);
      }
      expect(compatibilityProblems(after, before)).not.toEqual([]);
      const unrelated = structuredClone(after);
      objectAt(unrelated, 'paths')['/api/v1/other/export'] = objectAt(unrelated, 'paths', path);
      delete objectAt(unrelated, 'paths')[path];
      const unrelatedBefore = structuredClone(before);
      objectAt(unrelatedBefore, 'paths')['/api/v1/other/export'] = objectAt(
        unrelatedBefore,
        'paths',
        path,
      );
      delete objectAt(unrelatedBefore, 'paths')[path];
      expect(compatibilityProblems(unrelatedBefore, unrelated)).not.toEqual([]);
    },
  );

  it('allows only the optional calendar view page extension while freezing legacy bounds', () => {
    const path = '/api/v1/spaces/{space_id}/plugins/calendar';
    const before: JsonObject = {
      components: {},
      paths: {
        [path]: {
          get: {
            operationId: 'listSchedules',
            parameters: [],
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        schedules: { type: 'array', maxItems: 25, items: { type: 'string' } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const after = structuredClone(before);
    const view: JsonObject = {
      in: 'query',
      name: 'view',
      required: false,
      schema: {
        anyOf: [
          { type: 'string', enum: ['month'] },
          { type: 'string', enum: ['overdue'] },
          { type: 'string', enum: ['management'] },
        ],
      },
    };
    arrayAt(after, 'paths', path, 'get', 'parameters').push(view);
    const rows = (document: JsonObject) =>
      objectAt(
        document,
        'paths',
        path,
        'get',
        'responses',
        '200',
        'content',
        'application/json',
        'schema',
        'properties',
        'schedules',
      );
    rows(after)['maxItems'] = 100;
    expect(compatibilityProblems(before, after)).toEqual([]);
    for (const mutate of [
      (document: JsonObject) => {
        objectAt(document, 'paths', path, 'get')['parameters'] = [];
      },
      (document: JsonObject) => {
        (arrayAt(document, 'paths', path, 'get', 'parameters')[0] as JsonObject)['required'] = true;
      },
      (document: JsonObject) => {
        objectAt(arrayAt(document, 'paths', path, 'get', 'parameters')[0]!, 'schema')['default'] =
          'month';
      },
      (document: JsonObject) => {
        objectAt(arrayAt(document, 'paths', path, 'get', 'parameters')[0]!, 'schema')['anyOf'] = [
          { type: 'string', enum: ['all'] },
        ];
      },
      (document: JsonObject) => {
        rows(document)['maxItems'] = 101;
      },
      (document: JsonObject) => {
        objectAt(rows(document), 'items')['type'] = 'number';
      },
      (document: JsonObject) => {
        objectAt(document, 'paths', path, 'get')['operationId'] = 'otherSchedules';
      },
    ]) {
      const changed = structuredClone(after);
      mutate(changed);
      expect(compatibilityProblems(before, changed)).not.toEqual([]);
    }
    expect(compatibilityProblems(after, before)).not.toEqual([]);
    const alreadyOptedIn = structuredClone(before);
    arrayAt(alreadyOptedIn, 'paths', path, 'get', 'parameters').push(structuredClone(view));
    expect(compatibilityProblems(alreadyOptedIn, after)).not.toEqual([]);
    const unrelatedBefore = structuredClone(before),
      unrelatedAfter = structuredClone(after);
    for (const document of [unrelatedBefore, unrelatedAfter]) {
      objectAt(document, 'paths')['/api/v1/unrelated'] = objectAt(document, 'paths', path);
      delete objectAt(document, 'paths')[path];
    }
    expect(compatibilityProblems(unrelatedBefore, unrelatedAfter)).not.toEqual([]);
  });

  it('allows a referenced input schema to retain its exact branch in an additive anyOf', () => {
    const before = { $ref: '#/components/schemas/Thing' };
    const added = { anyOf: [before, { type: 'string' }] };
    expect(schemaProblems(before, added, '#/request', 'input')).toEqual([]);
    for (const direction of ['output', 'frozen'] as const)
      expect(schemaProblems(before, added, '#/schema', direction)).not.toEqual([]);
    for (const current of [
      { anyOf: [{ $ref: '#/components/schemas/Other' }, { type: 'string' }] },
      { anyOf: [{ ...before, maxLength: 10 }, { type: 'string' }] },
      { ...added, maxLength: 10 },
      { oneOf: added.anyOf },
      { allOf: added.anyOf },
    ])
      expect(schemaProblems(before, current, '#/request', 'input')).not.toEqual([]);
  });

  it('recognizes only the shipped additive category icon catalog and preserves nullable legacy icons', () => {
    const oldIcons = [
      'food',
      'home',
      'transport',
      'shopping',
      'health',
      'leisure',
      'income',
      'other',
    ];
    const newIcons = [
      ...oldIcons,
      'groceries',
      'cafe',
      'car',
      'clothing',
      'electronics',
      'tools',
      'communication',
      'subscriptions',
      'travel',
      'family',
      'pets',
      'education',
      'payments',
      'gift',
      'charity',
      'business',
    ];
    const before: JsonObject = {
      anyOf: [
        { anyOf: oldIcons.map((icon) => ({ type: 'string', enum: [icon] })) },
        { type: 'null' },
      ],
    };
    const after: JsonObject = { anyOf: [{ type: 'string', enum: newIcons }, { type: 'null' }] };
    const places = [
      '#/components/schemas/Category/properties/icon',
      '#/paths//api/v1/spaces/{space_id}/categories/post/requestBody/content/application/json/schema/properties/icon',
      '#/paths//api/v1/spaces/{space_id}/categories/{resource_id}/get/responses/200/content/application/json/schema/properties/icon',
      '#/paths//api/v1/spaces/{space_id}/categories/{resource_id}/configuration/post/requestBody/content/application/json/schema/properties/icon',
    ];
    for (const place of places) {
      expect(schemaProblems(before, after, place)).toEqual([]);
      for (const mutate of [
        (value: JsonObject) => {
          (arrayAt(value, 'anyOf')[0] as JsonObject)['enum'] = newIcons.slice(1);
        },
        (value: JsonObject) => {
          (arrayAt(value, 'anyOf')[0] as JsonObject)['enum'] = [...newIcons, 'unreviewed'];
        },
        (value: JsonObject) => {
          (arrayAt(value, 'anyOf')[0] as JsonObject)['type'] = 'number';
        },
        (value: JsonObject) => {
          (arrayAt(value, 'anyOf')[0] as JsonObject)['maxLength'] = 3;
        },
        (value: JsonObject) => {
          (arrayAt(value, 'anyOf')[1] as JsonObject)['type'] = 'string';
        },
      ]) {
        const mutated = structuredClone(after);
        mutate(mutated);
        expect(schemaProblems(before, mutated, place)).not.toEqual([]);
      }
      expect(schemaProblems(after, before, place)).not.toEqual([]);
    }
    expect(schemaProblems(before, after, '#/components/schemas/Other/properties/icon')).not.toEqual(
      [],
    );
  });

  it.each([
    ['#/components/schemas/Space/properties/default_locale', ['en', 'ru'], 'fr'],
    [
      '#/paths//api/v1/preferences/get/responses/200/content/application/json/schema/properties/ui_locale/anyOf/0',
      ['en', 'ru'],
      'fr',
    ],
    [
      '#/paths//api/v1/preferences/put/responses/200/content/application/json/schema/properties/ui_locale/anyOf/0',
      ['en', 'ru'],
      'fr',
    ],
    [
      '#/paths//api/v1/spaces/{space_id}/plugins/calendar/get/responses/200/content/application/json/schema/properties/schedules/items/properties/occurrences/items/properties/status',
      ['planned', 'posted', 'skipped'],
      'blocked',
    ],
  ] as const)('retains the exact shipped vocabulary extension at %s', (place, values, addition) => {
    const before = { anyOf: values.map((value) => ({ type: 'string', enum: [value] })) };
    const after = { anyOf: [...before.anyOf, { type: 'string', enum: [addition] }] };
    expect(schemaProblems(before, after, place, 'output')).toEqual([]);
    expect(schemaProblems(before, after, '#/unrelated/response', 'output')).not.toEqual([]);
    expect(schemaProblems(after, before, place, 'output')).not.toEqual([]);
    expect(schemaProblems(before, { anyOf: after.anyOf.slice(1) }, place, 'output')).not.toEqual(
      [],
    );
    expect(
      schemaProblems(
        before,
        { anyOf: [...before.anyOf, { type: 'string', enum: ['unexpected'] }] },
        place,
        'output',
      ),
    ).not.toEqual([]);
    expect(
      schemaProblems(before, { anyOf: [...after.anyOf, { type: 'null' }] }, place, 'output'),
    ).not.toEqual([]);
    expect(schemaProblems(before, { ...after, minLength: 1 }, place, 'output')).not.toEqual([]);
  });

  it('holds the current document to the formatted generated replacement baseline', async () => {
    const [baselineRaw, currentRaw] = await Promise.all([
      readFile(BASELINE, 'utf8'),
      readFile(CURRENT, 'utf8'),
    ]);
    const baseline = JSON.parse(baselineRaw) as JsonObject;
    const current = JSON.parse(currentRaw) as JsonObject;

    // The compatibility baseline must match the session cookie used at runtime.
    expect(SESSION_COOKIE).toBe('__Host-valtally_session');
    expect(objectAt(baseline, 'components', 'securitySchemes', 'sessionCookie')['name']).toBe(
      SESSION_COOKIE,
    );
    expect(objectAt(current, 'components', 'securitySchemes', 'sessionCookie')['name']).toBe(
      SESSION_COOKIE,
    );
    expect(baselineRaw).toBe(`${JSON.stringify(baseline, null, 2)}\n`);
    expect(compatibilityProblems(baseline, current)).toEqual([]);
  });
});

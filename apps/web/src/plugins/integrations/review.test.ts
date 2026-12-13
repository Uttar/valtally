import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, it, vi } from 'vitest';
import { IntegrationReview, emptyReviewChoice, type ReviewRow } from './review.js';

vi.mock('../../build-info.js', () => ({ applicationBuild: 'synthetic' }));
vi.mock('react-intl', async (original) => {
  const actual = await original<typeof import('react-intl')>();
  return {
    ...actual,
    defineMessages: (messages: Record<string, { defaultMessage: string }>) =>
      Object.fromEntries(
        Object.entries(messages).map(([key, value]) => [
          key,
          { ...value, id: value.defaultMessage },
        ]),
      ),
  };
});
const row: ReviewRow = {
  id: 'pending',
  description: 'Receipt',
  reference: 'synthetic-pending-reference',
  date: '2026-11-04',
  amount: '12.000001 USDC',
  editable: true,
  selectByDefault: false,
  actions: ['skip'],
  status: 'mapping',
};
function render(rows: ReviewRow[], extra: Partial<Parameters<typeof IntegrationReview>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: 'en' },
      createElement(IntegrationReview, {
        spaceId: 'space',
        idPrefix: 'synthetic',
        rows,
        categories: [],
        choices: {},
        busy: false,
        ready: true,
        reviewed: false,
        compact: true,
        onChange: () => {},
        onReviewedChange: () => {},
        onClear: () => {},
        onConfirm: () => {},
        ...extra,
      }),
    ),
  );
}
it('defaults to pending records while retaining excluded records in the counted filter', () => {
  const html = render([
    row,
    {
      ...row,
      id: 'excluded',
      status: 'excluded',
      editable: false,
      reference: 'synthetic-excluded-reference',
    },
  ]);
  expect(html).toContain('synthetic-pending-reference');
  expect(html).not.toContain('synthetic-excluded-reference');
  expect(html).toContain('Excluded (1)');
  expect(html).toContain('12.000001 USDC');
  expect(html).toContain('<table');
});
it('retains hidden selections in the explicit financial summary', () => {
  const html = render([row, { ...row, id: 'hidden', reference: 'synthetic-hidden-reference' }], {
    visibleIds: ['pending'],
    choices: {
      pending: { ...emptyReviewChoice(), selected: true, kind: 'skip' },
      hidden: { ...emptyReviewChoice(), selected: true, kind: 'skip' },
    },
  });
  expect(html).not.toContain('synthetic-hidden-reference');
  expect(html).toContain('1 selected transaction is hidden');
  expect(html).toContain('0 to import, 0 to link, 2 to exclude.');
});
it('explains unavailable bulk selection without selecting blocked rows or requiring import consent for exclusions', () => {
  const html = render([row], {
    choices: { pending: { ...emptyReviewChoice(), selected: true, kind: 'skip' } },
  });
  expect(html).toContain('0 visible transactions can be selected together.');
  expect(html).toContain('individually selected for exclusion');
  expect(html).not.toContain('I checked the selected transactions');
  expect(html).toContain('Confirm selected transactions');
});

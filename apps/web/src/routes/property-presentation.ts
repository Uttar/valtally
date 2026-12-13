import { defineMessages, type IntlShape } from 'react-intl';
import type { ListPropertyObjects200 } from '../api/generated/valtally.js';

export const propertyMessages = defineMessages({
  partialValuation: {
    defaultMessage: 'Partial total. Rates or valuations are missing for {currencies}.',
    description: 'Partial property subtotal and the currencies with missing valuation data.',
  },
  title: {
    defaultMessage: 'Property',
    description: 'Overview card and workspace title for physical property.',
  },
  add: {
    defaultMessage: 'Add property object',
    description: 'Action to add a distinct object with an initial value.',
  },
  empty: {
    defaultMessage: 'No property recorded yet.',
    description: 'Empty property inventory and Overview card.',
  },
  all: { defaultMessage: 'All objects', description: 'Link to the complete property inventory.' },
  count: {
    defaultMessage: '{count, plural, one {# object} other {# objects}}',
    description: 'Number of property objects.',
  },
  byLatest: {
    defaultMessage: '{count, plural, one {# object} other {# objects}} · latest valuations',
    description: 'Count and valuation basis below the property subtotal.',
  },
  remaining: {
    defaultMessage: 'Remaining property',
    description: 'Combined overflow row in the Overview card.',
  },
  real_estate: { defaultMessage: 'Real estate', description: 'Built-in property type.' },
  transport: { defaultMessage: 'Transport', description: 'Built-in property type.' },
  precious_metals: { defaultMessage: 'Precious metals', description: 'Built-in property type.' },
  other: { defaultMessage: 'Other', description: 'Built-in property type.' },
  type: { defaultMessage: 'Property type', description: 'Property classification selector.' },
  custom: { defaultMessage: 'Custom type…', description: 'Choose a custom property type.' },
  customName: {
    defaultMessage: 'Type name',
    description: 'Free-text name for a custom property type.',
  },
  house: { defaultMessage: 'House', description: 'Property icon choice.' },
  building: { defaultMessage: 'Building', description: 'Property icon choice.' },
  car: { defaultMessage: 'Car', description: 'Property icon choice.' },
  sailboat: { defaultMessage: 'Sailboat', description: 'Property icon choice.' },
  gem: { defaultMessage: 'Gem', description: 'Property icon choice.' },
  coins: { defaultMessage: 'Coins', description: 'Property icon choice.' },
  watch: { defaultMessage: 'Watch', description: 'Property icon choice.' },
  box: { defaultMessage: 'Item', description: 'Property icon choice.' },
  icon: { defaultMessage: 'Object icon', description: 'Property object icon selector.' },
  name: { defaultMessage: 'Object name', description: 'Property object name field.' },
  estimate: {
    defaultMessage: 'Value in {currency}',
    description: "Property valuation input in the object's original currency.",
  },
  date: {
    defaultMessage: 'Valuation date',
    description: 'Effective date of a property valuation.',
  },
  history: { defaultMessage: 'Valuation history', description: 'Dated valuations of one object.' },
  update: { defaultMessage: 'Update valuation', description: 'Add or correct a dated valuation.' },
  save: { defaultMessage: 'Save valuation', description: 'Save a manual property valuation.' },
  create: {
    defaultMessage: 'Create object',
    description: 'Submit the new property object and its initial valuation.',
  },
  initialHint: {
    defaultMessage: 'The value is included in net worth from the valuation date.',
    description: 'Effect of recording the first property value.',
  },
  valuationHint: {
    defaultMessage:
      'A value for the same date replaces that day’s valuation. Other dates keep their values.',
    description: 'Semantics of inserting a dated property valuation.',
  },
  legacy: {
    defaultMessage:
      'Your net worth already includes balances from property accounts. Add only objects whose value is not recorded in those accounts.',
    description: 'Prevent duplicate counting for users with legacy property accounts.',
  },
  more: {
    defaultMessage: 'Show earlier valuations',
    description: 'Load the next page of older valuations.',
  },
  back: { defaultMessage: 'Back', description: 'Return to the preceding property inventory view.' },
  invalid: {
    defaultMessage: 'Enter a nonnegative value in the object’s currency.',
    description: 'Property valuation validation error.',
  },
  unavailable: {
    defaultMessage: 'The object’s currency is unavailable. Reload its details to continue.',
    description: 'Failed to load an original currency after the space currency changed.',
  },
  conflict: {
    defaultMessage:
      'The object or its currency changed. Reopen the form to use the current version.',
    description: 'Recover from an optimistic property write conflict.',
  },
  reload: {
    defaultMessage: 'Reopen form',
    description: 'Discard a stale property draft and reload.',
  },
  refreshOnly: {
    defaultMessage: 'The value was saved. Reload the property data to see it.',
    description: 'Only refresh reads after successful property command.',
  },
  saved: {
    defaultMessage: 'Property saved.',
    description: 'Announce a property change and completed refresh.',
  },
  noMatches: {
    defaultMessage: 'No objects in this type.',
    description: 'Property filter returned an empty list.',
  },
});
export type PropertyObject = ListPropertyObjects200['objects'][number];
export type PropertyIcon = PropertyObject['icon'];
export const propertyIcons = [
  'house',
  'building',
  'car',
  'sailboat',
  'gem',
  'coins',
  'watch',
  'box',
] as const;
export const presetIcons = {
  real_estate: 'house',
  transport: 'car',
  precious_metals: 'gem',
  other: 'box',
} as const;
export function presetCategory(value: string): value is keyof typeof presetIcons {
  return Object.hasOwn(presetIcons, value);
}
export const categoryLabel = (value: string, intl: IntlShape) =>
  presetCategory(value) ? intl.formatMessage(propertyMessages[value]) : value;

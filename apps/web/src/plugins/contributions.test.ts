import { expect, it } from 'vitest';
import type { ListAccountPlugins200PluginsItem as Plugin } from '../api/generated/valtally.js';
import { appLink, localApps, searchTerm, spacePath, suggestedComment } from './contributions.js';

const page: Plugin = {
  id: 'home',
  name: 'Custom',
  description: '',
  version: '1.0.0',
  source: 'local',
  enabled: true,
  available: true,
  requires_pro: false,
  access_reason: null,
  preference_version: 0,
  app_url: '/api/v1/plugins/home/app.js',
};

it('keeps SDK 1 pages opt-in for every embedded surface and separate from built-in views', () => {
  const widget: Plugin = { ...page, surfaces: ['overview', 'navigation'] };
  expect(appLink('home')).toBe('/?view=plugin&plugin=home');
  expect(localApps([page], 'page')).toEqual([page]);
  expect(localApps([page], 'overview')).toEqual([]);
  expect(localApps([widget], 'navigation')).toEqual([widget]);
  expect(localApps([widget], 'entry')).toEqual([]);
  const invalid: Plugin[] = [
    { ...widget, enabled: false },
    { ...widget, available: false },
    { ...widget, source: 'bundled' },
    { ...widget, app_url: null },
    { ...widget, app_url: 'https://other.invalid/app.js' },
  ];
  expect(localApps(invalid, 'page')).toEqual([]);
  expect(localApps(invalid, 'overview')).toEqual([]);
});

it('confines the bridge to the current space and bounds user actions', () => {
  const path = (value: string) => spacePath('https://host.invalid', 'current', value);
  expect(path('/plugins/example/status?limit=1')).toBe(
    '/api/v1/spaces/current/plugins/example/status?limit=1',
  );
  for (const escape of [
    '../other/overview',
    '%2e%2e/other/overview',
    'https://other.invalid/a',
    '///other.invalid/a',
    '/../auth',
    'plugins%2F..%2Fother',
  ])
    expect(() => path(escape)).toThrow('invalid_plugin_request');
  expect(searchTerm('  Rent ')).toBe('Rent');
  expect(() => searchTerm(' ')).toThrow('invalid_plugin_search');
  expect(() => searchTerm('a'.repeat(201))).toThrow('invalid_plugin_search');
  expect(suggestedComment('  ')).toBeNull();
  expect(suggestedComment(null)).toBeNull();
  expect(suggestedComment(' <b>example</b> ')).toBe('<b>example</b>');
  expect(() => suggestedComment('a'.repeat(2001))).toThrow('invalid_plugin_comment');
});

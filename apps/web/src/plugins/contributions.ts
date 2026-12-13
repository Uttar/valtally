import type {
  ListAccountPlugins200PluginsItem as Plugin,
  ListAccountPlugins200PluginsItemSurfacesItem as Surface,
} from '../api/generated/valtally.js';

export function localApps(plugins: readonly Plugin[], surface: Surface | 'page') {
  return plugins.filter(
    (plugin) =>
      plugin.source === 'local' &&
      plugin.enabled &&
      plugin.available &&
      plugin.app_url === `/api/v1/plugins/${plugin.id}/app.js` &&
      /^[a-z][a-z0-9-]{0,63}$/.test(plugin.id) &&
      (surface === 'page' || plugin.surfaces?.includes(surface)),
  );
}

export const appLink = (id: string) => `/?view=plugin&plugin=${encodeURIComponent(id)}`;

export function spacePath(origin: string, spaceId: string, path: string) {
  const base = `/api/v1/spaces/${encodeURIComponent(spaceId)}/`;
  const target = new URL(path.replace(/^\//, ''), origin + base);
  if (
    target.origin !== origin ||
    !target.pathname.startsWith(base) ||
    /%2f|%5c/i.test(target.pathname)
  )
    throw new Error('invalid_plugin_request');
  return target.pathname + target.search;
}

export function searchTerm(value: string) {
  if (typeof value !== 'string' || value.length > 200 || !value.trim())
    throw new Error('invalid_plugin_search');
  return value.trim();
}
export function suggestedComment(value: string | null) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 2000) throw new Error('invalid_plugin_comment');
  return value.trim() || null;
}

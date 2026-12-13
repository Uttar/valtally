import {
  pluginAvailability,
  type AccountPluginAccess,
  type PluginAccessService,
} from '../access/plugin-access.js';
import type { PluginPreference, PluginPreferencesService } from '../access/plugin-preferences.js';
import type { PluginManifest } from './sdk.js';

export function activation(
  manifest: PluginManifest,
  access: AccountPluginAccess,
  saved: Pick<PluginPreference, 'enabled'> | undefined,
) {
  const { available, requires_pro, access_reason } = pluginAvailability(
    manifest.id,
    access,
    manifest.defaultRequiresPro,
  );
  return {
    available,
    requires_pro,
    access_reason,
    enabled: available && (saved?.enabled ?? manifest.defaultEnabled),
  };
}

/** Always re-read both account sources. No cached authorization between jobs or requests. */
export async function readActivation(
  manifest: PluginManifest,
  actorId: string,
  access: PluginAccessService,
  preferences: PluginPreferencesService,
) {
  const current = await access.read(actorId);
  const preference = (await preferences.read(actorId)).get(manifest.id);
  return activation(manifest, current, preference);
}

import { useState, useRef } from 'react';
import {
  setAccountPlugin,
  type ListAccountPlugins200PluginsItem as Plugin,
} from '../api/generated/valtally.js';
import { usePlugins } from './provider.js';

export function usePluginSwitch() {
  const plugins = usePlugins();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);

  async function toggle(plugin: Plugin, enabled: boolean) {
    if (lock.current || !plugin.available) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      await setAccountPlugin(
        plugin.id,
        { enabled },
        { 'if-match': `"${plugin.preference_version}"` },
      );
      await plugins.refresh();
      setSaved(true);
    } catch (failure) {
      setError(failure);
      await plugins.refresh();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, saved, toggle };
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import { pluginLabel } from './bundled.js';
import { formatExactDecimal } from '../i18n/money.js';
import { valtallyFetch } from '../api/http.js';
import { refreshSpaceQueries } from '../api/space-cache.js';
import { localApps, searchTerm, spacePath, suggestedComment } from './contributions.js';
import { pluginMessages, usePlugins } from './provider.js';
import type { BrowserPlugin, Dispose, EntryDraft, PluginContext } from './sdk.js';
import styles from './slot.module.css';

type Placement = { spaceId: string } & (
  | { surface: 'page'; id: string }
  | { surface: 'overview' | 'journal'; openJournal: (search: string) => void }
  | { surface: 'accounts' }
  | { surface: 'entry'; draft: EntryDraft; accept: (text: string) => void }
);

export function PluginSlot(props: Placement) {
  const intl = useIntl();
  const inventory = usePlugins();
  const apps = localApps(inventory.plugins, props.surface);
  return apps.map((plugin) =>
    props.surface === 'page' && props.id !== plugin.id ? null : (
      <Mount
        key={JSON.stringify([
          inventory.actorId,
          props.spaceId,
          intl.locale,
          plugin.id,
          plugin.version,
          props.surface,
        ])}
        name={pluginLabel(plugin, intl).name}
        id={plugin.id}
        version={plugin.version}
        placement={props}
      />
    ),
  );
}

function Mount({
  name,
  id,
  version,
  placement,
}: {
  name: string;
  id: string;
  version: string;
  placement: Placement;
}) {
  const intl = useIntl();
  const { locale } = intl;
  const client = useQueryClient();
  const { surface, spaceId } = placement;
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const current = useRef(placement);
  const listeners = useRef(new Set<(draft: EntryDraft) => void>());
  const draft = placement.surface === 'entry' ? placement.draft : undefined;
  useLayoutEffect(() => {
    current.current = placement;
  });
  // Editing or refreshing inventory never re-executes a factory.
  useEffect(() => {
    const owner = current.current;
    if (owner.surface !== 'entry') return;
    for (const notify of listeners.current) notify(owner.draft);
  }, [draft?.mode, draft?.merchant, draft?.comment]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // A late mount or disposal can only touch its own detached subtree.
    const child = document.createElement('div');
    element.current!.append(child);
    let dispose: Dispose | undefined;
    const release = (cleanup: Dispose) => {
      try {
        void Promise.resolve(cleanup()).catch(() => undefined);
      } catch {
        /* isolate plugin disposal */
      }
    };
    const subscribers = listeners.current;
    const stop = () => {
      controller.abort();
      subscribers.clear();
      child.remove();
      if (dispose) release(dispose);
      dispose = undefined;
    };
    const fail = () => {
      if (signal.aborted) return;
      stop();
      setFailed(true);
    };
    setFailed(false);
    setSuggestion(null);
    const context: PluginContext = {
      surface,
      financialSpaceId: spaceId,
      locale,
      signal,
      formatDecimal: (quantity) => formatExactDecimal(quantity, locale),
      request(path, options) {
        signal.throwIfAborted();
        return valtallyFetch(spacePath(location.origin, spaceId, path), { ...options, signal });
      },
      refreshSpace() {
        signal.throwIfAborted();
        return refreshSpaceQueries(client, spaceId);
      },
      ...(surface === 'overview' || surface === 'journal'
        ? {
            openJournal(search: string) {
              signal.throwIfAborted();
              const owner = current.current;
              if ('openJournal' in owner) owner.openJournal(searchTerm(search));
            },
          }
        : {}),
      ...(surface === 'entry'
        ? {
            entry: {
              subscribe(callback: (item: EntryDraft) => void) {
                signal.throwIfAborted();
                const notify = (item: EntryDraft) => {
                  if (signal.aborted) return;
                  try {
                    callback(Object.freeze({ ...item }));
                  } catch {
                    fail();
                  }
                };
                subscribers.add(notify);
                const owner = current.current;
                if (owner.surface === 'entry') notify(owner.draft);
                return () => {
                  subscribers.delete(notify);
                };
              },
              suggestComment(value: string | null) {
                signal.throwIfAborted();
                setSuggestion(suggestedComment(value));
              },
            },
          }
        : {}),
    };
    // Import only the canonical operator-installed bundle. Retry bypasses a cached import failure.
    const url = `/api/v1/plugins/${encodeURIComponent(id)}/app.js?v=${encodeURIComponent(version)}&retry=${attempt}`;
    void (async () => {
      const module = (await import(/* @vite-ignore */ url)) as BrowserPlugin;
      if (signal.aborted) return;
      const cleanup = await module.mount(child, context);
      if (typeof cleanup !== 'function') throw new Error('invalid_plugin_mount');
      if (signal.aborted) release(cleanup);
      else dispose = cleanup;
    })().catch(fail);
    return stop;
  }, [id, version, spaceId, locale, surface, client, attempt]);
  return (
    <section aria-label={name} className={styles['slot']} data-plugin-surface={surface}>
      {failed ? (
        <div role="alert">
          <bdi>{name}</bdi> {intl.formatMessage(pluginMessages.failed)}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            {intl.formatMessage(pluginMessages.retry)}
          </button>
        </div>
      ) : null}
      <div ref={element} />
      {!failed && placement.surface === 'entry' && suggestion && !placement.draft.comment ? (
        <button type="button" onClick={() => placement.accept(suggestion)}>
          {intl.formatMessage(pluginMessages.useComment, { comment: <bdi>{suggestion}</bdi> })}
        </button>
      ) : null}
    </section>
  );
}

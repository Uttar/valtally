import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import {
  getGetPreferencesQueryKey,
  getUpdatePreferencesMutationOptions,
  useGetPreferences,
  useUpdatePreferences,
} from '../api/generated/valtally.js';
import { useSession, problemCodeOf } from '../auth/session.js';
import { readDeviceAppearance, rememberDeviceAppearance } from './device.js';
import {
  builtInLayout,
  builtInTheme,
  layouts,
  themes,
  resolveAppearance,
  resolveMode,
  type Appearance,
} from './definitions.js';
const preferenceWrites = { mutationKey: getUpdatePreferencesMutationOptions().mutationKey! };

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => globalThis.matchMedia?.(query).matches ?? false);
  useLayoutEffect(() => {
    const media = globalThis.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}
const Context = createContext<{
  preferences: Appearance;
  mode: 'light' | 'dark';
  setPreferences: (value: Appearance) => void;
  layout: typeof builtInLayout;
  mobile: boolean;
  disabled: boolean;
  saving: boolean;
  saved: boolean;
  failure: string | undefined;
}>({
  preferences: resolveAppearance(null),
  mode: 'light',
  setPreferences: (): void => undefined,
  layout: builtInLayout,
  mobile: false,
  disabled: false,
  saving: false,
  saved: false,
  failure: undefined,
});
export function AppearanceProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const [devicePreferences, setState] = useState(readDeviceAppearance);
  const session = useSession();
  const actorId = session.data?.data.authenticated ? session.data.data.user?.id : undefined;
  const authenticated = actorId !== undefined;
  const activeActor = useRef(actorId);
  activeActor.current = actorId;
  const queryClient = useQueryClient();
  const account = useGetPreferences({
    query: { enabled: authenticated, refetchOnWindowFocus: true },
  });
  const update = useUpdatePreferences();
  const pendingWrites = useIsMutating(preferenceWrites);
  const writing = useRef(false);
  const stored = authenticated && account.data?.status === 200 ? account.data : undefined;
  const tag = stored?.headers.get('etag');
  const ready = stored !== undefined && tag != null && !account.isFetching && !account.isError;
  const accountAppearance = stored?.data.appearance;
  const preferences = accountAppearance ? resolveAppearance(accountAppearance) : devicePreferences;
  useLayoutEffect(() => {
    if (accountAppearance) {
      const safe = resolveAppearance(accountAppearance);
      setState(safe);
      rememberDeviceAppearance(safe);
    }
  }, [accountAppearance]);
  const disabled = session.isPending || (authenticated && (!ready || pendingWrites > 0));
  // The adjacent locale control reports failures of the shared preferences read.
  // Keep this region specific to appearance writes, avoiding duplicate alerts.
  const failure = update.isError ? problemCodeOf(update.error) : undefined;
  const dark = useMedia('(prefers-color-scheme: dark)');
  const mobile = useMedia('(max-width: 1023px)');
  const mode = resolveMode(preferences.mode, dark);
  const theme = themes.find((item) => item.id === preferences.theme) ?? builtInTheme;
  const layout = layouts.find((item) => item.id === preferences.layout) ?? builtInLayout;
  const setPreferences = (value: Appearance): void => {
    if (
      disabled ||
      writing.current ||
      (authenticated && queryClient.isMutating(preferenceWrites) > 0)
    )
      return;
    const safe = resolveAppearance(value);
    if (authenticated) {
      if (!stored || !tag) return;
      writing.current = true;
      update.mutate(
        {
          data: {
            ui_locale: stored.data.ui_locale,
            appearance: {
              mode: safe.mode,
              theme: safe.theme === 'indigo' ? 'indigo' : 'leaf',
              layout: safe.layout === 'summary-first' ? 'summary-first' : 'journal',
            },
          },
          headers: { 'if-match': tag },
        },
        {
          onSuccess: (updated) => {
            if (activeActor.current === actorId && updated.status === 200)
              queryClient.setQueryData(getGetPreferencesQueryKey(), updated);
          },
          onSettled: () => {
            if (activeActor.current !== actorId) {
              writing.current = false;
              return;
            }
            void queryClient
              .invalidateQueries({ queryKey: getGetPreferencesQueryKey() })
              .finally(() => {
                writing.current = false;
              });
          },
        },
      );
      return;
    }
    setState(safe);
    rememberDeviceAppearance(safe);
  };
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset['appearance'] = mode;
    root.dataset['theme'] = theme.id;
    root.dataset['layout'] = layout.id;
    document
      .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.setAttribute('content', theme[mode].surface);
    for (const [key, value] of Object.entries(theme[mode]))
      root.style.setProperty('--' + key, value);
    root.style.setProperty('--radius', theme.radius + 'px');
    root.style.setProperty('--space', theme.spacing + 'px');
    root.style.setProperty(
      '--shadow',
      theme.shadow === 'soft'
        ? mode === 'dark'
          ? 'var(--vt-shadow-panel)'
          : '0 1px 2px #0b254508, 0 4px 14px #0b25450a'
        : 'none',
    );
  }, [mode, theme, layout]);
  return (
    <Context.Provider
      value={{
        preferences,
        mode,
        setPreferences,
        layout,
        mobile,
        disabled,
        saving: update.isPending,
        saved: authenticated && update.isSuccess,
        failure,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useAppearance() {
  return useContext(Context);
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useBlocker } from 'react-router';

const NavigationGuard = createContext<(() => () => void) | undefined>(undefined);

/** One router blocker combines pending writes in nested drawers and management editors. */
export function NavigationGuardProvider({ children }: { readonly children: ReactNode }) {
  const [guards, setGuards] = useState(0);
  const activeGuards = useRef(0);
  const register = useCallback(() => {
    setGuards(++activeGuards.current);
    return () => setGuards(--activeGuards.current);
  }, []);
  const blocked = guards > 0;
  // React Router registers its predicate in an effect; read the live count so
  // registration and release never wait for that predicate to be replaced.
  const shouldBlock = useCallback(() => activeGuards.current > 0, []);
  const blocker = useBlocker(shouldBlock);
  useEffect(() => {
    if (blocker.state === 'blocked') blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!blocked) return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (activeGuards.current > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [blocked]);
  return <NavigationGuard.Provider value={register}>{children}</NavigationGuard.Provider>;
}

export function useNavigationGuard(blocked: boolean) {
  const register = useContext(NavigationGuard);
  useEffect(() => {
    if (!blocked) return;
    if (!register) throw new Error('navigation guard provider missing');
    return register();
  }, [blocked, register]);
}

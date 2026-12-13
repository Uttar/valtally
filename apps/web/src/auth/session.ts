import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { ApiProblem, rememberCsrfToken } from '../api/http.js';
import { getGetSessionQueryKey, useGetSession } from '../api/generated/valtally.js';

/**
 * The session state the whole interface reads. It is one query, so the shell, the
 * routes, and every mutation agree on who is signed in without passing it around.
 */
export function useSession() {
  const query = useGetSession({
    query: {
      retry: (count, error) => count === 0 && problemCodeOf(error) === 'credential_confusion',
    },
  });
  const csrfToken = query.data?.data.csrf_token;

  useEffect(() => {
    if (csrfToken !== undefined) {
      rememberCsrfToken(csrfToken);
    }
  }, [csrfToken]);

  return query;
}

export function useDemoReadOnly(): boolean {
  return useSession().data?.data.read_only === true;
}

/** Forces the next read of the session state to come from the server. */
export function useSessionRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: getGetSessionQueryKey() });
  };
}

export function problemCodeOf(error: unknown): string {
  return error instanceof ApiProblem ? error.code : 'unexpected';
}

/** The submitted fields the server rejected, as plain field names. */
export function rejectedFields(error: unknown): readonly string[] {
  return error instanceof ApiProblem
    ? error.issues.map((issue) => issue.pointer.replace(/^\//, ''))
    : [];
}

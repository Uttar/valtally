import { listSpaces } from '../api/generated/valtally.js';

// Archived memberships count toward pagination but do not appear in the returned choices.
export async function readMembershipPage({ signal }: { signal: AbortSignal }) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const seen = new Set<string>();
  let page = await listSpaces({ limit: '100' }, { signal: bounded });
  while (page.status === 200 && !page.data.spaces.length && page.data.next_cursor) {
    const cursor = page.data.next_cursor;
    if (seen.has(cursor)) throw new Error('membership pagination repeated');
    seen.add(cursor);
    page = await listSpaces({ limit: '100', cursor }, { signal: bounded });
  }
  return page;
}

let currentSelection: { actorId: string; spaceId: string } | undefined;

export function forgetSpaceSelection(actorId?: string) {
  currentSelection = undefined;
  if (actorId) {
    try {
      globalThis.sessionStorage.removeItem(`valtally.space.${actorId}`);
    } catch {
      // A blocked storage surface has no available selection to clear.
    }
  }
}

export function selectedSpace(actorId: string): string | null {
  if (currentSelection?.actorId === actorId) return currentSelection.spaceId;
  try {
    return globalThis.sessionStorage.getItem(`valtally.space.${actorId}`);
  } catch {
    return null;
  }
}

export function rememberSpace(actorId: string, spaceId: string) {
  currentSelection = { actorId, spaceId };
  try {
    globalThis.sessionStorage.setItem(`valtally.space.${actorId}`, spaceId);
  } catch {
    // The current tab still remembers this selection across client-side navigation.
  }
}

export function openSpace(actorId: string, spaceId: string) {
  rememberSpace(actorId, spaceId);
  // Full navigation discards all drafts and cached detail state from the previous space.
  globalThis.location.assign(`/?space=${encodeURIComponent(spaceId)}`);
}

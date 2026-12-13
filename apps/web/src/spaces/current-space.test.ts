import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import {
  getGetSessionQueryKey,
  getGetSpaceQueryKey,
  getListSpacesQueryKey,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { useCurrentSpace } from './current-space.js';
import { forgetSpaceSelection, readMembershipPage, rememberSpace } from './selection.js';

const actor = 'synthetic';
const selected = '22222222-2222-4222-8222-222222222222';
const other = '11111111-1111-4111-8111-111111111111';
afterEach(() => forgetSpaceSelection(actor));

function fixture() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(getGetSessionQueryKey(), { status: 200, data: { user: { id: actor } } });
  client.setQueryData(getListSpacesQueryKey({ limit: '100' }), {
    status: 200,
    data: { spaces: [{ id: other, name: 'Other space' }], next_cursor: other },
  });
  for (const id of [other, selected])
    client.setQueryData(getGetSpaceQueryKey(id), {
      status: 200,
      data: { id },
      headers: new Headers({ etag: '"v1"' }),
    });
  function Probe() {
    const current = useCurrentSpace(true);
    return current.state === 'ready' ? current.space.id : current.state;
  }
  const render = (url: string) =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, { initialEntries: [url] }, createElement(Probe)),
      ),
    );
  return { client, render };
}

it('uses the authoritative detail for a selected membership beyond the listed page', () => {
  const { client, render } = fixture();
  try {
    expect(render('/?space=' + selected)).toBe(selected);
    rememberSpace(actor, selected);
    expect(render('/')).toBe(selected);
  } finally {
    client.clear();
  }
});

it('requires deliberate recovery after a denied refetch even when cached detail is retained', async () => {
  const { client, render } = fixture();
  try {
    rememberSpace(actor, selected);
    await expect(
      client.fetchQuery({
        queryKey: getGetSpaceQueryKey(selected),
        queryFn: () => {
          throw new ApiProblem(404, 'not_found', '', []);
        },
      }),
    ).rejects.toThrow();
    expect(render('/')).toBe('unavailable');
    forgetSpaceSelection(actor);
    expect(render('/')).toBe(other);
    expect(render('/?space=invalid')).toBe('unavailable');
  } finally {
    client.clear();
  }
});

it('honors a complete list that removed the selection even if its cached detail still succeeds', () => {
  const { client, render } = fixture();
  try {
    rememberSpace(actor, selected);
    expect(render('/')).toBe(selected);
    client.setQueryData(getListSpacesQueryKey({ limit: '100' }), {
      status: 200,
      data: { spaces: [{ id: other, name: 'Other space' }], next_cursor: null },
    });
    expect(render('/')).toBe('unavailable');
    expect(render('/?space=' + selected)).toBe('unavailable');
  } finally {
    client.clear();
  }
});

it('finds a usable membership after an empty page of archived memberships', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ spaces: [], next_cursor: other }))
    .mockResolvedValueOnce(Response.json({ spaces: [{ id: selected }], next_cursor: null }));
  try {
    const result = await readMembershipPage({ signal: new AbortController().signal });
    expect(result.data).toEqual({ spaces: [{ id: selected }], next_cursor: null });
    const input = request.mock.calls[1]?.[0];
    expect(input instanceof Request ? input.url : input?.toString()).toContain('cursor=' + other);
  } finally {
    request.mockRestore();
  }
});

it('rejects a repeated membership cursor without reporting an empty list', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => Promise.resolve(Response.json({ spaces: [], next_cursor: other })));
  try {
    await expect(readMembershipPage({ signal: new AbortController().signal })).rejects.toThrow(
      'membership pagination repeated',
    );
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    request.mockRestore();
  }
});

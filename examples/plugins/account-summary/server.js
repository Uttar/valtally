/** A local report uses a bound owner service, never direct domain-table access. */
export default function setup(api) {
  api.http.get('/summary', async (request, reply) => {
    const result = await api.finance.overview(request);
    return result ?? reply.code(404).send({ code: 'not_found' });
  });
}

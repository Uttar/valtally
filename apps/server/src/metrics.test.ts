import { describe, it, expect } from 'vitest';
import { createMetrics, loadManagementConfig, startManagement } from './metrics.js';

describe('private management metrics', () => {
  it('is disabled by default and rejects listener collisions', () => {
    expect(loadManagementConfig({}, 8080)).toBeUndefined();
    expect(() =>
      loadManagementConfig(
        { VALTALLY_METRICS_ENABLED: 'true', VALTALLY_METRICS_PORT: '8080' },
        8080,
      ),
    ).toThrow();
    expect(loadManagementConfig({ VALTALLY_METRICS_ENABLED: 'true' }, 8080)).toEqual({
      host: '127.0.0.1',
      port: 9464,
    });
  });
  it('normalizes unknown routes/tools and exports histogram counts without identifiers', () => {
    const metrics = createMetrics();
    metrics.route('/api/v1/spaces/:space_id/journal');
    metrics.tools(['valtally_listJournal']);
    metrics.request('GET', '/private-human-id', 'http', 200, 0.025);
    metrics.request('GET', '/api/v1/spaces/:space_id/journal', 'mcp_internal', 500, 0.08);
    metrics.tool('secret-token', 'tool_error', 0.05);
    const source = metrics.render();
    expect(source).not.toContain('private-human-id');
    expect(source).not.toContain('secret-token');
    expect(source).toContain('route="unmatched"');
    expect(source).toContain('channel="mcp_internal"');
    expect(source).toContain('tool="unknown"');
    expect(source).toContain('_bucket{');
    expect(source).toContain('le="+Inf"');
    metrics.close();
  });
  it('serves only the private metrics endpoint and closes cleanly', async () => {
    const metrics = createMetrics();
    const listener = await startManagement({ host: '127.0.0.1', port: 0 }, metrics);
    try {
      expect((await fetch(listener.origin + '/metrics')).status).toBe(200);
      expect((await fetch(listener.origin + '/api/v1/spaces')).status).toBe(404);
    } finally {
      await listener.close();
      metrics.close();
    }
  });
});

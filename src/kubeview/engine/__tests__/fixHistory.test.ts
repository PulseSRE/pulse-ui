// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  fetchFixHistory,
  fetchActionDetail,
  requestRollback,
  actionCategoryLabel,
  verificationStatusLabel,
} from '../fixHistory';

const mockAction = {
  id: 'a1',
  findingId: 'f1',
  timestamp: 1000,
  category: 'memory',
  tool: 'scale_deployment',
  input: { replicas: 3 },
  status: 'completed',
  beforeState: '1 replica',
  afterState: '3 replicas',
  reasoning: 'OOM risk detected',
  durationMs: 500,
  rollbackAvailable: true,
  resources: [{ kind: 'Deployment', name: 'web', namespace: 'default' }],
};

describe('fixHistory', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('fetchFixHistory', () => {
    it('fetches with no params', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve({
              actions: [mockAction],
              total: 1,
              page: 1,
              pageSize: 20,
            }),
        }),
      );

      const result = await fetchFixHistory();
      expect((fetch as any).mock.calls[0][0]).toBe('/api/agent/fix-history');
      expect(result.actions).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('builds query string from filters', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve({ actions: [], total: 0, page: 2, pageSize: 20 }),
        }),
      );

      await fetchFixHistory({
        page: 2,
        filters: { category: 'memory', status: 'completed', search: 'oom' },
      });

      const url = (fetch as any).mock.calls[0][0] as string;
      expect(url).toContain('page=2');
      expect(url).toContain('category=memory');
      expect(url).toContain('status=completed');
      expect(url).toContain('search=oom');
    });

    it('includes since filter', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve({ actions: [], total: 0, page: 1, pageSize: 20 }),
        }),
      );

      await fetchFixHistory({ filters: { since: 1700000000 } });
      const url = (fetch as any).mock.calls[0][0] as string;
      expect(url).toContain('since=1700000000');
    });

    it('throws on non-ok response', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
        }),
      );

      await expect(fetchFixHistory()).rejects.toThrow(
        'Failed to fetch fix history: 500 Internal Server Error',
      );
    });
  });

  describe('fetchActionDetail', () => {
    it('fetches action by id', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockAction),
        }),
      );

      const result = await fetchActionDetail('a1');
      expect((fetch as any).mock.calls[0][0]).toBe('/api/agent/fix-history/a1');
      expect(result.id).toBe('a1');
    });

    it('encodes id in URL', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockAction),
        }),
      );

      await fetchActionDetail('a/b');
      expect((fetch as any).mock.calls[0][0]).toBe('/api/agent/fix-history/a%2Fb');
    });

    it('throws on non-ok response', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          statusText: 'Not Found',
        }),
      );

      await expect(fetchActionDetail('x')).rejects.toThrow(
        'Failed to fetch action detail: 404 Not Found',
      );
    });
  });

  describe('requestRollback', () => {
    it('sends POST to rollback endpoint', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true }),
      );

      await requestRollback('a1');
      expect(fetch).toHaveBeenCalledWith(
        '/api/agent/fix-history/a1/rollback',
        { method: 'POST' },
      );
    });

    it('throws on non-ok response', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          statusText: 'Conflict',
        }),
      );

      await expect(requestRollback('a1')).rejects.toThrow(
        'Failed to request rollback: 409 Conflict',
      );
    });

    it('surfaces the agent error message from the response body', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          json: () =>
            Promise.resolve({ error: 'No rollback strategy for delete_pod actions' }),
        }),
      );

      await expect(requestRollback('a1')).rejects.toThrow(
        'No rollback strategy for delete_pod actions',
      );
    });
  });

  describe('actionCategoryLabel', () => {
    it('labels chat_action as user-initiated', () => {
      expect(actionCategoryLabel('chat_action')).toBe('User-initiated');
    });

    it('passes scanner categories through unchanged', () => {
      expect(actionCategoryLabel('crashloop')).toBe('crashloop');
      expect(actionCategoryLabel('image_pull')).toBe('image_pull');
    });
  });

  describe('verificationStatusLabel', () => {
    it('spells out the recurrence arc instead of the raw token', () => {
      expect(verificationStatusLabel('verified_then_recurred')).toBe('verified, then recurred');
    });

    it('passes every other status through unchanged', () => {
      expect(verificationStatusLabel('verified')).toBe('verified');
      expect(verificationStatusLabel('still_failing')).toBe('still_failing');
      expect(verificationStatusLabel('unverifiable')).toBe('unverifiable');
    });
  });

  it('sends finding_id when filtering to one finding', async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ actions: [], total: 0, page: 1, pageSize: 20 }) });
    vi.stubGlobal('fetch', f);
    await fetchFixHistory({ filters: { findingId: 'f-1' } });
    expect(String(f.mock.calls[0][0])).toContain('finding_id=f-1');
  });
});

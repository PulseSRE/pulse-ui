// @vitest-environment jsdom
/** Home "PVs over 85% used" rows open the PVC itself, or Storage when the series has no claim. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('react-router-dom', async () => ({ ...(await vi.importActual<object>('react-router-dom')), useNavigate: () => vi.fn() }));
vi.mock('../../../store/uiStore', () => ({
  useUIStore: (selector: (s: unknown) => unknown) => selector({ selectedNamespace: '*', addTab: vi.fn(), setConnectionStatus: vi.fn(), addToast: vi.fn() }),
}));
vi.mock('../../../hooks/useK8sListWatch', () => ({ useK8sListWatch: () => ({ data: [], isLoading: false }) }));
vi.mock('../../../hooks/useNavigateTab', () => ({ useNavigateTab: () => vi.fn() }));
vi.mock('../../../engine/query', () => ({ k8sGet: vi.fn().mockResolvedValue({}), k8sList: vi.fn().mockResolvedValue([]), k8sPatch: vi.fn() }));
vi.mock('../../../components/metrics/prometheus', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  queryInstant: vi.fn(async (q: string) => (q.startsWith('kubelet_volume_stats_used_bytes')
    ? [{ metric: { namespace: 'payments', persistentvolumeclaim: 'data-pg-0' }, value: 91 }, { metric: { namespace: 'shop' }, value: 88 }]
    : [])),
  queryRange: vi.fn().mockResolvedValue([]),
  getTimeRange: vi.fn().mockReturnValue([0, 1]),
}));
vi.mock('../../../components/metrics/Sparkline', () => ({ MetricCard: ({ title }: { title: string }) => <div>{title}</div>, Sparkline: () => <div /> }));

import { ReportTab } from '../ReportTab';

afterEach(() => cleanup());

describe('ReportTab PVs over 85%', () => {
  it('a row with a claim opens that PVC; one without opens Storage', async () => {
    const go = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><MemoryRouter>
      <ReportTab nodes={[]} allPods={[]} deployments={[]} pvcs={[]} operators={[]} go={go} />
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click((await screen.findByText('data-pg-0')).closest('button')!);
    expect(go).toHaveBeenLastCalledWith('/r/v1~persistentvolumeclaims/payments/data-pg-0', 'data-pg-0');
    fireEvent.click(screen.getByText('shop').closest('button')!);
    expect(go).toHaveBeenLastCalledWith('/storage', 'Storage');
  });
});

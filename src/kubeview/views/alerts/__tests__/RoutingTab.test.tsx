// @vitest-environment jsdom
/** Alerts › Routing: tree, receivers with credentials masked, the label check, and a failed read. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

let status: unknown = null;
vi.mock('../../../engine/silences', () => ({
  readAlertmanager: async () => {
    if (status instanceof Error) throw status;
    return status;
  },
}));

const { RoutingTab } = await import('../RoutingTab');

const CONFIG = `
route:
  receiver: default
  routes:
    - matchers: ['severity="critical"']
      receiver: pager
      continue: true
    - matchers: ['namespace=~"payments.*"']
      receiver: payments-slack
receivers:
  - name: default
  - name: pager
    pagerduty_configs:
      - routing_key: <secret>
  - name: payments-slack
    slack_configs:
      - api_url: https://hooks.slack.com/services/T0/B0/SECRETPATH
        channel: '#payments'
`;

const renderTab = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RoutingTab /></QueryClientProvider>);
afterEach(() => { cleanup(); status = null; });

describe('Routing tab', () => {
  it('shows the tree and receivers without any credential or webhook path', async () => {
    status = { config: { original: CONFIG } };
    renderTab();
    expect(await screen.findByRole('list', { name: 'Route tree' })).toBeTruthy();
    expect(screen.getByText('severity=critical')).toBeTruthy();
    expect(screen.getByText('continue')).toBeTruthy();
    expect(screen.getByText(/slack · https:\/\/hooks\.slack\.com\/… · channel #payments/)).toBeTruthy();
    expect(screen.getByText(/No integrations: alerts sent here notify nobody/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/SECRETPATH|T0\/B0/);
  });

  it('says which receivers an alert reaches and highlights the routes', async () => {
    status = { config: { original: CONFIG } };
    renderTab();
    fireEvent.change(await screen.findByLabelText(/Labels, as name=value/), { target: { value: 'severity=critical, namespace=payments-api' } });
    expect(screen.getByRole('status').textContent).toMatch(/Goes to pager and payments-slack/);
    expect(document.querySelector('[data-route="0"]')!.getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('[data-route="1"]')!.getAttribute('aria-current')).toBe('true');
  });

  it('an alert nothing matches goes to a receiver with no integrations, and it says so', async () => {
    status = { config: { original: CONFIG } };
    renderTab();
    fireEvent.change(await screen.findByLabelText(/Labels, as name=value/), { target: { value: 'severity=info' } });
    expect(screen.getByRole('status').textContent).toMatch(/Goes to default — a receiver with no integrations, so nobody is notified/);
  });

  it('a failed read is an error, never an empty tree', async () => {
    status = new Error('Alertmanager returned 403: forbidden');
    renderTab();
    expect(await screen.findByText('The routing configuration could not be read from Alertmanager')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Route tree' })).toBeNull();
  });
});

// @vitest-environment jsdom
/**
 * The Route page's reachability card: each hop as the user sees it, a read
 * the user cannot make shown as "Could not check" (never Pass), and the
 * Service targetPort fix sent as a dry run, then the same JSON Patch.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { KindSections } from '../KindSections';
import { installFetch, setAllow, respond, writes, json, renderWithProviders } from '../../../components/workloads/__tests__/actionHarness';
import type { K8sResource } from '../../../engine/renderers';

const go = vi.fn();
const route = {
  apiVersion: 'route.openshift.io/v1', kind: 'Route',
  metadata: { name: 'storefront', namespace: 'shop', uid: 'r1', resourceVersion: '7' },
  spec: { host: 'storefront.apps.example', to: { kind: 'Service', name: 'storefront' }, port: { targetPort: 'http' }, tls: { termination: 'edge', insecureEdgeTerminationPolicy: 'Redirect' } },
  status: { ingress: [{ routerName: 'default', conditions: [{ type: 'Admitted', status: 'True' }] }] },
} as unknown as K8sResource;

let podPort = { name: 'https', containerPort: 8443 };
let routerPods403 = false;

beforeEach(() => {
  installFetch();
  podPort = { name: 'https', containerPort: 8443 };
  routerPods403 = false;
  setAllow({ 'patch/services': true });
  respond((c) => {
    if (c.method === 'GET' && c.path === '/api/v1/namespaces/shop/services/storefront') {
      return json({ metadata: { name: 'storefront', namespace: 'shop', resourceVersion: '11' }, spec: { selector: { app: 'storefront' }, ports: [{ name: 'http', port: 80, targetPort: 8080 }] } });
    }
    if (c.method === 'GET' && c.path.startsWith('/apis/discovery.k8s.io/v1/namespaces/shop/endpointslices')) {
      return json({ kind: 'EndpointSliceList', apiVersion: 'discovery.k8s.io/v1', items: [{ metadata: { name: 's' }, endpoints: [{ conditions: { ready: true } }, { conditions: { ready: true } }] }] });
    }
    if (c.method === 'GET' && c.path.startsWith('/api/v1/namespaces/shop/pods?labelSelector=app%3Dstorefront')) {
      return json({ kind: 'PodList', apiVersion: 'v1', items: [{ metadata: { name: 'web-1' }, spec: { containers: [{ name: 'web', ports: [podPort] }] } }] });
    }
    if (c.method === 'GET' && c.path.startsWith('/apis/operator.openshift.io/v1/namespaces/openshift-ingress-operator/ingresscontrollers')) {
      return json({ kind: 'IngressControllerList', apiVersion: 'operator.openshift.io/v1', items: [{ metadata: { name: 'default' }, status: { conditions: [{ type: 'Available', status: 'True' }] } }] });
    }
    if (c.method === 'GET' && c.path.startsWith('/api/v1/namespaces/openshift-ingress/pods')) {
      if (routerPods403) return json({ kind: 'Status', status: 'Failure', reason: 'Forbidden', code: 403, message: 'forbidden' }, 403);
      return json({ kind: 'PodList', apiVersion: 'v1', items: [1, 2].map((i) => ({
        metadata: { name: `router-${i}`, labels: { 'ingresscontroller.operator.openshift.io/deployment-ingresscontroller': 'default' } },
        status: { conditions: [{ type: 'Ready', status: 'True' }] },
      })) });
    }
    return undefined;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); go.mockReset(); });

describe('Route reachability', () => {
  it('names the hop where the request stops', async () => {
    renderWithProviders(<KindSections resource={route} go={go} />);
    expect(await screen.findByText(/Breaks at pods:/)).toBeTruthy();
    const hops = screen.getByRole('list', { name: 'Reachability hops' });
    expect(within(hops).getByText(/2\/2 router pods ready/)).toBeTruthy();
    expect(within(hops).getByText(/declare 8443 \(https\)/)).toBeTruthy();
    // DNS is never claimed as passing.
    expect(within(hops).getAllByText('Could not check').length).toBeGreaterThanOrEqual(1);
  });

  it('a 403 on router pods is "Could not check", not Pass', async () => {
    routerPods403 = true;
    podPort = { name: 'http', containerPort: 8080 };
    renderWithProviders(<KindSections resource={route} go={go} />);
    const hops = await screen.findByRole('list', { name: 'Reachability hops' });
    expect(within(hops).getByText(/Could not check router pods: your user cannot read this/)).toBeTruthy();
  });

  it('applies the targetPort fix as a dry run, then the same guarded JSON Patch', async () => {
    renderWithProviders(<KindSections resource={route} go={go} />);
    const apply = await screen.findByRole('button', { name: 'Review and apply' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change targetPort' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    const patch = [
      { op: 'test', path: '/metadata/resourceVersion', value: '11' },
      { op: 'test', path: '/spec/ports/0/targetPort', value: 8080 },
      { op: 'replace', path: '/spec/ports/0/targetPort', value: 'https' },
    ];
    expect(writes()[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/namespaces/shop/services/storefront?dryRun=All', contentType: 'application/json-patch+json', body: patch });
    expect(writes()[1]).toMatchObject({ method: 'PATCH', path: '/api/v1/namespaces/shop/services/storefront', body: patch });
  });

  it('shows TLS termination and that the default certificate is used', async () => {
    renderWithProviders(<KindSections resource={route} go={go} />);
    expect(await screen.findByText(/edge · insecure redirect/)).toBeTruthy();
    expect(screen.getByText(/router's default certificate/)).toBeTruthy();
  });
});

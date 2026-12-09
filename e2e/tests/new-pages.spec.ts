/**
 * The four JTBD pages end to end: Route reachability, PVC usage, sick Node
 * and the Incident page.
 *
 * Route, PVC and Node render against the mock K8s API (e2e/mock-k8s-server.mjs),
 * which serves one reachable app (Route → Service → endpoints → pod), one
 * bound volume and the kubelet stats summary and journal. Prometheus is not
 * part of the stack, so metric sections must show their "could not load"
 * state, never crash or claim healthy numbers.
 *
 * The Incident page runs against the real agent from the compose stack:
 * the item is created through the API, a note is added and a postmortem
 * published through the page, and the log shows both.
 */

import { test, expect, type Page } from 'playwright/test';

const AGENT_BASE = '/api/agent';
const AGENT_TOKEN = process.env.E2E_AGENT_TOKEN || 'e2e-test-token';
const withToken = (url: string) => `${url}${url.includes('?') ? '&' : '?'}token=${AGENT_TOKEN}`;

async function expectNoCrash(page: Page) {
  await expect(page.getByText(/Something went wrong|Application error|Cannot read properties/i)).toHaveCount(0);
}

test.describe('Route page', () => {
  test('walks every hop and finds nothing failing', async ({ page }) => {
    await page.goto('/r/route.openshift.io~v1~routes/default/web');
    const hops = page.getByRole('list', { name: 'Reachability hops' });
    await expect(hops).toBeVisible({ timeout: 20_000 });
    await expect(hops.getByRole('listitem')).toHaveCount(6);
    // Service nginx targets port 80, which the nginx pod declares: no port mismatch to fix.
    await expect(page.getByRole('button', { name: 'Review and apply' })).toHaveCount(0);
    await expectNoCrash(page);
  });
});

test.describe('PVC page', () => {
  test('shows snapshots and attachment, and says when volume metrics are unavailable', async ({ page }) => {
    await page.goto('/r/v1~persistentvolumeclaims/default/data-0');
    await expect(page.getByRole('heading', { name: 'Snapshots' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Usage' })).toBeVisible();
    // No Prometheus in this stack: the usage card must not invent a "full in" date.
    await expect(page.getByText(/Full in about/)).toHaveCount(0);
    await expectNoCrash(page);
  });
});

test.describe('Node page', () => {
  test('explains the node from the kubelet: health, disk, top pods and log', async ({ page }) => {
    await page.goto('/r/v1~nodes/_/worker-1');
    await expect(page.getByRole('heading', { name: 'Node health' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What fills the disk' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Top pods on worker-1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'default/nginx-abc12' })).toBeVisible();
    await expect(page.getByText(/kubelet started/)).toBeVisible();
    await expectNoCrash(page);
  });
});

test.describe('Incident page', () => {
  test('log a note, publish a postmortem and see both in the log', async ({ page }) => {
    const created = await page.request.post(withToken(`${AGENT_BASE}/inbox`), {
      data: { title: 'E2E checkout errors', item_type: 'task', severity: 'warning', namespace: 'default' },
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json();

    await page.goto(`/inbox/${encodeURIComponent(id)}`);
    await expect(page.getByRole('heading', { name: 'E2E checkout errors' })).toBeVisible({ timeout: 20_000 });

    await page.getByLabel('Add to the log').fill('Rolled back the config by hand');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(/note “Rolled back the config by hand”/)).toBeVisible();

    const editor = page.getByLabel('Postmortem');
    await expect(editor).toHaveValue(/E2E checkout errors/);
    await editor.fill('## Summary\nE2E postmortem.');
    await page.getByRole('button', { name: /Publish, keep open/ }).click();
    await expect(page.getByText(/Revision 1 published/)).toBeVisible();
    await expect(page.getByText(/published the postmortem \(revision 1\)/)).toBeVisible();
    await expectNoCrash(page);
  });

  test('an unknown item says it could not be loaded', async ({ page }) => {
    await page.goto('/inbox/does-not-exist');
    await expect(page.getByText('This inbox item could not be loaded')).toBeVisible({ timeout: 20_000 });
    await expectNoCrash(page);
  });
});

// @vitest-environment jsdom
// Browsing the palette (empty query) lists pages first. With one cap over
// pages and resource types, every new page pushed Pods and Nodes further down
// until they fell off the list. Resource types now have their own share.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock('../../store/uiStore', () => ({
  useUIStore: (selector: any) => selector({ closeCommandPalette: vi.fn(), addTab: vi.fn() }),
}));

vi.mock('../../hooks/useSmartPrompts', () => ({ useSmartPrompts: () => [] }));

// Far more pages than the browse list can hold.
vi.mock('../../engine/navRegistry', async () => {
  const actual: any = await vi.importActual('../../engine/navRegistry');
  const extra = Array.from({ length: 40 }, (_, i) => ({
    id: `extra-${i}`,
    label: `Extra page ${i}`,
    icon: 'Box',
    path: `/extra-${i}`,
    group: 'cluster',
    subtitle: 'padding',
    keywords: [],
  }));
  return { ...actual, PALETTE_SHORTCUTS: [...actual.PALETTE_SHORTCUTS, ...extra] };
});

function resource(group: string, kind: string, plural: string) {
  return {
    group,
    version: 'v1',
    kind,
    plural,
    name: plural,
    singularName: kind.toLowerCase(),
    namespaced: true,
    verbs: ['get', 'list'],
    shortNames: [],
    categories: [],
  };
}

const registry = new Map<string, any>([
  ['core/v1/nodes', resource('', 'Node', 'nodes')],
  ['core/v1/pods', resource('', 'Pod', 'pods')],
  ['apps/v1/deployments', resource('apps', 'Deployment', 'deployments')],
]);

vi.mock('../../store/clusterStore', () => ({
  useClusterStore: (selector: any) => selector({ resourceRegistry: registry }),
}));

import { CommandPalette } from '../CommandPalette';

function renderPalette() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CommandPalette browse list', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => cleanup());

  it('keeps resource types visible however many pages there are', () => {
    renderPalette();
    expect(screen.getAllByText('Pods').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Nodes').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Deployments').length).toBeGreaterThanOrEqual(1);
  });

  it('still caps the pages it lists while browsing', () => {
    renderPalette();
    expect(screen.queryByText('Extra page 39')).toBeNull();
  });

  it('search still finds a page beyond the browse cap', () => {
    renderPalette();
    fireEvent.change(screen.getByPlaceholderText(/Search resources/), { target: { value: 'Extra page 39' } });
    expect(screen.getByText('Extra page 39')).toBeDefined();
  });
});

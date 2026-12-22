import { describe, it, expect, beforeEach } from 'vitest';
import { useUIStore } from '../uiStore';

const types = () => useUIStore.getState().toasts.map((t) => t.type);

describe('one toast per message', () => {
  beforeEach(() => useUIStore.setState({ toasts: [] }));

  it('an inbox warning does not repeat a finding already shown as an error', () => {
    const { addToast } = useUIStore.getState();
    addToast({ type: 'error', title: 'ingress degraded', duration: 0 });
    addToast({ type: 'warning', title: 'ingress degraded', duration: 0 });
    expect(types()).toEqual(['error']);
  });

  it('the error replaces the warning when it arrives second', () => {
    const { addToast } = useUIStore.getState();
    addToast({ type: 'warning', title: 'ingress degraded', duration: 0 });
    addToast({ type: 'error', title: 'ingress degraded', duration: 0 });
    addToast({ type: 'warning', title: 'something else', duration: 0 });
    expect(types()).toEqual(['error', 'warning']);
  });
});

// @vitest-environment jsdom
/** The prepared-form card: says nothing was created, opens the form with the values, never submits. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const go = vi.fn();
vi.mock('../../../hooks/useNavigateTab', () => ({ useNavigateTab: () => go }));

import { AgentFormPrefill } from '../AgentFormPrefill';
import { useFormPrefillStore } from '../../../engine/formPrefill';
import { getKnownKinds } from '../../../engine/componentRegistry';

afterEach(() => { cleanup(); go.mockReset(); useFormPrefillStore.setState({ pending: null }); });

describe('AgentFormPrefill', () => {
  it('opens Deploy an app with the prepared values', () => {
    const values = { name: 'web', namespace: 'shop' };
    render(<AgentFormPrefill spec={{ kind: 'form_prefill', form: 'deploy_app', title: 'Deploy web in shop', summary: 'nginx:1.25 · 1 replica', values }} />);
    expect(screen.getByText('Deploy web in shop')).toBeTruthy();
    expect(screen.getByText('nginx:1.25 · 1 replica')).toBeTruthy();
    expect(screen.getByText(/Nothing has been created/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Deploy an app' }));
    expect(useFormPrefillStore.getState().pending).toEqual({ form: 'deploy_app', values, title: 'Deploy web in shop' });
    expect(go).toHaveBeenCalledWith('/software?tab=deploy', 'Deploy an app');
  });

  it('an unknown form says so and offers nothing to click', () => {
    render(<AgentFormPrefill spec={{ kind: 'form_prefill', form: 'launch_rocket', values: {} }} />);
    expect(screen.getByText('This console has no form called launch_rocket.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('form_prefill is a known kind (matches the agent contract test)', () => {
    expect(getKnownKinds()).toContain('form_prefill');
  });
});

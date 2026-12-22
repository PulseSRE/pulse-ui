// @vitest-environment jsdom
/** Rendered from the payload pulse-agent generates (tests/test_ui_contract_fixtures.py), not one written here. */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import contract from '../../../__fixtures__/agent-contract/investigation.json';
import { AgentAccuracy } from '../AgentAccuracy';
import type { AccuracyStats } from '../../../engine/analyticsApi';

afterEach(cleanup);

const base: AccuracyStats = contract.accuracy;

describe('AgentAccuracy', () => {
  it('reads every field the agent sends', () => {
    const { container } = render(<AgentAccuracy accuracy={{ ...base, learning: { ...base.learning, runbook_count: 4, new_runbooks_this_month: 1, success_rate: 0.75, pattern_count: 2 }, override_rate: { rate: 0.5, total_proposed: 4, rejected_actions: 2 }, anti_patterns: [{ error_type: 'OOM', namespace: 'shop', count: 3 }] }} onOpenMemoryDrawer={() => {}} />);
    const text = container.textContent ?? '';
    expect(text).toContain('4 runbooks (1 new)');
    expect(text).toContain('Success rate: 75%');
    expect(text).toContain('2 patterns');
    expect(text).toContain('2 of 4 actions overridden');
    expect(text).toContain('OOM in shop');
    expect(text).not.toMatch(/NaN|undefined/);
  });

  it('claims no success rate before there is a runbook', () => {
    const { container } = render(<AgentAccuracy accuracy={base} onOpenMemoryDrawer={() => {}} />);
    expect(container.textContent).not.toMatch(/NaN|undefined|Success rate/);
  });
});

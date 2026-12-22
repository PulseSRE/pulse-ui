// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SearchInput } from '../SearchInput';

describe('SearchInput', () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('reports every keystroke at once when immediate', () => {
    const onChange = vi.fn();
    render(<SearchInput label="Search alerts" value="" onChange={onChange} immediate />);
    fireEvent.change(screen.getByLabelText('Search alerts'), { target: { value: 'etcd' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('etcd');
  });

  it('waits for a pause by default', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<SearchInput label="Search" value="" onChange={onChange} />);
    act(() => { vi.advanceTimersByTime(200); });
    onChange.mockClear();
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'a' } });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'ab' } });
    expect(onChange).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(200); });
    expect(onChange.mock.calls).toEqual([['ab']]);
  });

  it('clears with a named button that does not submit a form', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(<form onSubmit={onSubmit}><SearchInput label="Search charts" value="redis" onChange={onChange} immediate size="sm" /></form>);
    fireEvent.click(screen.getByRole('button', { name: 'Clear search charts' }));
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(onSubmit).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Search charts') as HTMLInputElement).value).toBe('');
  });
});

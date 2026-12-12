import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { effectiveView, useNarrow } from './narrow';

describe('narrow screens always get the expanded office (and so its text alternative)', () => {
  it('Compact is only honoured on a wide screen', () => {
    expect(effectiveView('compact', true)).toBe('expanded');
    expect(effectiveView('compact', false)).toBe('compact');
    expect(effectiveView('expanded', true)).toBe('expanded');
  });

  it('useNarrow follows the 900px media query', () => {
    let listener: (() => void) | null = null;
    let matches = true;
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() { return matches; }, media: q,
      addEventListener: (_: string, l: () => void) => { listener = l; }, removeEventListener: () => {},
    }));
    const { result } = renderHook(() => useNarrow());
    expect(result.current).toBe(true);
    matches = false;
    act(() => listener?.());
    expect(result.current).toBe(false);
    vi.unstubAllGlobals();
  });
});

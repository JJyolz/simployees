import { useEffect, useState } from 'react';

export const NARROW_QUERY = '(max-width: 899px)';

/** True below 900px, the width where the nav collapses. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia(NARROW_QUERY);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    on();
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** The Compact view puts the people list in a side panel that needs width; narrow screens always get the expanded view,
 *  whose off-screen people list is the office's text alternative. */
export const effectiveView = <V extends string>(view: V | 'expanded', narrow: boolean): V | 'expanded' => (narrow ? 'expanded' : view);

/** Covers that can be on screen at first paint (two rows on a wide screen) load at once; the rest wait until scrolled to. */
export const EAGER_COVERS = 8;

export function coverLoading(index: number): { loading: 'eager' | 'lazy'; fetchPriority: 'high' | 'auto' } {
  if (index < EAGER_COVERS) return { loading: 'eager', fetchPriority: index < 4 ? 'high' : 'auto' };
  return { loading: 'lazy', fetchPriority: 'auto' };
}

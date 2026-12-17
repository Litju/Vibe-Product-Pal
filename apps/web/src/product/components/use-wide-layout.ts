import { useEffect, useState } from 'react';

/**
 * Above this width the workspace can carry a header journey, a dominant
 * artifact and a persistent Product Pal side by side. Below it the studio
 * recomposes: Product Pal folds into a margin tab (medium) or an ask bar and
 * bottom sheet (narrow), so the artifact never loses its usable width.
 */
export const WIDE_LAYOUT_MIN_WIDTH = 1180;
/** Below this width the journey moves into a strip under the header. */
export const NARROW_LAYOUT_MAX_WIDTH = 767;

const useMedia = (query: string): boolean => {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    // Test environments and older hosts do not implement matchMedia. Falling
    // back to the medium layout keeps the drawer path working there rather
    // than taking the whole shell down.
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);
  return matches;
};

/** True while the viewport can host the three-part wide studio. */
export const useWideLayout = (): boolean => useMedia(`(min-width: ${WIDE_LAYOUT_MIN_WIDTH}px)`);

/** True on phone-sized viewports. */
export const useNarrowLayout = (): boolean => useMedia(`(max-width: ${NARROW_LAYOUT_MAX_WIDTH}px)`);

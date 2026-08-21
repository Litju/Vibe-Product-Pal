import { useEffect, useState } from 'react';

/**
 * Above this width the workspace can carry a stage rail, a dominant artifact
 * and a persistent Product Pal side by side. Below it the rails recompose:
 * Product Pal becomes a drawer rather than a squeezed column, so the artifact
 * never loses its usable width.
 */
export const WIDE_LAYOUT_MIN_WIDTH = 1180;

const query = `(min-width: ${WIDE_LAYOUT_MIN_WIDTH}px)`;

/** True while the viewport can host the three-column workspace. */
export const useWideLayout = (): boolean => {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    // Test environments and older hosts do not implement matchMedia. Falling
    // back to the narrow layout keeps the drawer path working there rather
    // than taking the whole shell down.
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setWide(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return wide;
};

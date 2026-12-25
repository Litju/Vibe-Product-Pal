/** What every page is asked for. The sentences are part of every brief that has a page. */
export const PAGE_TERMS = {
  phone: 'The page works on a phone 390 pixels wide without scrolling sideways.',
  accessible:
    'Every field has a label, and there are no serious accessibility faults (WCAG 2.1 A and AA, as found by axe).',
  keyboard: 'Every field and button can be reached and used with the keyboard alone.',
  errors: 'The page raises no script errors.',
} as const;

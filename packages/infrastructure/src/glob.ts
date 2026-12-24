/** A star stands for anything, folders included, and a leading "**" with a slash also for no folder. */
export const globRegExp = (pattern: string): RegExp => {
  const escaped = pattern
    .replace(/^\.\//u, '')
    .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replace(/\*\*\/|\*+/gu, (stars) => (stars === '**/' ? '(?:.*/)?' : '.*'));
  return new RegExp(`^${escaped}$`, 'u');
};

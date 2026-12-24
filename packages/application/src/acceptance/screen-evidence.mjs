/**
 * What a screen has to show before it counts as seen. Both browser evaluators use these rules:
 * Run checks and the repository qualifier.
 */
const wordsOf = (path) => {
  let text = path;
  try {
    text = decodeURIComponent(path);
  } catch {
    // An address that cannot be decoded is taken as it stands.
  }
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
};

/**
 * An address nobody planned that still names the screen, so a fallback that repeats the address
 * says the same words. The new part comes first: an app may answer everything below a prefix.
 */
export const unplannedAddress = (route, token) => {
  if (route === '/') return null;
  const at = route.lastIndexOf('/') + 1;
  return `${route.slice(0, at)}${token}-${route.slice(at)}`;
};

/** The text without the words of these addresses, and without numbers, which change by themselves. */
export const withoutAddresses = (text, paths) => {
  const words = [...new Set(paths.flatMap(wordsOf))].sort((a, b) => b.length - a.length);
  const any = [...words, '\\p{N}+'].join('|');
  return text
    .replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, 'giu'), '§')
    .replace(/§(?:[\s\-_/.%]*§)+/gu, '§')
    .replace(/\s+/gu, ' ')
    .trim();
};

/** Whether the app shows the planned address nothing but its answer to an unplanned one. */
export const isFallback = (shown, unplanned) => {
  const paths = [shown.path, unplanned.path];
  return withoutAddresses(shown.text, paths) === withoutAddresses(unplanned.text, paths);
};

/**
 * Where the approved design lists rows of an entity, and the fields it shows of each. A list
 * whose columns the design does not name promises nothing about any one field.
 */
export const listingsOf = (design, entity, access) => {
  if (!entity.operations.includes('list')) return [];
  const rule = access?.entities?.find((candidate) => candidate.entity === entity.name);
  // The evaluator is an administrator, and sees only what that role may list.
  if (access !== undefined && !rule?.allow?.list?.includes('admin')) return [];
  const nodes = new Map((design?.nodes ?? []).map((node) => [node.id, node]));
  const above = (node) => {
    const path = [];
    for (let at = node; at !== undefined && !path.includes(at); at = nodes.get(at.parentId))
      path.push(at);
    return path;
  };
  const visible = (node) => above(node).every((part) => part.visible !== false);
  const holderOf = (node) =>
    above(node)
      .slice(1)
      .find(({ binding }) => ['collection', 'detail', 'form'].includes(binding?.kind));
  return [...nodes.values()].flatMap((list) => {
    if (list.binding?.kind !== 'collection' || list.binding.entity !== entity.name) return [];
    const screen = design.screens.find(({ id }) => id === list.screenId);
    if (screen === undefined || !visible(list)) return [];
    const fields = [...nodes.values()].flatMap((node) =>
      node.binding?.kind === 'field' && visible(node) && holderOf(node) === list
        ? [node.binding.field]
        : [],
    );
    const route = `/${screen.route.replace(/^[/]+|[/]+$/gu, '')}`;
    return [{ route, fields }];
  });
};

const plain = (text) => text.replace(/\s+/gu, ' ').trim().toLowerCase();
/** Styles may change the case and the spaces of what is shown. */
export const holdsText = (shown, value) => plain(shown).includes(plain(value));

/** The control that leads to further rows of a list, by its name. */
export const FURTHER_ROWS =
  /^\W*(?:next|last|more|older|(?:load|show|see|view) (?:more|all|next))\b|^\s*[›»>→]+\s*$/iu;

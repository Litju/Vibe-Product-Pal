import { APP_BROWSER_LIMITS, type AppElementTarget } from '@vibeproductpal/application';

/** The parts of Chromium's accessibility tree that are read. */
export interface AccessibilityNode {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly value?: { readonly value?: unknown };
  readonly properties?: readonly { readonly name: string; readonly value: { value?: unknown } }[];
  readonly childIds?: readonly string[];
  readonly parentId?: string;
  readonly backendDOMNodeId?: number;
}

const clean = (value: unknown): string =>
  (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim();
const roleOf = (node: AccessibilityNode): string => {
  const role = clean(node.role?.value).toLowerCase();
  return role === 'image' ? 'img' : role;
};
const nameOf = (node: AccessibilityNode): string => clean(node.name?.value);

/** Structure without meaning of its own: its content is shown in its place. */
const SILENT = new Set(['generic', 'none', 'presentation', 'inlinetextbox', 'rootwebarea', '']);
const TEXT = new Set(['statictext', 'labeltext']);
const STATES = new Set([
  'disabled',
  'checked',
  'expanded',
  'invalid',
  'pressed',
  'readonly',
  'required',
  'selected',
]);
/** What a field's label can point at. */
const FIELDS = new Set([
  'checkbox',
  'colorwell',
  'combobox',
  'date',
  'datetime',
  'inputtime',
  'listbox',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
]);

const statesOf = (node: AccessibilityNode): string => {
  const states = (node.properties ?? []).flatMap(({ name, value }) => {
    if (!STATES.has(name) || value.value === undefined) return [];
    const state = clean(String(value.value));
    if (state === 'false') return name === 'expanded' || name === 'checked' ? [`not ${name}`] : [];
    return [state === 'true' ? name : `${name}=${state}`];
  });
  return states.length === 0 ? '' : ` (${states.join(', ')})`;
};

/** The page as a screen reader would meet it, one element per line. */
export const outlineOf = (
  nodes: readonly AccessibilityNode[],
): { readonly text: string; readonly truncated: boolean } => {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
  let characters = 0;
  let truncated = false;
  const visit = (node: AccessibilityNode, depth: number, spoken: string): void => {
    if (truncated) return;
    const role = roleOf(node);
    const name = nameOf(node);
    let next = depth;
    let said = spoken;
    // Text already read out as the name of what holds it is not repeated.
    const repeated = TEXT.has(role) && (name === '' || spoken.includes(name));
    if (!node.ignored && !SILENT.has(role) && !repeated) {
      const value = clean(node.value?.value);
      const label = name === '' ? '' : ` "${name.slice(0, 160)}"`;
      const shown = value === '' || value === name ? '' : ` = "${value.slice(0, 80)}"`;
      const indent = '  '.repeat(Math.min(depth, 12));
      const line = `${indent}${TEXT.has(role) ? 'text' : role}${label}${shown}${statesOf(node)}`;
      if (
        lines.length >= APP_BROWSER_LIMITS.maxOutlineLines ||
        characters + line.length > APP_BROWSER_LIMITS.maxOutlineCharacters
      ) {
        truncated = true;
        return;
      }
      lines.push(line);
      characters += line.length + 1;
      next = depth + 1;
      if (name !== '') said = name;
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child !== undefined) visit(child, next, said);
    }
  };
  for (const node of nodes) if (node.parentId === undefined) visit(node, 0, '');
  return { text: lines.join('\n'), truncated };
};

const describe = (target: AppElementTarget): string =>
  'label' in target ? `field labelled "${target.label}"` : `${target.role} "${target.name}"`;

/** Finds the one element meant, or says why it cannot be told apart. */
export const elementFor = (
  nodes: readonly AccessibilityNode[],
  target: AppElementTarget,
): { readonly node: number } | { readonly problem: string } => {
  const wantedRole = 'label' in target ? null : target.role === 'image' ? 'img' : target.role;
  const wanted = clean('label' in target ? target.label : target.name);
  const candidates = nodes.filter(
    (node) =>
      !node.ignored &&
      node.backendDOMNodeId !== undefined &&
      (wantedRole === null ? FIELDS.has(roleOf(node)) : roleOf(node) === wantedRole),
  );
  const same = candidates.filter((node) => nameOf(node) === wanted);
  const found =
    same.length > 0
      ? same
      : candidates.filter((node) => nameOf(node).toLowerCase() === wanted.toLowerCase());
  if (found.length === 0) {
    const names = [...new Set(candidates.map(nameOf).filter((name) => name !== ''))].slice(0, 8);
    const others =
      names.length === 0
        ? ''
        : ` There is: ${names.map((name) => JSON.stringify(name.slice(0, 60))).join(', ')}.`;
    return { problem: `There is no ${describe(target)} on this page.${others}` };
  }
  if (found.length > 1 && target.nth === undefined)
    return {
      problem: `${found.length} elements match ${describe(target)}. Say which one with nth, from 1.`,
    };
  const chosen = found[(target.nth ?? 1) - 1]?.backendDOMNodeId;
  return chosen === undefined
    ? { problem: `Only ${found.length} elements match ${describe(target)}.` }
    : { node: chosen };
};

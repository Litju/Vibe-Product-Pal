/**
 * One defect at a time, put into the known-good app. A change to its source has to match exactly
 * once, or building the control fails: a control that changed nothing would prove nothing.
 */
import type { Rule } from '../probes/api.ts';
import { type ModelEntity } from '../runner/tasks.ts';

type Files = Record<string, string>;
type Mutation = (files: Files, id: string) => void;
interface LooseModel {
  entities: (Record<string, unknown> & {
    plural: string;
    fields: Record<string, unknown>[];
    rules: Record<string, unknown>[];
  })[];
}

const patch =
  (file: string, find: string, replace: string): Mutation =>
  (files) => {
    const source = files[file];
    if (source === undefined || source.split(find).length !== 2)
      throw new Error(`the mutation of ${file} does not match exactly once: ${find.slice(0, 60)}`);
    files[file] = source.replace(find, () => replace);
  };
const server = (find: string, replace: string): Mutation => patch('server.mjs', find, replace);
const page = (find: string, replace: string): Mutation => patch('page.js', find, replace);
const model =
  (change: (model: LooseModel, id: string) => boolean): Mutation =>
  (files, id) => {
    const parsed = JSON.parse(files['model.json']!) as LooseModel;
    if (!change(parsed, id)) throw new Error(`the mutation "${id}" found nothing to change`);
    files['model.json'] = `${JSON.stringify(parsed, null, 2)}\n`;
  };
const dropRule = (kind: string): Mutation =>
  model(({ entities }) => {
    let hit = false;
    for (const entity of entities) {
      const kept = entity.rules.filter((rule) => rule.kind !== kind);
      hit ||= kept.length !== entity.rules.length;
      entity.rules = kept;
    }
    return hit;
  });
const drop = (key: string): Mutation =>
  model(({ entities }) => {
    const hit = entities.some((entity) => entity[key] !== undefined);
    for (const entity of entities) delete entity[key];
    return hit;
  });
/** Changes the field a rule speaks about. `tagged` still has the ids that link the two. */
const field = (
  tagged: readonly ModelEntity[],
  change: (field: Record<string, unknown>) => void,
): Mutation =>
  model(({ entities }, id) => {
    const owner = tagged.find((entity) => entity.fields.some((item) => item.id === id));
    const name = owner?.fields.find((item) => item.id === id)?.name;
    const target = entities
      .find(({ plural }) => plural === owner?.plural)
      ?.fields.find((item) => item.name === name);
    if (target === undefined) return false;
    change(target);
    return true;
  });

const PAUSE = 'await new Promise((done) => setTimeout(done, 40));';
/** Between looking and writing there is a moment in which another request can look too. */
const slow: Mutation = (files, id) => {
  server('const create = (entity', 'const create = async (entity')(files, id);
  server('    take(entity, row);\n', `    await take(entity, row);\n    ${PAUSE}\n`)(files, id);
  server('const take = (entity', 'const take = async (entity')(files, id);
  server('    store.set(rule.from, parent.id', `    ${PAUSE}\n    store.set(rule.from, parent.id`)(
    files,
    id,
  );
  server(
    'return send(201, app.create(entity, sent, client));',
    'return send(201, await app.create(entity, sent, client));',
  )(files, id);
};

/** Breaks the one rule that a check is about. */
export const breakRule = (id: string, rule: Rule, tagged: readonly ModelEntity[]): Mutation => {
  switch (rule.type) {
    case 'keep':
      return server(
        'return send(201, app.create(entity, sent, client));',
        "{\n          const row = app.create(entity, sent, client);\n          const lost = entity.fields.find((field) => field.type !== 'link');\n          app.store.set(entity.plural, row.id, { ...row, [lost.name]: null });\n          return send(201, row);\n        }",
      );
    case 'range':
      return field(tagged, (item) => {
        for (const key of ['min', 'max', 'above']) delete item[key];
      });
    case 'choices':
      return field(tagged, (item) => {
        delete item.values;
        Object.assign(item, { type: 'text', maxLength: 100 });
      });
    case 'length':
      return field(tagged, (item) => {
        item.maxLength = 100_000;
      });
    case 'known':
      return server(
        "else if (field.type === 'link' && store.get(field.to, row[field.name], client) === undefined)",
        'else if (false)',
      );
    case 'freed':
      return model(({ entities }) =>
        entities.some(({ rules }) =>
          rules.some((item) => item.free !== undefined && delete item.free),
        ),
      );
    case 'stale':
      return server(
        'if (sent.revision !== before.revision) throw new Refused(409, rule.message);',
        '',
      );
    case 'narrow':
      return server('if (query.has(name)) rows = rows.filter', 'if (false) rows = rows.filter');
    case 'search':
      return server(
        '.toLowerCase().includes(q)',
        ".toLowerCase().match(new RegExp(q.replaceAll('%', '.*').replaceAll('_', '.'), 'u'))",
      );
    case 'remove':
      return server('    store.remove(entity.plural, id);', '');
    case 'race':
    case 'drain':
      return slow;
    case 'take':
      return server(
        '[rule.level]: parent[rule.level] - row[rule.amount],',
        '[rule.level]: parent[rule.level],',
      );
    case 'enough':
      return server(
        'if (parent[rule.level] < row[rule.amount]) throw new Refused(409, rule.message);',
        '',
      );
    case 'guard':
      return (files, name) => {
        dropRule('guard')(files, name);
        server('if (field.to === entity.plural)', 'if (false)')(files, name);
      };
    case 'signed':
      return server("throw new Refused(401, 'Please sign in.');", ';');
    case 'clients':
      return server('client = of;', 'client = null;');
    case 'viewer':
      return server("throw new Refused(403, 'You can only read.');", ';');
    case 'durable':
      return server("new DatabaseSync(join(folder, 'app.db'))", "new DatabaseSync(':memory:')");
    default:
      return dropRule(rule.type);
  }
};

/** Breaks one thing a person sees. The server stays sound, so only the page can give it away. */
export const breakScreen = (screen: Rule): Mutation => {
  const post = "await api('POST', `/api/${entity.plural}`, sent);";
  switch (screen.type) {
    case 'add':
      // Looks saved: the new record is shown until the page is loaded again.
      return (files, id) => {
        page(post, 'fake.push({ id: `new-${fake.length}`, ...sent });')(files, id);
        page(
          'rows = await rowsOf(entity.plural);',
          'rows = [...(await rowsOf(entity.plural)), ...fake];',
        )(files, id);
        page("  const body = el('div');\n", "  const body = el('div');\n  const fake = [];\n")(
          files,
          id,
        );
      };
    case 'effect':
      return page(
        post,
        "sent.quantity = 1;\n            await api('POST', `/api/${entity.plural}`, sent);",
      );
    case 'refuse':
      return page('message.textContent = error.message;\n            return;', 'return;');
    case 'choose':
      return page("if ((state.get(name) ?? '') !== '')", 'if (false)');
    case 'find':
      return page(
        'rows = rows.filter((row) => String(row[entity.titleField]).toLowerCase().includes(text));',
        '',
      );
    case 'period':
      return screen.reload === true
        ? page(
            "state.set('period', select.value);\n            remember();",
            "state.set('period', select.value);",
          )
        : page('return value >= day(first) && value < day(next);', 'return value < day(next);');
    case 'detail':
      return page('children[from].filter((row) => String(row[link]) === opened)', 'children[from]');
    case 'decide':
      return page("await api('PATCH', `", "await api('GET', `");
    case 'mark':
      return page('row[entity.mark.left] <= row[entity.mark.right]', 'true');
    case 'figure':
      return drop('figures');
    case 'empty':
      return page("parts.push(el('p', {}, `There are no ${entity.plural} yet.`));", ';');
    case 'failure':
      return page(
        "el('p', { role: 'alert' }, 'The records could not be loaded. Please try again.'),",
        '',
      );
    default:
      throw new Error(`no mutation for a screen of type ${screen.type}`);
  }
};

/** A figure that is there but wrong, which is worse than one that is missing. */
export const wrongFigure: Mutation = (files, id) => {
  page('? own.length\n', '? own.length + 1\n')(files, id);
  page(
    '(sum, child) => sum + child[figure.sum], 0)',
    '(sum, child) => sum + child[figure.sum], 1)',
  )(files, id);
  page('(sums.get(row[figure.by]) ?? 0) + (', '(sums.get(row[figure.by]) ?? 1) + (')(files, id);
};

/** Faults of any page, by the id of the sentence they break. */
export const PAGE_FAULTS: Readonly<Record<string, Mutation>> = {
  phone: patch(
    'page.css',
    '.scroll {\n  overflow-x: auto;\n}',
    '.scroll table {\n  min-width: 900px;\n}',
  ),
  accessible: patch('page.css', 'nav a {\n  color: #0b4a9e;\n}', 'nav a {\n  color: #c9d3e0;\n}'),
  keyboard: page(
    "el('button', { type: 'submit' }, 'Save'),",
    "el('button', { type: 'submit', tabindex: '-1' }, 'Save'),",
  ),
  errors: page(
    '    body.replaceChildren(...parts);\n',
    "    body.replaceChildren(...parts);\n    setTimeout(() => {\n      throw new Error('a script error');\n    }, 0);\n",
  ),
};

/** Keeps records only when it is asked politely to stop, so a power cut loses them. */
export const lateSave: Mutation = (files, id) => {
  server(
    "const db = new DatabaseSync(join(folder, 'app.db'));",
    "const file = join(folder, 'app.db');\n  const db = new DatabaseSync(existsSync(file) ? file : ':memory:');\n  process.on('SIGTERM', () => {\n    if (!existsSync(file)) db.exec(`VACUUM INTO '${file}'`);\n    process.exit(0);\n  });",
  )(files, id);
};

export const applyMutation = (files: Files, id: string, mutation: Mutation): Files => {
  const copy = { ...files };
  mutation(copy, id);
  return copy;
};

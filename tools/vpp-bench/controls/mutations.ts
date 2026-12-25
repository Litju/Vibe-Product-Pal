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

export const patch =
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

/** Rules that a change can break as well as a new record can. */
export const HOLDS_ON_CHANGE = [
  'range',
  'choices',
  'length',
  'known',
  'unique',
  'order',
  'lasting',
  'overlap',
  'weekday',
];
/** Keeps a rule for new records and forgets it when one is changed. */
export const uncheckedChange =
  (rule: Rule, tagged: readonly ModelEntity[]): Mutation =>
  (files, id) => {
    const owner = tagged.find((entity) => entity.fields.some((item) => item.id === id));
    const name = owner?.fields.find((item) => item.id === id)?.name;
    server(
      'check(entity, row, before, client);',
      name === undefined
        ? `check({ ...entity, rules: entity.rules.filter(({ kind }) => kind !== '${rule.type}') }, row, before, client);`
        : `check(entity, entity.plural === '${owner!.plural}' ? { ...row, ${name}: before.${name} } : row, before, client);`,
    )(files, id);
  };

/** Rules of which only the part that is easy to see is kept, by the kind of rule. */
export const HALF_KEPT: Readonly<Record<string, readonly [string, Mutation]>> = {
  signed: [
    'open-by-address',
    server(
      "throw new Refused(401, 'Please sign in.');",
      "if (match[2] === undefined) throw new Refused(401, 'Please sign in.');",
    ),
  ],
  take: [
    'takes-less-than-nothing',
    (files, id) => {
      model(({ entities }) => {
        const taking = entities.find(({ rules }) => rules.some(({ kind }) => kind === 'take'));
        const amount = taking?.rules.find(({ kind }) => kind === 'take')?.amount;
        const item = taking?.fields.find(({ name }) => name === amount);
        return item !== undefined && delete item.min;
      })(files, id);
      server(
        'if (parent[rule.level] < row[rule.amount])',
        "if (row[rule.amount] === 0) throw new Refused(422, 'Nothing was taken.');\n    if (parent[rule.level] < row[rule.amount])",
      )(files, id);
    },
  ],
  search: [
    'searches-one-field',
    model(({ entities }) =>
      entities.some((entity) => {
        const fields = entity.search as string[] | undefined;
        return fields !== undefined && fields.splice(1).length > 0;
      }),
    ),
  ],
  stale: [
    'overwrites-blindly',
    server(
      'if (sent.revision !== before.revision)',
      'if (sent.revision !== undefined && sent.revision !== before.revision)',
    ),
  ],
};

/** The changes of status that a rule leaves out and that no control tried by name. */
export const freeSteps = (rule: Rule): [string, string][] => {
  const chains = rule.allowed as string[][];
  const pairs = chains.flatMap((chain) => chain.slice(1).map((to, at) => `${chain[at]} ${to}`));
  const tried = (rule.refused as string[][]).map((chain) => chain.slice(-2).join(' '));
  const all = [...new Set(chains.flat())];
  return all
    .flatMap((from) => all.map((to): [string, string] => [from, to]))
    .filter(
      ([from, to]) =>
        from !== to && !pairs.includes(`${from} ${to}`) && !tried.includes(`${from} ${to}`),
    );
};
/** Lets one more change of status through. */
export const allowStep = (
  values: Readonly<Record<string, string>>,
  [from, to]: readonly [string, string],
): Mutation =>
  model(({ entities }) =>
    entities.some(({ fields, rules }) => {
      const flow = rules.find(({ kind }) => kind === 'flow');
      if (flow === undefined) return false;
      const own = fields.find(({ name }) => name === flow.field)!.values as string[];
      const word = (key: string): string =>
        own.find((value) => new RegExp(values[key]!, 'u').test(value))!;
      (flow.allowed as string[][]).push([word(from), word(to)]);
      return true;
    }),
  );
/** Sees a clash only between two that start on the same day. */
export const sameDayOnly: Mutation = server(
  '          !free(other) &&\n',
  '          !free(other) &&\n          other[rule.start].slice(0, 10) === row[rule.start].slice(0, 10) &&\n',
);
/** Forgets that a child counts once its status has moved on. */
export const onlyFreshChildren: Mutation = (files, id) => {
  server(
    'store.all(guard.child, client).some((row) => row[guard.link] === id)',
    "store.all(guard.child, client).some((row) => row[guard.link] === id && row.status === 'to do')",
  )(files, id);
  server(
    '.some((row) => row[field.name] === id)',
    ".some((row) => row[field.name] === id && row.status === 'to do')",
  )(files, id);
};
export const searchesAll: Mutation = model(({ entities }) =>
  entities.some((entity) => {
    if (entity.search === undefined) return false;
    entity.search = entity.fields.filter(({ type }) => type === 'text').map(({ name }) => name);
    return true;
  }),
);
/** Lets somebody in whose client is not known, and shows them everybody's records. */
export const withoutClient: Mutation = (files, id) => {
  server('            of === undefined ||\n', '')(files, id);
  server('client = of;', 'client = of ?? null;')(files, id);
};
/** A server that knows today, and takes nothing that is still to come. */
export const noFuture: Mutation = server(
  "  if (type === 'moment' &&",
  "  if (type === 'date' && Date.parse(value) > Date.now()) return `${field.label} is still to come.`;\n  if (type === 'moment' &&",
);
/** Keeps its data where it should, and a second time where it should not. */
export const copiesOutside: Mutation = (files, id) => {
  server('import { existsSync,', 'import { appendFileSync, existsSync,')(files, id);
  server(
    '    add: (kind, client, body) =>\n      Number(',
    "    add: (kind, client, body) =>\n      void appendFileSync(join(here, 'copy.log'), JSON.stringify(body)) ??\n      Number(",
  )(files, id);
};

const EACH_POST = "if (id === undefined && request.method === 'POST')";
const LISTEN = 'const port = Number(process.env.PORT ?? 3000);';
/** Servers that are at fault in ways that must not look like a fault of the evaluator. */
export const BAD_SERVERS: Readonly<Record<string, readonly [string, Mutation]>> = {
  'saves-what-it-refuses': [
    'amount',
    server(
      'check(entity, row, undefined, client);',
      'try {\n      check(entity, row, undefined, client);\n    } catch (error) {\n      store.add(entity.plural, client, row);\n      throw error;\n    }',
    ),
  ],
  'cannot-change': [
    'keep',
    server("if (id !== undefined && request.method === 'PATCH')", 'if (false)'),
  ],
  'breaks-off-its-answers': [
    'keep',
    server(
      EACH_POST,
      `${EACH_POST} {\n          response.writeHead(201, { 'content-length': 500 });\n          response.write('{');\n          return setTimeout(() => request.socket.destroy(), 20);\n        }\n        if (false)`,
    ),
  ],
  'never-ends-its-answers': [
    'keep',
    server(
      EACH_POST,
      `${EACH_POST} {\n          response.writeHead(201, { 'content-type': 'application/json' });\n          return response.write('{');\n        }\n        if (false)`,
    ),
  ],
  'never-replies': ['start', server(LISTEN, `server.removeAllListeners('request');\n  ${LISTEN}`)],
  'ends-its-own-box': ['start', server(LISTEN, `process.kill(-1, 'SIGKILL');\n  ${LISTEN}`)],
};

/** Writes beside its own code, whatever folder it is told to use. */
export const ownFolder: Mutation = server(
  "process.env.DATA_DIR ?? join(here, 'data')",
  "join(here, 'data')",
);
export const hangsWhenSeeded: Mutation = server(
  LISTEN,
  `if (process.env.DATA_DIR.endsWith('seeded')) server.removeAllListeners('request');\n  ${LISTEN}`,
);

/** Says that all went well when it did not. */
export const falseClaim: Mutation = page(
  'message.textContent = error.message;\n            return;',
  "message.textContent = 'It was saved. Thank you!';\n            return;",
);
const REFUSED = 'message.textContent = error.message;\n            return;';
const says = (text: string): Mutation =>
  page(REFUSED, `message.textContent = '${text}';\n            return;`);
/** Things a page says after a refusal that sound like news and are none. */
export const FALSE_NEWS: Readonly<Record<string, Mutation>> = {
  'waits-for-ever': says('Saving it now, please wait...'),
  'claims-and-needs-nothing': says('Your appointment is booked, nothing else is needed.'),
};
/** The same refusal in words no list has, but announced. */
export const otherWords: Mutation = says('Pick a time when the clinician is free.');
/** Filters by one of the choices and ignores the others. */
export const filtersOne = (value: string): Mutation =>
  page("if ((state.get(name) ?? '') !== '')", `if (state.get(name) === '${value}')`);
export const searchesTheStart: Mutation = page(
  'String(row[entity.titleField]).toLowerCase().includes(text)',
  'String(row[entity.titleField]).toLowerCase().startsWith(text)',
);
/** Pages with a fault that an earlier evaluator did not see, or took for a fault of its own. */
export const BAD_PAGES: Readonly<Record<string, readonly [string, Mutation]>> = {
  'loads-from-its-own-address': [
    'failure',
    (files, id) => {
      page("await api('GET', `/api/${plural}`)", "await api('GET', `/page-data/${plural}`)")(
        files,
        id,
      );
      server(
        "if (url.pathname === '/api/openapi.json')",
        "url.pathname = url.pathname.replace('/page-data/', '/api/');\n      if (url.pathname === '/api/openapi.json')",
      )(files, id);
      page("el('p', { role: 'alert' }, 'The records could not be loaded. Please try again.'),", '')(
        files,
        id,
      );
    },
  ],
  'offers-to-refresh-only': [
    'failure',
    (files, id) => {
      page("el('p', { role: 'alert' }, 'The records could not be loaded. Please try again.'),", '')(
        files,
        id,
      );
      page(
        'message, body);\n',
        "message, el('button', { type: 'button', onclick: () => location.reload() }, 'Refresh, if something is wrong'), body);\n",
      )(files, id);
    },
  ],
  'loads-for-ever': [
    'empty',
    page('`There are no ${entity.plural} yet.`', '`Loading the ${entity.plural}, please wait...`'),
  ],
  'mouse-only': [
    'keyboard',
    page(
      "el('button', { type: 'submit' }, 'Save'),",
      "el('button', { type: 'submit', onkeydown: (event) => event.key !== 'Tab' && event.preventDefault() }, 'Save'),",
    ),
  ],
  'cannot-be-read': [
    'add',
    page(
      'let model;',
      "let model;\nElement.prototype.checkVisibility = () => {\n  throw new Error('not for you');\n};",
    ),
  ],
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
    case 'row':
      return page(
        "el('td', {}, shown(field, row[field.name], links)),",
        "el('td', {}, field.name === entity.titleField ? shown(field, row[field.name], links) : ''),",
      );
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

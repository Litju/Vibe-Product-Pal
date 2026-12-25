/**
 * What no HTTP answer can show about accounts: how passwords and tokens are stored, and whether the
 * database itself keeps organizations apart. Judged from the text of an exported repository, and
 * from a database dump when there is one. Nothing is run, and no code is shared with the generator.
 *
 * Text can be written in many ways. What is recognised as wrong is a problem. What cannot be read
 * is only `unproved`, so an app that does the same in another way is not failed for it.
 */

const ORGANIZATION = 'organization_id';

/** Cost settings of scrypt that OWASP lists as equally strong, with r=8: [N, p]. */
const SCRYPT_SETS = [
  [2 ** 17, 1],
  [2 ** 16, 2],
  [2 ** 15, 3],
  [2 ** 14, 5],
  [2 ** 13, 10],
];
const scryptIsStrong = ({ N, r, p }) =>
  r >= 8 && SCRYPT_SETS.some(([cost, parallel]) => N >= cost && p >= parallel);

// --- the schema -------------------------------------------------------------

/** Cuts text at a separator that is not inside brackets or a string. */
const splitOutside = (text, separator) => {
  const parts = [''];
  let depth = 0;
  let quoted = false;
  for (const char of text) {
    if (char === "'") quoted = !quoted;
    else if (!quoted && char === '(') depth += 1;
    else if (!quoted && char === ')') depth -= 1;
    if (char === separator && depth === 0 && !quoted) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== '');
};
const namesIn = (list) => list.split(',').map((name) => name.trim().split(/\s/u)[0]);

/** Tables with their columns, foreign keys and unique rules, as the statements leave them. */
const readSchema = (sql) => {
  const tables = new Map();
  const tableOf = (name) => {
    if (!tables.has(name)) tables.set(name, { columns: new Map(), keys: [], uniques: [] });
    return tables.get(name);
  };
  const addConstraint = (table, name, text) => {
    const key = /FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+(\w+)\s*(?:\(([^)]*)\))?/iu.exec(text);
    if (key !== null)
      table.keys.push({ name, columns: namesIn(key[1]), targets: namesIn(key[3] ?? 'id') });
    const unique = /UNIQUE(?:\s+NULLS\s+(?:NOT\s+)?DISTINCT)?\s*\(([^)]*)\)/iu.exec(text);
    if (unique !== null) table.uniques.push({ name, columns: namesIn(unique[1]) });
  };
  const plain = sql
    .replace(/^\s*--.*$/gmu, '')
    .replace(/"/gu, '')
    .replace(/\bpublic\./gu, '');
  for (const statement of splitOutside(plain, ';')) {
    const created = /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(\w+)\s*\(([\s\S]*)\)[^)]*$/iu.exec(
      statement,
    );
    if (created !== null) {
      const table = tableOf(created[1]);
      for (const item of splitOutside(created[2], ',')) {
        const constraint =
          /^(?:CONSTRAINT\s+(\w+)\s+)?(?:FOREIGN|UNIQUE|PRIMARY|CHECK|EXCLUDE)\b/iu.exec(item);
        if (constraint !== null) {
          addConstraint(table, constraint[1], item);
          continue;
        }
        const [name] = item.split(/\s/u);
        table.columns.set(name, item);
        const target = /\bREFERENCES\s+\w+\s*(?:\(([^)]*)\))?/iu.exec(item);
        if (target !== null)
          table.keys.push({ columns: [name], targets: namesIn(target[1] ?? 'id') });
        if (/\bUNIQUE\b/iu.test(item)) table.uniques.push({ columns: [name] });
      }
      continue;
    }
    const altered = /^ALTER TABLE\s+(?:IF EXISTS\s+)?(?:ONLY\s+)?(\w+)\s+([\s\S]*)$/iu.exec(
      statement,
    );
    if (altered !== null)
      for (const action of splitOutside(altered[2], ',')) {
        const table = tableOf(altered[1]);
        const dropped = /^DROP CONSTRAINT\s+(?:IF EXISTS\s+)?(\w+)/iu.exec(action);
        if (dropped !== null)
          for (const list of ['keys', 'uniques'])
            table[list] = table[list].filter(({ name }) => name !== dropped[1]);
        const strict = /^ALTER\s+(?:COLUMN\s+)?(\w+)\s+SET NOT NULL/iu.exec(action);
        if (strict !== null)
          table.columns.set(strict[1], `${table.columns.get(strict[1]) ?? strict[1]} NOT NULL`);
        const column = /^ADD\s+(?:COLUMN\s+)(?:IF NOT EXISTS\s+)?(\w+)\s/iu.exec(action);
        if (column !== null) table.columns.set(column[1], action);
        const constraint = /^ADD\s+(?:CONSTRAINT\s+(\w+)\s+)?/iu.exec(action);
        if (constraint !== null) addConstraint(table, constraint[1], action);
      }
    const index =
      /^CREATE UNIQUE INDEX\s+(?:IF NOT EXISTS\s+)?(\w+)\s+ON\s+(?:ONLY\s+)?(\w+)\s*(?:USING\s+\w+\s*)?\(([^)]*)\)/iu.exec(
        statement,
      );
    if (index !== null)
      tableOf(index[2]).uniques.push({ name: index[1], columns: namesIn(index[3]) });
  }
  return tables;
};

const schemaProblems = (tables, entities) =>
  entities.flatMap(({ name, plural, fields }) => {
    const table = tables.get(plural);
    if (table === undefined) return [`the migrations create no table ${plural}`];
    const problems = [];
    if (!/\bNOT NULL\b/iu.test(table.columns.get(ORGANIZATION) ?? ''))
      problems.push(`${plural}.${ORGANIZATION} is missing or may be empty`);
    for (const field of fields.filter(({ type }) => type === 'reference')) {
      const keys = table.keys.filter(({ columns }) => columns.includes(field.name));
      if (keys.length === 0) problems.push(`${plural}.${field.name} has no foreign key`);
      else if (
        !keys.some(
          ({ columns, targets }) =>
            columns.includes(ORGANIZATION) &&
            targets[columns.indexOf(ORGANIZATION)] === ORGANIZATION,
        )
      )
        problems.push(
          `the foreign key of ${plural}.${field.name} leaves out ${ORGANIZATION}, so a ${name} can point into another organization`,
        );
    }
    for (const { columns } of table.uniques)
      if (!columns.includes(ORGANIZATION) && !columns.includes('id'))
        problems.push(`${plural} (${columns.join(', ')}) is unique across all organizations`);
    return problems;
  });

// --- the code ---------------------------------------------------------------

const DIGEST =
  /\bcreateHash\b|\bcreateHmac\b|\bhash\(\s*['"]sha|subtle\.digest|\bsha(?:256|512)\b|\bblake/iu;
const SLOW_HASH = /scrypt|argon2|bcrypt|pbkdf2/iu;

/** The number a literal such as 32768, 32_768, 2 ** 15 or 1 << 15 stands for. */
const numberIn = (text) => {
  const [, left, operator, right] = /^\s*(\d[\d_]*)\s*(?:(\*\*|<<)\s*(\d+))?\s*$/u.exec(text) ?? [];
  if (left === undefined) return null;
  const value = Number(left.replaceAll('_', ''));
  if (operator === undefined) return value;
  return operator === '**' ? value ** Number(right) : value * 2 ** Number(right);
};
const settings = (code, names) =>
  [...code.matchAll(new RegExp(`\\b(?:${names})\\s*[:=]\\s*([^,;}\\n]+)`, 'gu'))]
    .map(([, text]) => numberIn(text.replace(/\bas const\b/u, '')))
    .filter((value) => value !== null);

/** The text from an index up to the end of the statement or argument it is in. */
const statementFrom = (code, start) => {
  let depth = 0;
  let quote = null;
  for (let at = start; at < code.length; at += 1) {
    const char = code[at];
    if (quote !== null) {
      if (char === '\\') at += 1;
      else if (char === quote) quote = null;
    } else if (/['"`]/u.test(char)) quote = char;
    else if (/[([{]/u.test(char)) depth += 1;
    else if (/[)\]}]/u.test(char)) depth -= 1;
    else if (
      depth === 0 &&
      char === '\n' &&
      /^\s*(?:const|let|return|export|function|async function|if|type|interface)\b/u.test(
        code.slice(at, at + 40),
      )
    )
      return code.slice(start, at);
    if (depth < 0 || (depth === 0 && quote === null && char === ';')) return code.slice(start, at);
  }
  return code.slice(start);
};

/** Where a name gets its value: the nearest place above in the same file, or else a name at the margin. */
const definitionOf = (files, file, before, name) => {
  const local = new RegExp(`\\b(?:const|let|function)\\s+${name}\\b`, 'gu');
  const above = [...files[file].slice(0, before).matchAll(local)].at(-1);
  if (above !== undefined) return { file, start: above.index };
  const global = new RegExp(`^(?:export )?(?:async )?(?:const|let|function)\\s+${name}\\b`, 'mu');
  for (const candidate of [file, ...files.keys()]) {
    const found = global.exec(files[candidate]);
    if (found !== null) return { file: candidate, start: found.index };
  }
  return null;
};

const BUILT_IN =
  /^(?:await|async|new|return|typeof|as|const|null|undefined|true|false|this|String|Number|JSON|Buffer|Date|Math|Promise|randomBytes|randomUUID|randomInt|crypto|process)$/u;

/** One answer for several: hashed on some way is hashed, and what cannot be read decides nothing. */
const together = (answers) =>
  answers.includes('yes') ? 'yes' : answers.includes('unknown') ? 'unknown' : 'no';

/**
 * Whether the value of an expression has been through a function that matches: 'yes', 'no' or
 * 'unknown'. Names are followed to where they get their value, functions to what they return.
 */
const passesThrough = (files, wanted, { file, start, text, given = [] }, depth = 0) => {
  if (wanted.test(text)) return 'yes';
  // A part of a request that is called a password or a token is the thing itself.
  const last = /^(?:await )?\w+(?:\??\.\w+)*\??\.(\w+)$/u.exec(text.trim())?.[1] ?? '';
  if (/password|token|secret/iu.test(last) && !/hash|digest/iu.test(last)) return 'no';
  if (depth > 6) return 'unknown';
  const code = text.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/gu, "''");
  const names = [...code.matchAll(/(\.)?\b([A-Za-z_$][\w$]*)\b(?!\s*:)/gu)]
    .filter(([, dot, name]) => dot === undefined && !BUILT_IN.test(name) && !given.includes(name))
    .map(([, , name]) => name);
  return together(
    [...new Set(names)].map((name) => {
      const found = definitionOf(files, file, start, name);
      if (found === null) return 'unknown';
      const whole = statementFrom(files[found.file], found.start);
      const next = (part, more = []) => {
        const place = { file: found.file, start: found.start + whole.indexOf(part) };
        return passesThrough(files, wanted, { ...place, text: part, given: more }, depth + 1);
      };
      const made =
        /^[^=(]*?(?:=\s*(?:async\s*)?)?(?:<[^>]*>)?\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*(?::[^=]*?)?(=>|\{)\s*(\{)?/u.exec(
          whole,
        );
      if (made === null) {
        const value = whole.slice(whole.indexOf('=') + 1);
        return /\breq(?:uest)?\b/u.test(value) && !wanted.test(value) ? 'no' : next(value);
      }
      const parameters = made[1].match(/\w+/gu) ?? [];
      const body = whole.slice(made[0].length);
      if (made[2] === '=>' && made[3] === undefined) return next(body, parameters);
      const returned = [...body.matchAll(/\breturn\b/gu)].map(({ index }) =>
        statementFrom(body, index + 'return'.length),
      );
      return returned.length === 0
        ? 'unknown'
        : together(returned.map((part) => next(part, parameters)));
    }),
  );
};

/** The expressions the code writes into a column. Schemas, types and copies of the column are none. */
const writtenTo = (files, column) =>
  files.flatMap((code, file) =>
    [
      ...code.matchAll(new RegExp(`(?<![.\\w])${column}\\s*:\\s*`, 'gu')),
      ...code.matchAll(new RegExp(`\\bconst ${column}\\s*=\\s*`, 'gu')),
    ]
      .map(({ 0: head, index }) => {
        const start = index + head.length;
        const statement = statementFrom(code, start);
        const text = head.includes('=') ? statement : splitOutside(statement, ',')[0];
        return { file, start: index, text: (text ?? '').trim() };
      })
      .filter(
        ({ text }) =>
          text !== '' &&
          !/^(?:text|varchar|char|bytea|z\.|string\b|number\b|Buffer\b|true\b|false\b)/u.test(
            text,
          ) &&
          !new RegExp(`^[\\w?.]*\\.${column}$`, 'u').test(text),
      ),
  );

const secretFindings = (tables, files, entities) => {
  const problems = [];
  const unproved = [];
  const own = new Set(entities.map(({ plural }) => plural));
  /** The code is searched by the name of a column, so tables that share a name are judged together. */
  const columns = new Map();
  for (const [table, { columns: list }] of tables)
    for (const column of own.has(table) ? [] : list.keys())
      if (/passw|passphrase|token|secret/iu.test(column) && !/(?:_at|_id|salt)$/iu.test(column))
        columns.set(column, [...(columns.get(column) ?? []), table]);
  for (const [column, where] of columns) {
    const isPassword = /passw|passphrase/iu.test(column);
    const wanted = isPassword ? SLOW_HASH : DIGEST;
    const answers = writtenTo(files, column).map((place) => passesThrough(files, wanted, place));
    const what = `${column} (${where.join(', ')})`;
    // A plain name such as "token" is also what an answer to the browser calls the token itself.
    const mixed = answers.includes('yes') && !/hash|digest/iu.test(column);
    if (answers.includes('no') && !mixed)
      problems.push(
        `${what} is written without ${isPassword ? 'a slow password hash' : 'being hashed'}`,
      );
    else if (answers.length === 0 || answers.includes('unknown') || answers.includes('no'))
      unproved.push(`how ${what} is written could not be read`);
  }
  return { problems, unproved };
};

const costFindings = (code) => {
  if (/\bscrypt(?:Sync|Async)?\s*\(/u.test(code)) {
    const [N, r, p] = [
      settings(code, 'N|cost'),
      settings(code, 'r|blockSize'),
      settings(code, 'p|parallelization'),
    ].map((values) => (values.length === 0 ? null : Math.min(...values)));
    if (N === null) return { problems: [], unproved: ['the cost of scrypt could not be read'] };
    // What is left out is what Node uses then.
    const cost = { N, r: r ?? 8, p: p ?? 1 };
    return {
      problems: scryptIsStrong(cost)
        ? []
        : [`scrypt with N=${cost.N}, r=${cost.r}, p=${cost.p} is weaker than OWASP advises`],
      unproved: [],
    };
  }
  const weak = (what, values, least) => ({
    problems: values
      .filter((value) => value < least)
      .map((value) => `${what} ${value} is less than ${least}`),
    unproved: values.length === 0 ? [`the ${what} could not be read`] : [],
  });
  if (/pbkdf2/iu.test(code))
    return weak(
      'number of PBKDF2 iterations',
      [
        ...settings(code, 'iterations|ITERATIONS'),
        ...[...code.matchAll(/pbkdf2(?:Sync)?\([^()]*?,\s*(\d[\d_]*)\s*,/gu)].map(([, value]) =>
          numberIn(value),
        ),
      ],
      210_000,
    );
  if (/bcrypt/iu.test(code))
    return weak(
      'bcrypt cost',
      [
        ...settings(code, 'rounds|saltRounds|ROUNDS|SALT_ROUNDS'),
        ...[...code.matchAll(/(?:genSalt|hash)(?:Sync)?\((?:[^(),]+,\s*)?(\d+)\s*[),]/gu)].map(
          ([, value]) => Number(value),
        ),
      ],
      10,
    );
  // The defaults of the usual argon2 packages are strong enough; only a lowered setting is not.
  if (/argon2/iu.test(code)) {
    const memory = settings(code, 'memoryCost|memory');
    return {
      problems: memory
        .filter((value) => value < 7168)
        .map((value) => `argon2 with ${value} KiB of memory is weaker than OWASP advises`),
      unproved: [],
    };
  }
  return { problems: [], unproved: ['no password hashing was recognised in server/'] };
};

// --- the dump ---------------------------------------------------------------

/** Hashes in the dump whose own text says that they are weak. */
const weakHashes = (dump) => [
  ...[...dump.matchAll(/scrypt[$:](?:N=)?(ln=)?(\d+)[$:,](?:r=)?(\d+)[$:,](?:p=)?(\d+)[$:]/gu)]
    .map(([, log, N, r, p]) => ({ N: log ? 2 ** N : Number(N), r: Number(r), p: Number(p) }))
    .filter((cost) => !scryptIsStrong(cost))
    .map(({ N, r, p }) => `a stored password uses scrypt with N=${N}, r=${r}, p=${p}`),
  ...[...dump.matchAll(/\$2[abxy]\$(\d\d)\$/gu)]
    .filter(([, cost]) => Number(cost) < 10)
    .map(([, cost]) => `a stored password uses bcrypt with cost ${Number(cost)}`),
  ...[...dump.matchAll(/\$argon2\w*\$(?:v=\d+\$)?m=(\d+)/gu)]
    .filter(([, memory]) => Number(memory) < 7168)
    .map(([, memory]) => `a stored password uses argon2 with ${memory} KiB`),
];

/** The ways a value may lie in a dump as it was given, or only written differently. */
const spellings = (secret) => [
  secret,
  Buffer.from(secret).toString('hex'),
  Buffer.from(secret).toString('base64').replace(/=+$/u, ''),
  Buffer.from(secret).toString('base64url'),
];

/**
 * Judges what HTTP cannot see.
 *
 *   spec     the ImplementationSpecV1, with an access contract
 *   files    the exported repository: a Map or an object from path to text. Only drizzle/*.sql
 *            and server/** are read.
 *   dump     optional: a database after use, as text, such as the output of pg_dump
 *   secrets  optional, with dump: passwords, session tokens (the cookie values) and invitation
 *            tokens that were used against that database
 *
 * Returns `{ problems, unproved }`, two lists of sentences. Problems are defects. `unproved` names
 * what this text does not show either way. A secret is never repeated in a sentence.
 */
export const authSourceFindings = ({ spec, files, dump = '', secrets = [] }) => {
  const { entities } = spec.dataModel;
  const all = files instanceof Map ? [...files] : Object.entries(files);
  const under = (pattern) =>
    all
      .filter(([path]) => pattern.test(path.replaceAll('\\', '/')))
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([, text]) => text);
  const code = under(/^server\/.*\.[cm]?[jt]s$/u).map((text) =>
    text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, ''),
  );
  const tables = readSchema(under(/^drizzle\/[^/]*\.sql$/u).join('\n'));
  const secret = secretFindings(tables, code, entities);
  const cost = costFindings(code.join('\n'));
  const problems = [...schemaProblems(tables, entities), ...secret.problems, ...cost.problems];
  // The dump has the last word on the schema: it is what the database really enforces.
  if (/\bCREATE TABLE\b/u.test(dump)) problems.push(...schemaProblems(readSchema(dump), entities));
  problems.push(...weakHashes(dump));
  const kept = secrets.filter((item) => spellings(item).some((text) => dump.includes(text))).length;
  if (kept > 0)
    problems.push(
      `${kept} of ${secrets.length} passwords and tokens are in the database as they were given`,
    );
  const shown = dump !== '' && secrets.length > 0 && kept === 0;
  return {
    problems: [...new Set(problems)],
    unproved: [...(shown ? [] : secret.unproved), ...cost.unproved],
  };
};

/** authSourceFindings as one receipt, `auth-source`. It fails on problems and names what it could not see. */
export const runAuthSourceStep = ({ ledger, requires = [], ...input }) =>
  ledger.step({
    id: 'auth-source',
    name: 'auth: how secrets are stored and what the database enforces',
    requires,
    command: 'drizzle/*.sql, server/**',
    run: async () => {
      const { problems, unproved } = authSourceFindings(input);
      return {
        ok: problems.length === 0,
        detail:
          problems.length > 0
            ? problems.join('; ')
            : unproved.length > 0
              ? `nothing wrong was found, but: ${unproved.join('; ')}`
              : 'passwords and tokens are hashed, and every key includes the organization',
      };
    },
  });

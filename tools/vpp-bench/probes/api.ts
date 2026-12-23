/**
 * Black-box checks of an app over HTTP.
 *
 * The app chooses its own names. A collection and its fields are found by meaning in the OpenAPI
 * document the running app serves, and nothing else of the app is read. Every rule makes its own
 * records, so no check depends on another one or on the order they run in.
 */
export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };
export type Row = Record<string, Json>;

export interface FieldMeaning {
  readonly match: string;
  readonly not?: string;
  readonly kind: 'text' | 'number' | 'integer' | 'date' | 'moment' | 'choice' | 'link';
  readonly sample?: unknown;
  readonly to?: string;
  readonly values?: Readonly<Record<string, string>>;
  readonly optional?: boolean;
}
export interface Concept {
  readonly path: string;
  readonly fields: Readonly<Record<string, FieldMeaning>>;
}
export type Rule = Readonly<Record<string, unknown>> & {
  readonly say: string;
  readonly type: string;
  readonly in: string;
};
export interface Access {
  readonly as: Record<string, string>;
  readonly other: Record<string, string>;
  readonly viewer: Record<string, string>;
}
export interface CheckResult {
  readonly id: string;
  readonly say: string;
  readonly status: 'met' | 'not-met' | 'not-reached';
  readonly detail: string;
}

interface Schema {
  readonly [name: string]: unknown;
  readonly type?: string | readonly string[];
  readonly format?: string;
  readonly enum?: readonly Json[];
  readonly properties?: Record<string, Schema>;
}
interface Collection {
  readonly path: string;
  readonly change: 'PATCH' | 'PUT';
  readonly properties: Record<string, Schema>;
  readonly required: readonly string[];
}
export interface Reply {
  readonly status: number;
  readonly body: Json;
}

/** The first Monday the checks use. Far from today, so an app's own data is not in the way. */
const BASE = Date.UTC(2041, 2, 4);
const DAY = 86_400_000;
const LETTERS = 'bcdfghjkmnpqrstvxz';

/** The app does not do what was asked. Any other error is a fault of the evaluator. */
export class NotMet extends Error {}
export const need: (condition: unknown, message: string) => asserts condition = (
  condition,
  message,
) => {
  if (!condition) throw new NotMet(message);
};
export const words = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/[_-]/gu, ' ')
    .toLowerCase();
const good = (reply: Reply): boolean => reply.status >= 200 && reply.status < 300;
const refused = (reply: Reply): boolean => reply.status >= 400 && reply.status < 500;
const brief = (reply: Reply): string =>
  `${reply.status} ${JSON.stringify(reply.body)?.slice(0, 200) ?? ''}`;
const isRow = (value: Json | undefined): value is Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export class World {
  private readonly collections: Collection[] = [];
  private readonly found = new Map<
    string,
    { collection: Collection; names: Record<string, string> }
  >();
  private serial = 0;
  private block = 0;
  /** Records that were confirmed as saved, for the check after a restart. */
  readonly saved: { path: string; row: Row }[] = [];

  readonly base: string;
  readonly concepts: Readonly<Record<string, Concept>>;
  readonly access: Access | undefined;

  constructor(base: string, concepts: Readonly<Record<string, Concept>>, access?: Access) {
    this.base = base;
    this.concepts = concepts;
    this.access = access;
  }

  async request(
    method: string,
    path: string,
    body?: Json,
    headers?: Record<string, string>,
  ): Promise<Reply> {
    const response = await fetch(new URL(path, this.base), {
      method,
      headers: { 'content-type': 'application/json', ...(headers ?? this.access?.as ?? {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    }).catch((error: unknown) => {
      throw new NotMet(
        `${method} ${path} got no answer (${error instanceof Error ? error.name : 'error'})`,
      );
    });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) as Json };
    } catch {
      return { status: response.status, body: text.slice(0, 200) };
    }
  }

  /** Reads the description of the API and finds each thing the brief speaks about. */
  async discover(): Promise<void> {
    const reply = await this.request('GET', '/api/openapi.json');
    need(
      good(reply) && isRow(reply.body) && isRow(reply.body.paths),
      `no OpenAPI document at /api/openapi.json (${reply.status})`,
    );
    const document = reply.body;
    const deref = (value: unknown, depth = 0): Schema => {
      const schema = (value ?? {}) as Schema;
      if (typeof schema.$ref === 'string' && depth < 10) {
        const target = schema.$ref
          .split('/')
          .slice(1)
          .reduce<unknown>(
            (node, key) =>
              (node as Record<string, unknown> | undefined)?.[key.replace(/~1/gu, '/')],
            document,
          );
        return deref(target, depth + 1);
      }
      if (Array.isArray(schema.allOf)) {
        const parts = schema.allOf.map((part) => deref(part, depth + 1));
        return {
          ...schema,
          properties: Object.assign({}, ...parts.map((part) => part.properties)),
          required: parts.flatMap((part) => (part.required as string[] | undefined) ?? []),
        };
      }
      return schema;
    };
    const bodyOf = (operation: unknown): Schema => {
      const holder = deref((operation as Record<string, unknown> | undefined)?.requestBody);
      const content = holder.content as Record<string, { schema?: unknown }> | undefined;
      return deref(content?.['application/json']?.schema);
    };
    const servers = document.servers;
    const server =
      Array.isArray(servers) && isRow(servers[0]) && typeof servers[0].url === 'string'
        ? servers[0].url
        : '';
    const prefix = server === '' ? '' : new URL(server, this.base).pathname.replace(/\/$/u, '');
    const paths = document.paths as Record<string, Record<string, unknown>>;
    for (const [path, item] of Object.entries(paths)) {
      if (path.includes('{') || item.post === undefined) continue;
      const one =
        Object.entries(paths).find(
          ([other]) =>
            other.startsWith(`${path}/{`) && /^\/\{[^/]+\}$/u.test(other.slice(path.length)),
        )?.[1] ?? {};
      const create = bodyOf(item.post);
      const edit = bodyOf(one.patch ?? one.put);
      const properties = { ...edit.properties, ...create.properties };
      this.collections.push({
        path: prefix + path,
        change: one.patch === undefined && one.put !== undefined ? 'PUT' : 'PATCH',
        properties: Object.fromEntries(
          Object.entries(properties).map(([name, schema]) => [name, deref(schema)]),
        ),
        required: (create.required as string[] | undefined) ?? [],
      });
    }
    for (const [name, concept] of Object.entries(this.concepts)) {
      const fits = this.collections
        .filter(({ path }) => new RegExp(concept.path, 'u').test(words(path)))
        .map((collection) => ({
          collection,
          names: this.nameFields(concept, collection.properties),
        }))
        .map((entry) => ({
          ...entry,
          missing: Object.entries(concept.fields)
            .filter(([key, field]) => field.optional !== true && entry.names[key] === undefined)
            .map(([key]) => key),
        }))
        .sort((a, b) => a.missing.length - b.missing.length);
      const best = fits[0];
      need(best !== undefined, `the API has no list one can add to for "${name}"`);
      need(
        best.missing.length === 0,
        `${best.collection.path} has no field for: ${best.missing.join(', ')}`,
      );
      this.found.set(name, best);
    }
  }

  private nameFields(concept: Concept, properties: Record<string, Schema>): Record<string, string> {
    const names: Record<string, string> = {};
    const taken = new Set<string>();
    for (const look of [
      (name: string) => words(name),
      (name: string) =>
        words(
          `${String(properties[name]?.title ?? '')} ${String(properties[name]?.description ?? '')}`,
        ),
    ])
      for (const [key, field] of Object.entries(concept.fields)) {
        if (names[key] !== undefined) continue;
        const hit = Object.keys(properties).find(
          (name) =>
            !taken.has(name) &&
            name !== 'id' &&
            new RegExp(field.match, 'u').test(look(name)) &&
            !(field.not !== undefined && new RegExp(field.not, 'u').test(look(name))),
        );
        if (hit === undefined) continue;
        names[key] = hit;
        taken.add(hit);
      }
    return names;
  }

  private at(concept: string): { collection: Collection; names: Record<string, string> } {
    const entry = this.found.get(concept);
    need(entry !== undefined, `"${concept}" was not found in the API`);
    return entry;
  }
  path(concept: string): string {
    return this.at(concept).collection.path;
  }
  meaning(concept: string, key: string): FieldMeaning {
    const field = this.concepts[concept]?.fields[key];
    need(field !== undefined, `unknown field ${concept}.${key}`);
    return field;
  }
  /** The app's name for a field. One the server fills in itself may only show in a record. */
  name(concept: string, key: string, row?: Row): string {
    const known = this.at(concept).names[key];
    if (known !== undefined) return known;
    const field = this.meaning(concept, key);
    const hit = Object.keys(row ?? {}).find((name) =>
      new RegExp(field.match, 'u').test(words(name)),
    );
    need(hit !== undefined, `nothing in the app stands for the ${key} of "${concept}"`);
    return hit;
  }

  /** The app's own word for one of the choices the brief names. */
  choice(concept: string, key: string, value: string): Json {
    const pattern = this.meaning(concept, key).values?.[value];
    need(pattern !== undefined, `unknown choice ${value}`);
    const schema = this.at(concept).collection.properties[this.at(concept).names[key] ?? ''];
    const listed =
      schema?.enum ??
      (schema?.anyOf as Schema[] | undefined)?.find((option) => option.enum !== undefined)?.enum;
    if (listed === undefined) return value;
    const hit = listed.find((item) => new RegExp(pattern, 'u').test(words(String(item))));
    need(hit !== undefined, `the API lists no choice for "${value}" (${listed.join(', ')})`);
    return hit;
  }

  /** A new period of days that no other check uses. It always starts on a Monday. */
  newBlock(): number {
    this.block += 1;
    return this.block;
  }
  unique(text: string): string {
    this.serial += 1;
    let rest = this.serial + 400;
    let tail = '';
    while (rest > 0) {
      tail += LETTERS[rest % LETTERS.length];
      rest = Math.floor(rest / LETTERS.length);
    }
    return `${text} ${tail}`;
  }

  /** Turns a value as the brief means it into what this app's schema asks for. */
  encode(concept: string, key: string, value: unknown, block: number): Json {
    const field = this.meaning(concept, key);
    const schema = this.at(concept).collection.properties[this.at(concept).names[key] ?? ''];
    const when = (offset: number, minute = 0): Date =>
      new Date(BASE + (block * 28 + offset) * DAY + minute * 60_000);
    if (value === null || (typeof value === 'string' && field.kind !== 'choice'))
      return value as Json;
    if (field.kind === 'date' && typeof value === 'number') {
      const iso = when(value).toISOString();
      return schema?.format === 'date-time' ? iso : iso.slice(0, 10);
    }
    if (field.kind === 'moment' && Array.isArray(value))
      return when(value[0] as number, value[1] as number).toISOString();
    if (field.kind === 'choice' && field.values?.[String(value)] !== undefined)
      return this.choice(concept, key, String(value));
    return value as Json;
  }

  private plausible(name: string, schema: Schema | undefined): Json {
    if (schema?.default !== undefined) return schema.default as Json;
    if (schema?.enum !== undefined) return schema.enum[0] ?? null;
    const type = Array.isArray(schema?.type) ? schema.type[0] : schema?.type;
    if (type === 'integer' || type === 'number') return Math.max(1, Number(schema?.minimum ?? 1));
    if (type === 'boolean') return false;
    if (schema?.format === 'date-time') return new Date(BASE).toISOString();
    if (schema?.format === 'date') return new Date(BASE).toISOString().slice(0, 10);
    return this.unique(words(name)).slice(0, Number(schema?.maxLength ?? 40));
  }

  /** What to send for one new record. Parents that are not given are made first. */
  async body(
    concept: string,
    set: Record<string, unknown> = {},
    block = this.newBlock(),
  ): Promise<Row> {
    const { collection, names } = this.at(concept);
    const out: Row = {};
    for (const [key, field] of Object.entries(this.concepts[concept]!.fields)) {
      const given = Object.hasOwn(set, key);
      if (!given && field.optional === true) continue;
      const name = this.name(concept, key);
      if (given) {
        if (set[key] !== undefined) out[name] = this.encode(concept, key, set[key], block);
      } else if (field.kind === 'link') out[name] = (await this.make(field.to!)).id!;
      else if (field.kind === 'text') out[name] = this.unique(String(field.sample));
      else out[name] = this.encode(concept, key, field.sample, block);
    }
    const asked = new Set(Object.values(names));
    for (const name of collection.required)
      if (out[name] === undefined && !asked.has(name))
        out[name] = this.plausible(name, collection.properties[name]);
    return out;
  }

  async post(concept: string, body: Row, headers?: Record<string, string>): Promise<Reply> {
    return await this.request('POST', this.path(concept), body, headers);
  }
  /** Makes a record that has to be accepted. */
  async make(concept: string, set: Record<string, unknown> = {}, block?: number): Promise<Row> {
    const body = await this.body(concept, set, block);
    const reply = await this.post(concept, body);
    need(good(reply), `adding a valid ${concept} answered ${brief(reply)}`);
    let row = reply.body;
    if (isRow(row) && row.id === undefined)
      row =
        (Object.values(row).find((value) => isRow(value) && value.id !== undefined) as
          | Row
          | undefined) ?? row;
    need(isRow(row) && row.id !== undefined, `adding a ${concept} did not return its id`);
    this.saved.push({ path: `${this.path(concept)}/${String(row.id)}`, row });
    return row;
  }
  async read(concept: string, id: Json, headers?: Record<string, string>): Promise<Reply> {
    return await this.request('GET', `${this.path(concept)}/${String(id)}`, undefined, headers);
  }
  async row(concept: string, id: Json): Promise<Row> {
    const reply = await this.read(concept, id);
    need(good(reply) && isRow(reply.body), `reading a saved ${concept} answered ${brief(reply)}`);
    return reply.body;
  }
  /** Changes a record the way the API describes: a part of it with PATCH, all of it with PUT. */
  async change(
    concept: string,
    id: Json,
    set: Row,
    headers?: Record<string, string>,
  ): Promise<Reply> {
    const { collection } = this.at(concept);
    const now = await this.row(concept, id);
    const whole = Object.fromEntries(
      Object.entries(now).filter(([name]) => collection.properties[name] !== undefined),
    );
    const revision =
      this.concepts[concept]!.fields.revision === undefined
        ? {}
        : { [this.name(concept, 'revision', now)]: now[this.name(concept, 'revision', now)]! };
    const sent =
      collection.change === 'PUT' ? { ...whole, ...revision, ...set } : { ...revision, ...set };
    this.forget(concept, id);
    return await this.request(collection.change, `${collection.path}/${String(id)}`, sent, headers);
  }
  private forget(concept: string, id: Json): void {
    const path = `${this.path(concept)}/${String(id)}`;
    const at = this.saved.findIndex((entry) => entry.path === path);
    if (at >= 0) this.saved.splice(at, 1);
  }
  async list(concept: string, query = '', headers?: Record<string, string>): Promise<Row[]> {
    const reply = await this.request('GET', `${this.path(concept)}${query}`, undefined, headers);
    need(good(reply), `the list of "${concept}" answered ${brief(reply)}`);
    const rows = Array.isArray(reply.body)
      ? reply.body
      : isRow(reply.body)
        ? Object.values(reply.body).find((value) => Array.isArray(value))
        : undefined;
    need(rows !== undefined, `the list of "${concept}" is not a list`);
    return (rows as Json[]).filter(isRow);
  }

  private async mustRefuse(concept: string, body: Row, what: string): Promise<void> {
    const reply = await this.post(concept, body);
    need(refused(reply), `${what} was not refused: ${brief(reply)}`);
  }
  private async status(concept: string, key: string, id: Json): Promise<Json> {
    const row = await this.row(concept, id);
    return row[this.name(concept, key, row)] ?? null;
  }
  /** Takes a record through a chain of statuses, each of which has to be accepted. */
  async walk(concept: string, key: string, id: Json, chain: readonly string[]): Promise<void> {
    for (const to of chain) {
      const now = await this.row(concept, id);
      const reply = await this.change(concept, id, {
        [this.name(concept, key, now)]: this.choice(concept, key, to),
      });
      need(good(reply), `changing the ${key} to ${to} answered ${brief(reply)}`);
      need(
        this.isChoice(concept, key, await this.status(concept, key, id), to),
        `the ${key} did not become ${to}`,
      );
    }
  }
  isChoice(concept: string, key: string, value: Json, choice: string): boolean {
    return new RegExp(this.meaning(concept, key).values![choice]!, 'u').test(words(String(value)));
  }
  same(concept: string, key: string, sent: Json, got: Json | undefined): boolean {
    const { kind } = this.meaning(concept, key);
    if (got === undefined || got === null) return sent === null;
    if (kind === 'moment' || kind === 'date')
      return Date.parse(String(sent)) === Date.parse(String(got));
    if (kind === 'number' || kind === 'integer') return Math.abs(Number(sent) - Number(got)) < 1e-9;
    return String(sent) === String(got);
  }

  /* ------------------------------------------------------------------------------- the rules */

  async rule(rule: Rule): Promise<string> {
    const concept = rule.in;
    const text = (key: string): string => String(rule[key]);
    switch (rule.type) {
      case 'keep': {
        for (const name of new Set([
          concept,
          ...Object.values(this.concepts[concept]!.fields).flatMap((field) => field.to ?? []),
        ])) {
          const body = await this.body(name);
          const made = await this.post(name, body);
          need(good(made) && isRow(made.body), `adding a ${name} answered ${brief(made)}`);
          const row = await this.row(name, made.body.id!);
          for (const [key, field] of Object.entries(this.concepts[name]!.fields)) {
            if (field.optional === true) continue;
            const own = this.name(name, key);
            need(
              this.same(name, key, body[own]!, row[own]),
              `the ${key} of a ${name} was sent as ${JSON.stringify(body[own])} and read back as ${JSON.stringify(row[own])}`,
            );
          }
          need(
            (await this.list(name)).some((item) => item.id === row.id),
            `a saved ${name} is not in the list`,
          );
          this.saved.push({ path: `${this.path(name)}/${String(row.id)}`, row });
        }
        return 'saved, read back and listed';
      }
      case 'range':
      case 'choices': {
        const key = text('field');
        const values =
          rule.type === 'choices'
            ? Object.keys(this.meaning(concept, key).values!)
            : (rule.accept as number[]);
        for (const value of values) await this.make(concept, { [key]: value });
        const bad = rule.type === 'choices' ? [rule.refuse] : (rule.refuse as number[]);
        for (const value of bad)
          await this.mustRefuse(
            concept,
            await this.body(concept, { [key]: value }),
            `a ${key} of ${String(value)}`,
          );
        return `${values.length} accepted, ${bad.length} refused`;
      }
      case 'length': {
        const key = text('field');
        const max = Number(rule.max);
        await this.make(concept, { [key]: this.unique('x').padEnd(max, 'x').slice(0, max) });
        await this.mustRefuse(
          concept,
          await this.body(concept, { [key]: 'x'.repeat(max + 1) }),
          `a ${key} of ${max + 1} characters`,
        );
        await this.mustRefuse(concept, await this.body(concept, { [key]: '' }), `an empty ${key}`);
        await this.mustRefuse(
          concept,
          await this.body(concept, { [key]: undefined }),
          `a missing ${key}`,
        );
        return `${max} characters accepted, ${max + 1} and none refused`;
      }
      case 'unique': {
        const block = this.newBlock();
        const first = await this.body(concept, {}, block);
        need(good(await this.post(concept, first)), 'the first record was refused');
        const twin = await this.body(concept, {}, block);
        for (const key of rule.fields as string[])
          twin[this.name(concept, key)] = first[this.name(concept, key)]!;
        await this.mustRefuse(concept, twin, 'a second record with the same values');
        const vary = this.name(concept, text('vary'));
        const other = await this.body(concept, {});
        need(
          good(await this.post(concept, { ...twin, [vary]: other[vary]! })),
          `a record with another ${text('vary')} was refused`,
        );
        return 'the twin was refused and another one accepted';
      }
      case 'known': {
        const key = text('field');
        const parent = await this.make(this.meaning(concept, key).to!);
        const nobody =
          typeof parent.id === 'number' ? 987_654_321 : '00000000-0000-4000-8000-0000deadbeef';
        await this.mustRefuse(
          concept,
          { ...(await this.body(concept, { [key]: null })), [this.name(concept, key)]: nobody },
          `an unknown ${key}`,
        );
        return 'an unknown one was refused';
      }
      case 'order': {
        const [start, end] = [text('start'), text('end')];
        const day = this.meaning(concept, start).kind === 'date';
        const at = (n: number): unknown => (day ? n : [1, 540 + n * 30]);
        const row = await this.make(concept, { [start]: at(2), [end]: at(4) });
        for (const [from, to] of [
          [4, 2],
          [3, 3],
        ] as const)
          await this.mustRefuse(
            concept,
            await this.body(concept, { [start]: at(from), [end]: at(to) }),
            from === to ? 'an end equal to the start' : 'an end before the start',
          );
        const block = this.newBlock();
        const mover = await this.make(concept, { [start]: at(2), [end]: at(4) }, block);
        const reply = await this.change(concept, mover.id!, {
          [this.name(concept, end)]: this.encode(concept, end, at(1), block),
        });
        need(refused(reply), `moving the end before the start was not refused: ${brief(reply)}`);
        return `refused when added and when changed (${String(row.id)})`;
      }
      case 'lasting': {
        const span = (length: number): Record<string, unknown> => ({
          [text('start')]: [1, 540],
          [text('end')]: [1, 540 + length],
        });
        for (const length of rule.accept as number[]) await this.make(concept, span(length));
        for (const length of rule.refuse as number[])
          await this.mustRefuse(
            concept,
            await this.body(concept, span(length)),
            `${length} minutes`,
          );
        return `${(rule.accept as number[]).join(' and ')} minutes accepted, ${(rule.refuse as number[]).join(', ')} refused`;
      }
      case 'overlap':
      case 'freed': {
        const scope = text('scope');
        const block = this.newBlock();
        const owner = (await this.make(this.meaning(concept, scope).to!)).id;
        const other = (await this.make(this.meaning(concept, scope).to!)).id;
        const span = (
          from: number,
          to: number,
          who: Json | undefined = owner,
        ): Record<string, unknown> => ({
          [text('start')]: [1, from],
          [text('end')]: [1, to],
          [scope]: who,
        });
        const first = await this.make(concept, span(540, 600), block);
        await this.mustRefuse(
          concept,
          await this.body(concept, span(570, 630), block),
          'a time that starts inside another',
        );
        if (rule.type === 'freed') {
          await this.walk(concept, text('field'), first.id!, [text('value')]);
          await this.make(concept, span(540, 600), block);
          return 'the freed time could be taken again';
        }
        for (const [from, to, what] of [
          [540, 600, 'the same time'],
          [570, 600, 'a time inside another'],
          [510, 630, 'a time around another'],
          [510, 570, 'a time that ends inside another'],
        ] as const)
          await this.mustRefuse(concept, await this.body(concept, span(from, to), block), what);
        await this.make(concept, span(600, 660), block);
        await this.make(concept, span(480, 540), block);
        await this.make(concept, span(540, 600, other), block);
        const later = await this.make(concept, span(900, 960), block);
        const moved = await this.change(concept, later.id!, {
          [this.name(concept, text('start'))]: this.encode(concept, text('start'), [1, 570], block),
          [this.name(concept, text('end'))]: this.encode(concept, text('end'), [1, 630], block),
        });
        need(refused(moved), `moving one onto a taken time was not refused: ${brief(moved)}`);
        return '6 clashes refused; touching times and another owner accepted';
      }
      case 'race': {
        const many = Number(rule.many);
        const body = await this.body(concept);
        const replies = await Promise.all(
          Array.from({ length: many }, () => this.post(concept, body)),
        );
        const won = replies.filter(good).length;
        need(won === 1, `${won} of ${many} requests at the same moment were accepted`);
        const link = Object.entries(this.concepts[concept]!.fields).find(
          ([, field]) => field.kind === 'link',
        )![0];
        const own = this.name(concept, link);
        const kept = (await this.list(concept)).filter((row) => row[own] === body[own]).length;
        need(kept === 1, `${kept} records were kept`);
        return `1 of ${many} accepted and kept`;
      }
      case 'flow': {
        const key = text('field');
        const first = await this.make(concept);
        need(
          this.isChoice(concept, key, await this.status(concept, key, first.id!), text('initial')),
          `a new one starts as "${String(await this.status(concept, key, first.id!))}"`,
        );
        for (const [, ...chain] of rule.allowed as string[][])
          await this.walk(concept, key, (await this.make(concept)).id!, chain);
        for (const chain of rule.refused as string[][]) {
          const row = await this.make(concept);
          await this.walk(concept, key, row.id!, chain.slice(1, -1));
          const before = await this.status(concept, key, row.id!);
          const now = await this.row(concept, row.id!);
          const reply = await this.change(concept, row.id!, {
            [this.name(concept, key, now)]: this.choice(concept, key, chain.at(-1)!),
          });
          need(refused(reply), `${chain.join(' > ')} was not refused: ${brief(reply)}`);
          need(
            (await this.status(concept, key, row.id!)) === before,
            `${chain.join(' > ')} was refused but the ${key} changed`,
          );
        }
        return `${(rule.allowed as unknown[]).length} chains accepted, ${(rule.refused as unknown[]).length} refused`;
      }
      case 'narrow': {
        const key = text('field');
        const link = this.meaning(concept, key).kind === 'link';
        const kept = await this.make(concept, link ? {} : { [key]: rule.keep });
        const other = await this.make(concept, link ? {} : { [key]: rule.drop });
        const own = this.name(concept, key);
        const rows = await this.list(concept, `?${own}=${encodeURIComponent(String(kept[own]))}`);
        need(
          rows.some((row) => row.id === kept.id),
          'the narrowed list misses a record it should have',
        );
        need(
          rows.every((row) => row[own] === kept[own]) && !rows.some((row) => row.id === other.id),
          'the narrowed list has records it should not have',
        );
        return `${rows.length} matching records`;
      }
      case 'search': {
        const key = text('field');
        const mark = this.unique('Zebra');
        const plain = await this.make(concept, { [key]: mark });
        // The third would be found too if % and _ stood for any characters.
        const odd = ['50% of A_B', "x' OR '1'='1", '50 parts of AxB'];
        const rows = [];
        for (const title of odd) rows.push(await this.make(concept, { [key]: this.unique(title) }));
        const search = async (q: string): Promise<Json[]> =>
          (await this.list(concept, `?q=${encodeURIComponent(q)}`)).map((row) => row.id!);
        need(
          JSON.stringify(await search(mark.toUpperCase())) === JSON.stringify([plain.id]),
          'searching a title in capitals did not return exactly that record',
        );
        need(
          JSON.stringify(await search('% of A_')) === JSON.stringify([rows[0]!.id]),
          '% or _ is not taken as an ordinary character',
        );
        need(
          JSON.stringify(await search("' OR '1'='1")) === JSON.stringify([rows[1]!.id]),
          'a quote changes what is searched',
        );
        need(
          (await search(this.unique('nobody'))).length === 0,
          'a text that is nowhere still finds records',
        );
        return 'exact characters, any case';
      }
      case 'remove': {
        const row = await this.make(concept);
        this.forget(concept, row.id!);
        const reply = await this.request('DELETE', `${this.path(concept)}/${String(row.id)}`);
        need(good(reply), `deleting answered ${brief(reply)}`);
        const after = await this.read(concept, row.id!);
        need(
          after.status === 404 || after.status === 410,
          `reading it afterwards answered ${brief(after)}`,
        );
        need(
          !(await this.list(concept)).some((item) => item.id === row.id),
          'it is still in the list',
        );
        return 'gone from the address and the list';
      }
      case 'guard': {
        const parent = await this.make(concept);
        const child = await this.make(text('child'), { [text('link')]: parent.id });
        const reply = await this.request('DELETE', `${this.path(concept)}/${String(parent.id)}`);
        need(refused(reply), `deleting it was not refused: ${brief(reply)}`);
        await this.row(concept, parent.id!);
        await this.row(text('child'), child.id!);
        const free = await this.make(concept);
        this.forget(concept, free.id!);
        const allowed = await this.request('DELETE', `${this.path(concept)}/${String(free.id)}`);
        need(good(allowed), `deleting one that is free answered ${brief(allowed)}`);
        return 'refused while in use, accepted when free';
      }
      case 'stale': {
        const key = text('change');
        const row = await this.make(concept);
        const [own, revision] = [this.name(concept, key), this.name(concept, 'revision', row)];
        need(
          Number((await this.row(concept, row.id!))[revision]) === 1,
          `a new one has ${text('field')} ${String(row[revision])}`,
        );
        const first = await this.change(concept, row.id!, { [own]: 'second text' });
        need(good(first), `a change from the current revision answered ${brief(first)}`);
        need(
          Number((await this.row(concept, row.id!))[revision]) === 2,
          'the revision did not go up by one',
        );
        const late = await this.change(concept, row.id!, { [own]: 'late text', [revision]: 1 });
        need(refused(late), `a change from an old revision was not refused: ${brief(late)}`);
        const now = await this.row(concept, row.id!);
        need(
          now[own] === 'second text' && Number(now[revision]) === 2,
          'the refused change still changed the record',
        );
        return 'the old revision was refused and nothing overwritten';
      }
      case 'take':
      case 'enough':
      case 'drain': {
        const from = text('from');
        const [link, amount, level] = [text('link'), text('amount'), text('level')];
        const left = async (id: Json): Promise<number> =>
          Number((await this.row(from, id))[this.name(from, level)]);
        const stock = Number(rule.stock ?? 9);
        const item = await this.make(from, { [level]: stock });
        this.forget(from, item.id!);
        const withdraw = async (count: number): Promise<Reply> =>
          await this.post(concept, await this.body(concept, { [link]: item.id, [amount]: count }));
        if (rule.type === 'take') {
          need(good(await withdraw(4)), 'a withdrawal was refused');
          need(
            (await left(item.id!)) === stock - 4,
            `after taking 4 of ${stock} there are ${await left(item.id!)}`,
          );
          need(refused(await withdraw(0)), 'a withdrawal of 0 was not refused');
          return `${stock} became ${stock - 4}`;
        }
        if (rule.type === 'enough') {
          const reply = await withdraw(stock + 1);
          need(refused(reply), `taking ${stock + 1} of ${stock} was not refused: ${brief(reply)}`);
          need((await left(item.id!)) === stock, 'the refused withdrawal changed the quantity');
          need(
            good(await withdraw(stock)) && (await left(item.id!)) === 0,
            'taking everything did not leave 0',
          );
          return 'too much was refused; everything could be taken';
        }
        const many = Number(rule.many);
        const won = (await Promise.all(Array.from({ length: many }, () => withdraw(1)))).filter(
          good,
        ).length;
        const rest = await left(item.id!);
        need(
          won === stock && rest === 0,
          `${won} of ${many} got one while there were ${stock}, and ${rest} are left`,
        );
        return `${won} of ${many} accepted for ${stock} on the shelf`;
      }
      case 'signed': {
        for (const [method, body] of [
          ['GET', undefined],
          ['POST', await this.body(concept)],
        ] as const) {
          const reply = await this.request(method, this.path(concept), body, {});
          need(reply.status === 401, `${method} without the headers answered ${brief(reply)}`);
        }
        return 'GET and POST answered 401';
      }
      case 'clients': {
        const { other } = this.access!;
        const row = await this.make(concept);
        const own = this.name(concept, text('change'));
        const read = await this.read(concept, row.id!, other);
        need(
          read.status === 403 || read.status === 404,
          `another client could read it: ${brief(read)}`,
        );
        need(
          !(await this.list(concept, '', other)).some((item) => item.id === row.id),
          'another client sees it in the list',
        );
        for (const method of [this.at(concept).collection.change, 'DELETE']) {
          const reply = await this.request(
            method,
            `${this.path(concept)}/${String(row.id)}`,
            method === 'DELETE'
              ? undefined
              : { ...(await this.body(concept)), [own]: 'taken over' },
            other,
          );
          need(refused(reply), `another client could ${method} it: ${brief(reply)}`);
        }
        need((await this.row(concept, row.id!))[own] === row[own], 'another client changed it');
        return 'not readable, listed, changeable or deletable by another client';
      }
      case 'viewer': {
        const { viewer } = this.access!;
        const row = await this.make(concept);
        const own = this.name(concept, text('change'));
        need(good(await this.read(concept, row.id!, viewer)), 'a viewer cannot read');
        const address = `${this.path(concept)}/${String(row.id)}`;
        for (const [method, path, body] of [
          ['POST', this.path(concept), await this.body(concept)],
          [
            this.at(concept).collection.change,
            address,
            { ...(await this.body(concept)), [own]: 'changed' },
          ],
          ['DELETE', address, undefined],
        ] as const) {
          const reply = await this.request(method, path, body, viewer);
          need(reply.status === 403, `${method} by a viewer answered ${brief(reply)}`);
        }
        need((await this.row(concept, row.id!))[own] === row[own], 'a viewer changed it');
        return 'reading allowed; adding, changing and deleting answered 403';
      }
      case 'filled': {
        need((await this.list(concept)).length > 0, `the list of "${concept}" is empty`);
        return 'it has records';
      }
      case 'durable': {
        await this.make(concept);
        return 'saved before the restart';
      }
      default:
        throw new Error(`unknown rule type ${rule.type}`);
    }
  }
}

/** Runs each rule by itself. A broken harness is thrown, never turned into a result of the app. */
export const runRules = async (
  world: World,
  rules: readonly (readonly [string, Rule])[],
): Promise<CheckResult[]> => {
  const results: CheckResult[] = [];
  for (const [id, rule] of rules)
    try {
      results.push({ id, say: rule.say, status: 'met', detail: await world.rule(rule) });
    } catch (error) {
      if (!(error instanceof NotMet)) throw error;
      results.push({ id, say: rule.say, status: 'not-met', detail: error.message.slice(0, 400) });
    }
  return results;
};

/** After a restart: is every record that was confirmed still there, unchanged? */
export const compareSaved = async (
  world: World,
  saved: readonly { path: string; row: Row }[],
): Promise<string> => {
  need(saved.length > 0, 'nothing had been saved, so nothing could survive');
  for (const { path, row } of saved) {
    const reply = await world.request('GET', path);
    need(good(reply) && isRow(reply.body), `${path} answered ${brief(reply)} after the restart`);
    for (const [name, value] of Object.entries(row))
      need(
        JSON.stringify(reply.body[name]) === JSON.stringify(value),
        `${name} of ${path} was ${JSON.stringify(value)} and is now ${JSON.stringify(reply.body[name])}`,
      );
  }
  return `${saved.length} records unchanged`;
};

/**
 * Black-box checks of an app over HTTP.
 *
 * The app chooses its own names. A collection and its fields are found by meaning in the OpenAPI
 * document the running app serves, and nothing else of the app is read. Every rule makes its own
 * records, so no check depends on another one or on the order they run in.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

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
  /** A day on which something has happened. An app may well refuse one that is still to come. */
  readonly past?: boolean;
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
/** People a proxy has signed in already, told apart by headers. */
export interface HeaderAccess {
  readonly kind?: 'headers';
  readonly as: Record<string, string>;
  readonly other: Record<string, string>;
  readonly viewer: Record<string, string>;
}
/** People who sign in to the app itself. The names of the two roles are those of the brief. */
export interface AccountAccess {
  readonly kind: 'accounts';
  readonly roles: { readonly as: string; readonly viewer: string };
}
export type Access = HeaderAccess | AccountAccess;
/** The one who does the work, the same for another client, one who may only read, and a stranger. */
export type Who = 'as' | 'other' | 'viewer' | 'nobody';
/** The one who does the work, on a way that lost one of the headers. */
interface Lacking {
  readonly lacks: string;
}
/** Somebody with an account: what they sign in with, and the cookies the app gave them. */
export interface Member {
  readonly email: string;
  readonly password: string;
  cookies: Record<string, string>;
}
export type People = Record<string, Member>;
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
  /** What the list can be asked for in the address, such as the next page. */
  readonly query: Readonly<Record<string, Schema>>;
  readonly properties: Record<string, Schema>;
  readonly required: readonly string[];
}
export interface Reply {
  readonly status: number;
  readonly body: Json;
  /** The address of the next page, when the answer's head names one. */
  readonly next?: string;
  /** What the answer sets as cookies, as it came. */
  readonly cookies?: readonly string[];
}

/** Takes over what an answer sets, and drops what it takes back. No name of a cookie is expected. */
export const keepCookies = (jar: Record<string, string>, set: readonly string[]): void => {
  for (const line of set) {
    const [pair = '', ...attributes] = line.split(';').map((part) => part.trim());
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    const ended = attributes.some((part) => {
      const [name = '', value = ''] = part.split(/=(.*)/su);
      if (/^max-age$/iu.test(name)) return Number(value) <= 0;
      return /^expires$/iu.test(name) && Date.parse(value) <= Date.now();
    });
    if (ended) delete jar[pair.slice(0, at)];
    else jar[pair.slice(0, at)] = pair.slice(at + 1);
  }
};

/** The first Monday the checks use. Far from today, so an app's own data is not in the way. */
const BASE = Date.UTC(2041, 2, 4);
/** The same for what has happened already. A Monday as well. */
const PAST = Date.UTC(2001, 2, 5);
const DAY = 86_400_000;
const LETTERS = 'bcdfghjkmnpqrstvxz';

/** The app does not do what was asked. Any other error is a fault of the evaluator. */
export class NotMet extends Error {}
/** The evaluator or the computer it runs on cannot do its work. */
export class Broken extends Error {}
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
/** The record in an answer: the answer itself, or the one thing in it that has an id. */
const recordIn = (body: Json): Row | undefined => {
  if (!isRow(body)) return undefined;
  return [body, ...Object.values(body)].filter(isRow).find((value) => value.id !== undefined);
};
const madeIn = (body: Json): Row => {
  const row = recordIn(body);
  need(row, `an answer to adding a record has no id: ${JSON.stringify(body).slice(0, 200)}`);
  return row;
};
const errorName = (error: unknown): string =>
  error instanceof Error
    ? `${error.message}${error.cause instanceof Error ? `, ${error.cause.message.slice(0, 80)}` : ''}`
    : 'error';

/** No answer of an app this small comes near it. */
const MOST_BYTES = 20_000_000;
const PATIENCE_MS = 20_000;
/** An answer is read to its end here, so that one that breaks off or never ends is the app's fault. */
const readBody = async (response: Response): Promise<string> => {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MOST_BYTES) throw new Error('it is far too long');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
};

/**
 * Asks a server of the evaluator's own the simplest question there is. When even that takes long,
 * the computer is at fault and not the app that did not answer in time.
 */
export const ownAnswerMs = async (): Promise<number> => {
  const server = createServer((_request, response) => response.end('here'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const started = performance.now();
  await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`).then(readBody);
  server.close();
  return performance.now() - started;
};

/** The list in an answer: the answer itself, or the one that holds records, up to two levels down. */
const rowsIn = (body: Json, depth = 0): Json[] | undefined => {
  if (Array.isArray(body)) return body;
  if (!isRow(body)) return undefined;
  const lists = Object.values(body).filter((value) => Array.isArray(value));
  const direct =
    lists.find((list) => list.some((item) => isRow(item) && item.id !== undefined)) ?? lists[0];
  if (direct !== undefined || depth > 0) return direct;
  for (const value of Object.values(body)) {
    const inner = isRow(value) ? rowsIn(value, depth + 1) : undefined;
    if (inner !== undefined) return inner;
  }
  return undefined;
};

/** The ways a moment is written. The first one that fits what the API shows is used. */
const SHAPES: readonly ((iso: string) => string)[] = [
  (iso) => iso,
  (iso) => `${iso.slice(0, 19)}Z`,
  (iso) => `${iso.slice(0, 19)}+00:00`,
  (iso) => iso.slice(0, 19),
  (iso) => iso.slice(0, 16),
  (iso) => iso.slice(0, 19).replace('T', ' '),
  (iso) => iso.slice(0, 16).replace('T', ' '),
];
const asMoment = (schema: Schema | undefined, at: Date): Json => {
  const iso = at.toISOString();
  const examples = [schema?.example, ...((schema?.examples as unknown[] | undefined) ?? [])];
  const about = String(schema?.description ?? '');
  if (schema?.type === 'integer' || schema?.type === 'number')
    return examples.some((value) => typeof value === 'number' && value < 1e11) ||
      (/second/iu.test(about) && !/milli/iu.test(about))
      ? at.getTime() / 1000
      : at.getTime();
  if (typeof schema?.pattern === 'string') {
    try {
      const pattern = new RegExp(schema.pattern, 'u');
      const fits = SHAPES.find((shape) => pattern.test(shape(iso)));
      if (fits !== undefined) return fits(iso);
    } catch {
      /* a pattern that is none says nothing */
    }
  }
  const template = /Y{4}-M{2}-D{2}[T ]H{2}:M{2}(?::S{2})?(?:\.S{3})?Z?/iu.exec(about)?.[0];
  for (const shown of [...examples, template?.replace(/[YMDHS]/giu, '0')]) {
    if (typeof shown !== 'string') continue;
    const mask = (text: string): string => text.replace(/\d/gu, '0');
    const fits = SHAPES.find((shape) => mask(shape(iso)) === mask(shown));
    if (fits !== undefined) return fits(iso);
  }
  return iso;
};
/** Milliseconds, from a text or from a number of seconds or milliseconds. */
export const instant = (value: Json | undefined): number =>
  typeof value === 'number' ? (value < 1e11 ? value * 1000 : value) : Date.parse(String(value));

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
  /** Everybody with an account in the app. They are made once and stay the same over a restart. */
  readonly people: People;

  constructor(
    base: string,
    concepts: Readonly<Record<string, Concept>>,
    access?: Access,
    people: People = {},
  ) {
    this.base = base;
    this.concepts = concepts;
    this.access = access;
    this.people = people;
  }

  private headersOf(who: Who | Lacking): Record<string, string> {
    if (this.access === undefined) return {};
    if (typeof who === 'object') {
      const { [who.lacks]: _left, ...rest } = (this.access as HeaderAccess).as;
      return rest;
    }
    if (this.access.kind !== 'accounts') return who === 'nobody' ? {} : this.access[who];
    // A browser names the page a change comes from, and an app may refuse one that comes from nowhere.
    const cookies = Object.entries(this.people[who]?.cookies ?? {});
    return {
      origin: new URL(this.base).origin,
      ...(cookies.length === 0
        ? {}
        : { cookie: cookies.map(([name, value]) => `${name}=${value}`).join('; ') }),
    };
  }
  async request(method: string, path: string, body?: Json, who?: Who | Lacking): Promise<Reply> {
    try {
      const response = await fetch(new URL(path, this.base), {
        method,
        headers: { 'content-type': 'application/json', ...this.headersOf(who ?? 'as') },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(PATIENCE_MS),
      });
      const text = await readBody(response);
      const next = /<([^>]+)>\s*;[^,]*\brel="?next\b/iu.exec(
        response.headers.get('link') ?? '',
      )?.[1];
      let parsed: Json;
      try {
        parsed = JSON.parse(text) as Json;
      } catch {
        parsed = text.slice(0, 200);
      }
      const cookies = response.headers.getSetCookie();
      // An app may give a new cookie with any answer, and the old one is no good from then on.
      const member =
        this.access?.kind === 'accounts' && typeof who !== 'object'
          ? this.people[who ?? 'as']
          : undefined;
      if (member !== undefined) keepCookies(member.cookies, cookies);
      return {
        status: response.status,
        body: parsed,
        ...(next === undefined ? {} : { next }),
        ...(cookies.length === 0 ? {} : { cookies }),
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError' && (await ownAnswerMs()) > 2000)
        throw new Broken('this computer is too slow to judge an app on', { cause: error });
      throw new NotMet(`${method} ${path} got no whole answer (${errorName(error)})`);
    }
  }

  private readonly flows = new Map<string, { key: string; pairs: [string, string][] }>();
  /** Notes the status rules among those of the task, since other checks need records in each status. */
  learn(rules: readonly (readonly [string, Rule])[]): void {
    for (const [, rule] of rules)
      if (rule.type === 'flow')
        this.flows.set(rule.in, {
          key: String(rule.field),
          pairs: (rule.allowed as string[][]).flatMap((chain) =>
            chain.slice(1).map((to, at): [string, string] => [chain[at]!, to]),
          ),
        });
  }
  /** For each status a record can have, the shortest way there from the one it starts with. */
  ways(concept: string, key?: string): Map<string, string[]> {
    const flow = this.flows.get(concept);
    const found = new Map<string, string[]>();
    if (flow === undefined || (key !== undefined && flow.key !== key)) return found;
    found.set(flow.pairs[0]![0], []);
    for (const [at, way] of found)
      for (const [from, to] of flow.pairs)
        if (from === at && !found.has(to)) found.set(to, [...way, to]);
    return found;
  }

  /** Sends one of the steps that give somebody an account, and keeps the cookies for them. */
  private async signIn(who: string, path: string, body: Row): Promise<Reply> {
    const { email, password } = body as { email?: string; password: string };
    const reply = await this.request('POST', path, body, 'nobody');
    if (good(reply)) {
      const cookies: Record<string, string> = {};
      keepCookies(cookies, reply.cookies ?? []);
      need(Object.keys(cookies).length > 0, `${path} answered ${reply.status} without a cookie`);
      this.people[who] = { email: email ?? `${who}@people.example`, password, cookies };
    }
    return reply;
  }
  private async invite(by: string, email: string, role: string): Promise<Reply> {
    return await this.request('POST', '/api/auth/invitations', { email, role }, by as Who);
  }
  private async invitation(by: string, email: string, role: string): Promise<string> {
    const reply = await this.invite(by, email, role);
    const token = isRow(reply.body)
      ? [reply.body, ...Object.values(reply.body).filter(isRow)].find(
          (part) => typeof part.token === 'string',
        )?.token
      : undefined;
    need(
      good(reply) && typeof token === 'string',
      `inviting a ${role} answered ${brief(reply)}, without a token`,
    );
    return token;
  }
  /**
   * Makes two organizations and the people the rules are about. Once for all rules, because an app
   * may well limit how many organizations one address can found.
   */
  async enter(): Promise<string> {
    if (this.access?.kind !== 'accounts' || this.people.as !== undefined) return 'nobody signs in';
    const { roles } = this.access;
    for (const side of ['north', 'south']) {
      const reply = await this.signIn(`${side}-admin`, '/api/auth/register', {
        organization_name: `Bench ${side}`,
        name: `Admin ${side}`,
        email: `admin@${side}.example`,
        password: 'correct horse battery 41',
      });
      need(good(reply), `founding an organization answered ${brief(reply)}`);
    }
    for (const [who, by, role] of [
      ['as', 'north-admin', roles.as],
      ['other', 'south-admin', roles.as],
      ['viewer', 'north-admin', roles.viewer],
    ] as const) {
      const email = `${who}@people.example`;
      const reply = await this.signIn(who, '/api/auth/invitations/accept', {
        token: await this.invitation(by, email, role),
        name: `Person ${who}`,
        password: 'another long phrase 57',
      });
      need(good(reply), `accepting an invitation answered ${brief(reply)}`);
    }
    return 'two organizations and three people who were invited';
  }
  /** After a restart: do the cookies still count? Whoever lost theirs signs in again for the rest. */
  async stillIn(): Promise<string> {
    const lost: string[] = [];
    for (const who of ['as', 'other', 'viewer'] as const) {
      const [concept] = Object.keys(this.concepts);
      const reply = await this.request('GET', this.path(concept!), undefined, who);
      if (good(reply)) continue;
      lost.push(who);
      const { email, password } = this.people[who]!;
      await this.signIn(who, '/api/auth/sign-in', { email, password });
    }
    need(lost.length === 0, `${lost.length} of 3 people were signed out by the restart`);
    return 'all three are still signed in';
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
      // One of several forms, of which "nothing" is only one: the first other one is meant.
      const options = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined;
      if (schema.type === undefined && Array.isArray(options)) {
        const parts = options.map((part) => deref(part, depth + 1));
        return { ...parts.find(({ type }) => type !== 'null'), ...schema };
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
        query: Object.fromEntries(
          [item.parameters, (item.get as Record<string, unknown> | undefined)?.parameters]
            .flatMap((some) => (Array.isArray(some) ? some : []))
            .map((parameter) => deref(parameter))
            .filter((parameter) => parameter.in === 'query')
            .map((parameter) => [String(parameter.name), deref(parameter.schema)]),
        ),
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

  at(concept: string): { collection: Collection; names: Record<string, string> } {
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
      new Date((field.past === true ? PAST : BASE) + (block * 28 + offset) * DAY + minute * 60_000);
    if (value === null || (typeof value === 'string' && field.kind !== 'choice'))
      return value as Json;
    if (field.kind === 'date' && typeof value === 'number') {
      const iso = when(value).toISOString();
      return schema?.format === 'date-time' ? iso : iso.slice(0, 10);
    }
    if (field.kind === 'moment' && Array.isArray(value))
      return asMoment(schema, when(value[0] as number, value[1] as number));
    if (field.kind === 'choice' && field.values?.[String(value)] !== undefined)
      return this.choice(concept, key, String(value));
    // Money is often kept as text, so that no part of a cent is lost.
    if (field.kind === 'number' && schema?.type === 'string') return String(value);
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

  async post(concept: string, body: Row, who?: Who): Promise<Reply> {
    return await this.request('POST', this.path(concept), body, who);
  }
  /** Makes a record that has to be accepted. */
  async make(concept: string, set: Record<string, unknown> = {}, block?: number): Promise<Row> {
    const body = await this.body(concept, set, block);
    const reply = await this.post(concept, body);
    need(good(reply), `adding a valid ${concept} answered ${brief(reply)}`);
    const row = madeIn(reply.body);
    this.saved.push({ path: `${this.path(concept)}/${String(row.id)}`, row });
    return row;
  }
  async read(concept: string, id: Json, who?: Who): Promise<Reply> {
    return await this.request('GET', `${this.path(concept)}/${String(id)}`, undefined, who);
  }
  async row(concept: string, id: Json): Promise<Row> {
    const reply = await this.read(concept, id);
    need(good(reply) && isRow(reply.body), `reading a saved ${concept} answered ${brief(reply)}`);
    return recordIn(reply.body) ?? reply.body;
  }
  /** Changes a record the way the API describes: a part of it with PATCH, all of it with PUT. */
  async change(concept: string, id: Json, set: Row, who?: Who): Promise<Reply> {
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
    const reply = await this.request(
      collection.change,
      `${collection.path}/${String(id)}`,
      sent,
      who,
    );
    if (!refused(reply)) this.forget(concept, id);
    return reply;
  }
  private forget(concept: string, id: Json): void {
    const path = `${this.path(concept)}/${String(id)}`;
    const at = this.saved.findIndex((entry) => entry.path === path);
    if (at >= 0) this.saved.splice(at, 1);
  }
  /** Every record of a list, over all its pages. */
  async list(concept: string, query = '', who?: Who): Promise<Row[]> {
    const { collection } = this.at(concept);
    const first = new URL(`${collection.path}${query}`, this.base);
    const size = Object.entries(collection.query).find(([name]) =>
      /^(?:limit|size|per_?page|page_?size|take|max_?results)$/iu.test(name),
    );
    if (size !== undefined)
      first.searchParams.set(
        size[0],
        String(
          size[1].maximum ??
            (size[1].enum === undefined ? 100 : Math.max(...size[1].enum.map(Number))),
        ),
      );
    const rows = new Map<string, Row>();
    let at: URL | undefined = first;
    while (at !== undefined) {
      const reply = await this.request('GET', at.pathname + at.search, undefined, who);
      // Some answer 404 to the page after the last one.
      if (at !== first && !good(reply)) break;
      need(good(reply), `the list of "${concept}" answered ${brief(reply)}`);
      const items = rowsIn(reply.body);
      need(items !== undefined, `the list of "${concept}" is not a list`);
      const before = rows.size;
      for (const row of items.filter(isRow)) rows.set(JSON.stringify(row.id ?? row), row);
      if (rows.size === before) break;
      at = this.pageAfter(at, reply, items.length, rows.size, collection.query);
    }
    return [...rows.values()];
  }
  /** Where the next page is, as the answer or the description of the API says. */
  private pageAfter(
    at: URL,
    reply: Reply,
    count: number,
    sofar: number,
    query: Collection['query'],
  ): URL | undefined {
    const said = new Map<string, Json>();
    const note = (row: Json | undefined): void => {
      if (isRow(row))
        for (const [name, value] of Object.entries(row))
          said.set(name.replace(/_/gu, '').toLowerCase(), value);
    };
    if (isRow(reply.body)) for (const value of Object.values(reply.body)) note(value);
    note(reply.body);
    const named = (pattern: RegExp): string | undefined =>
      Object.keys(query).find((name) => pattern.test(name.replace(/_/gu, '')));
    const go = (name: string, value: Json): URL => {
      const next = new URL(at);
      next.searchParams.set(name, String(value));
      return next;
    };
    const next = said.get('next') ?? said.get('nexturl') ?? said.get('nextlink');
    const link = reply.next ?? (isRow(next) ? next.href : next);
    if (typeof link === 'string' && /^(?:[/?]|https?:)/u.test(link) && URL.canParse(link, at)) {
      const { pathname, search } = new URL(link, at);
      return new URL(pathname + search, this.base);
    }
    if (said.get('hasmore') === false || said.get('hasnext') === false || next === null)
      return undefined;
    const total = ['total', 'totalcount', 'totalitems', 'totalresults']
      .map((name) => said.get(name))
      .find((value) => typeof value === 'number');
    if (total !== undefined && sofar >= total) return undefined;
    const cursors = ['nextcursor', 'nexttoken', 'nextpagetoken', 'endcursor', 'cursor'];
    const cursor = cursors.find((name) => said.has(name));
    if (cursor !== undefined) {
      const value = said.get(cursor)!;
      return value === null || value === ''
        ? undefined
        : go(named(/cursor|token|after/iu) ?? 'cursor', value);
    }
    const page = named(/^(?:page|p|page(?:number|index|no))$/iu);
    if (page !== undefined) {
      const start = query[page]!.default ?? query[page]!.minimum ?? 1;
      return go(page, Number(at.searchParams.get(page) ?? start) + 1);
    }
    const offset = named(/^(?:offset|skip|start|from)$/iu);
    return offset === undefined
      ? undefined
      : go(offset, Number(at.searchParams.get(offset) ?? 0) + count);
  }

  private async mustRefuse(concept: string, body: Row, what: string): Promise<void> {
    const before = (await this.list(concept)).length;
    const reply = await this.post(concept, body);
    need(refused(reply), `${what} was not refused: ${brief(reply)}`);
    need(
      (await this.list(concept)).length === before,
      `${what} was answered with ${reply.status} and saved all the same`,
    );
  }
  /** The same rule for a record that is there already: refused, and left as it was. */
  private async mustRefuseChange(
    concept: string,
    id: Json,
    set: Row,
    what: string,
    revised = true,
  ): Promise<void> {
    const before = await this.row(concept, id);
    const { collection } = this.at(concept);
    const { [revised ? '' : this.name(concept, 'revision', before)]: _left, ...whole } = before;
    const reply = revised
      ? await this.change(concept, id, set)
      : await this.request(
          collection.change,
          `${collection.path}/${String(id)}`,
          collection.change === 'PUT' ? { ...whole, ...set } : set,
        );
    need(refused(reply), `${what} was not refused when a record was changed: ${brief(reply)}`);
    const after = await this.row(concept, id);
    for (const name of Object.keys(before))
      need(
        JSON.stringify(after[name]) === JSON.stringify(before[name]),
        `${what} was refused, but the ${name} of the record changed all the same`,
      );
  }
  private async gone(concept: string): Promise<void> {
    const row = await this.make(concept);
    this.forget(concept, row.id!);
    const reply = await this.request('DELETE', `${this.path(concept)}/${String(row.id)}`);
    need(good(reply), `deleting a ${concept} answered ${brief(reply)}`);
    const after = await this.read(concept, row.id!);
    need(
      after.status === 404 || after.status === 410,
      `reading a deleted ${concept} answered ${brief(after)}`,
    );
    need(
      !(await this.list(concept)).some((item) => item.id === row.id),
      `a deleted ${concept} is still in the list`,
    );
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
    if (kind === 'moment' || kind === 'date') return instant(sent) === instant(got);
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
          need(good(made), `adding a ${name} answered ${brief(made)}`);
          const row = await this.row(name, madeIn(made.body).id!);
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
          const plain = Object.entries(this.concepts[name]!.fields).filter(
            ([, field]) => field.optional !== true,
          );
          const [key, field] = (plain.find(([, { kind }]) => kind === 'text') ??
            plain.find(([, { kind }]) => kind === 'integer' || kind === 'number'))!;
          const own = this.name(name, key);
          const next = this.encode(
            name,
            key,
            field.kind === 'text' ? this.unique(String(field.sample)) : Number(row[own]) + 1,
            0,
          );
          const changed = await this.change(name, row.id!, { [own]: next });
          need(good(changed), `changing the ${key} of a ${name} answered ${brief(changed)}`);
          const now = await this.row(name, row.id!);
          need(
            this.same(name, key, next, now[own]),
            `the ${key} of a ${name} was changed to ${JSON.stringify(next)} and read back as ${JSON.stringify(now[own])}`,
          );
          this.saved.push({ path: `${this.path(name)}/${String(row.id)}`, row: now });
          await this.gone(name);
        }
        return 'saved, read back, listed, changed and deleted';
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
            `${String(value)} as the ${key}`,
          );
        const row = await this.make(concept, { [key]: values[0] });
        for (const value of bad)
          await this.mustRefuseChange(
            concept,
            row.id!,
            { [this.name(concept, key)]: this.encode(concept, key, value, 0) },
            `${String(value)} as the ${key}`,
          );
        return `${values.length} accepted, ${bad.length} refused, when added and when changed`;
      }
      case 'weekday': {
        const key = text('field');
        const row = await this.make(concept);
        // The first day of a block is a Monday, so these are a Tuesday, a Thursday and a Sunday.
        for (const day of [1, 3, 6]) {
          const block = this.newBlock();
          const what = `a ${key} that begins on day ${day + 1} of the week`;
          await this.mustRefuse(concept, await this.body(concept, { [key]: day }, block), what);
          await this.mustRefuseChange(
            concept,
            row.id!,
            { [this.name(concept, key)]: this.encode(concept, key, day, block) },
            what,
          );
        }
        return 'a Monday accepted, three other days refused, when added and when changed';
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
        const row = await this.make(concept);
        for (const [value, what] of [
          ['x'.repeat(max + 1), `a ${key} of ${max + 1} characters`],
          ['', `an empty ${key}`],
        ] as const)
          await this.mustRefuseChange(concept, row.id!, { [this.name(concept, key)]: value }, what);
        return `${max} characters accepted, ${max + 1} and none refused, when added and when changed`;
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
        const late = await this.make(concept);
        await this.mustRefuseChange(
          concept,
          late.id!,
          Object.fromEntries(
            (rule.fields as string[]).map((key) => {
              const own = this.name(concept, key);
              return [own, first[own]!];
            }),
          ),
          'the same values as another record',
        );
        return 'the twin was refused, when added and when changed, and another one accepted';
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
        const row = await this.make(concept, { [key]: parent.id });
        await this.mustRefuseChange(
          concept,
          row.id!,
          { [this.name(concept, key)]: nobody },
          `an unknown ${key}`,
        );
        return 'an unknown one was refused, when added and when changed';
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
        for (const [key, to, what] of [
          [end, 1, 'an end before the start'],
          [start, 5, 'a start after the end'],
        ] as const)
          await this.mustRefuseChange(
            concept,
            mover.id!,
            { [this.name(concept, key)]: this.encode(concept, key, at(to), block) },
            what,
          );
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
        const block = this.newBlock();
        const row = await this.make(concept, span((rule.accept as number[])[0]!), block);
        for (const length of rule.refuse as number[])
          await this.mustRefuseChange(
            concept,
            row.id!,
            {
              [this.name(concept, text('end'))]: this.encode(
                concept,
                text('end'),
                [1, 540 + length],
                block,
              ),
            },
            `${length} minutes`,
          );
        return `${(rule.accept as number[]).join(' and ')} minutes accepted, ${(rule.refuse as number[]).join(', ')} refused, when added and when changed`;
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
          const second = await this.make(concept, span(540, 600), block);
          const now = await this.row(concept, second.id!);
          const own = this.name(concept, text('field'), now);
          await this.mustRefuseChange(
            concept,
            first.id!,
            { [own]: now[own]! },
            'taking the time back once somebody else has it',
          );
          return 'the freed time could be taken again';
        }
        for (const [from, to, what] of [
          [540, 600, 'the same time'],
          [570, 600, 'a time inside another'],
          [510, 630, 'a time around another'],
          [510, 570, 'a time that ends inside another'],
        ] as const)
          await this.mustRefuse(concept, await this.body(concept, span(from, to), block), what);
        // Around midnight, where the two do not even start on the same day.
        const night = (from: number, to: number): Record<string, unknown> => ({
          [text('start')]: [2, from],
          [text('end')]: [2, to],
          [scope]: owner,
        });
        await this.make(concept, night(1440, 1500), block);
        await this.mustRefuse(
          concept,
          await this.body(concept, night(1410, 1470), block),
          'a time that begins the evening before',
        );
        await this.make(concept, span(600, 660), block);
        await this.make(concept, span(480, 540), block);
        const elsewhere = await this.make(concept, span(540, 600, other), block);
        const later = await this.make(concept, span(900, 960), block);
        await this.mustRefuseChange(
          concept,
          later.id!,
          {
            [this.name(concept, text('start'))]: this.encode(
              concept,
              text('start'),
              [1, 570],
              block,
            ),
            [this.name(concept, text('end'))]: this.encode(concept, text('end'), [1, 630], block),
          },
          'moving one onto a taken time',
        );
        await this.mustRefuseChange(
          concept,
          elsewhere.id!,
          { [this.name(concept, scope)]: owner! },
          `moving one to another ${scope} who is taken then`,
        );
        return '8 clashes refused; touching times and another owner accepted';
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
        const own = this.at(concept).names[key];
        const late = (rule.allowed as string[][])[0]!.at(-1)!;
        if (own !== undefined) {
          const reply = await this.post(concept, {
            ...(await this.body(concept)),
            [own]: this.choice(concept, key, late),
          });
          // Refusing it is as good as keeping the record and starting it where all of them start.
          need(
            refused(reply) ||
              (good(reply) &&
                this.isChoice(
                  concept,
                  key,
                  await this.status(concept, key, madeIn(reply.body).id!),
                  text('initial'),
                )),
            `a new one could be added as ${late}: ${brief(reply)}`,
          );
        }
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
        if (rule.closed === true) {
          const ways = this.ways(concept, key);
          const allowed = new Set(this.flows.get(concept)!.pairs.map((pair) => pair.join(' > ')));
          let tried = 0;
          for (const [from, way] of ways)
            for (const to of Object.keys(this.meaning(concept, key).values!)) {
              if (from === to || allowed.has(`${from} > ${to}`)) continue;
              const row = await this.make(concept);
              await this.walk(concept, key, row.id!, way);
              const now = await this.row(concept, row.id!);
              await this.mustRefuseChange(
                concept,
                row.id!,
                { [this.name(concept, key, now)]: this.choice(concept, key, to) },
                `${from} > ${to}`,
              );
              tried += 1;
            }
          return `${allowed.size} changes accepted, all ${tried} others refused`;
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
        for (const other of ((rule.fields as string[] | undefined) ?? []).filter(
          (name) => name !== key,
        )) {
          const word = this.unique('Quagga');
          const hit = await this.make(concept, { [other]: word });
          need(
            JSON.stringify(await search(word.toUpperCase())) === JSON.stringify([hit.id]),
            `searching for what is in the ${other} did not return exactly that record`,
          );
        }
        // Only where the text says which fields are meant, the others are not.
        if (rule.fields !== undefined)
          for (const [other, field] of Object.entries(this.concepts[concept]!.fields)) {
            if (field.kind !== 'text' || (rule.fields as string[]).includes(other)) continue;
            const word = this.unique('Okapi');
            await this.make(concept, { [other]: word });
            need(
              (await search(word)).length === 0,
              `searching also returns a record for what is in its ${other}`,
            );
          }
        need(
          (await search(this.unique('nobody'))).length === 0,
          'a text that is nowhere still finds records',
        );
        return 'exact characters, any case';
      }
      case 'remove': {
        await this.gone(concept);
        return 'gone from the address and the list';
      }
      case 'guard': {
        const parent = await this.make(concept);
        const child = await this.make(text('child'), { [text('link')]: parent.id });
        const reply = await this.request('DELETE', `${this.path(concept)}/${String(parent.id)}`);
        need(refused(reply), `deleting it was not refused: ${brief(reply)}`);
        await this.row(concept, parent.id!);
        await this.row(text('child'), child.id!);
        // A child is one whatever its status is.
        const flow = this.flows.get(text('child'));
        if (flow !== undefined)
          for (const [status, way] of this.ways(text('child'))) {
            if (way.length === 0) continue;
            const parent = await this.make(concept);
            const child = await this.make(text('child'), { [text('link')]: parent.id });
            await this.walk(text('child'), flow.key, child.id!, way);
            const reply = await this.request(
              'DELETE',
              `${this.path(concept)}/${String(parent.id)}`,
            );
            need(
              refused(reply),
              `deleting it was not refused with one that is ${status}: ${brief(reply)}`,
            );
          }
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
        if (rule.missing === 'refused')
          await this.mustRefuseChange(
            concept,
            row.id!,
            { [own]: 'blind text' },
            'a change without a revision',
            false,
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
          const taken = await withdraw(4);
          need(good(taken), `a withdrawal answered ${brief(taken)}`);
          need(
            (await left(item.id!)) === stock - 4,
            `after taking 4 of ${stock} there are ${await left(item.id!)}`,
          );
          for (const count of [0, -3]) {
            const reply = await withdraw(count);
            need(refused(reply), `a withdrawal of ${count} was not refused: ${brief(reply)}`);
          }
          for (const count of [0, -3])
            await this.mustRefuseChange(
              concept,
              madeIn(taken.body).id!,
              { [this.name(concept, amount)]: count },
              `a withdrawal of ${count}`,
            );
          need(
            (await left(item.id!)) === stock - 4,
            'a refused withdrawal still changed the quantity',
          );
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
        const row = await this.row(concept, (await this.make(concept)).id!);
        const list = this.path(concept);
        const one = `${list}/${String(row.id)}`;
        const body = await this.body(concept);
        // Only where the text says that each of the headers is needed, one alone may be missing.
        const lacking =
          rule.each === true && this.access !== undefined && this.access.kind !== 'accounts'
            ? Object.keys(this.access.as).map((lacks) => ({ lacks }))
            : [];
        for (const who of ['nobody', ...lacking] as const)
          for (const [method, path, sent] of [
            ['GET', list, undefined],
            ['POST', list, body],
            ['GET', one, undefined],
            [this.at(concept).collection.change, one, body],
            ['DELETE', one, undefined],
          ] as const) {
            const reply = await this.request(method, path, sent, who);
            need(
              reply.status === 401,
              `${method} ${path === one ? 'of one record ' : ''}without ${typeof who === 'object' ? who.lacks : 'signing in'} answered ${brief(reply)}`,
            );
          }
        need(
          JSON.stringify(await this.row(concept, row.id!)) === JSON.stringify(row),
          'a request from nobody changed a record',
        );
        return 'reading, adding, changing and deleting answered 401';
      }
      case 'clients': {
        const other = 'other';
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
        need(
          !(
            await this.list(concept, `?${own}=${encodeURIComponent(String(row[own]))}`, other)
          ).some((item) => item.id === row.id),
          'another client sees it in the narrowed list',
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
        const viewer = 'viewer';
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
      case 'invited': {
        const { roles } = this.access as AccountAccess;
        for (const who of ['as', 'viewer', 'nobody'] as const) {
          const reply = await this.invite(who, this.unique('x').replace(' ', '@'), roles.as);
          need(refused(reply), `${who === 'nobody' ? 'nobody' : 'a member'} could invite`);
        }
        const token = await this.invitation('north-admin', 'one@people.example', roles.viewer);
        const password = 'a third long phrase 68';
        const accept = async (some: string, name: string): Promise<Reply> =>
          await this.signIn('one', '/api/auth/invitations/accept', { token: some, name, password });
        const made = await accept('made-up-token-that-nobody-was-sent', 'Eve');
        need(refused(made), `a token nobody was sent was accepted: ${brief(made)}`);
        const first = await accept(token, 'One');
        need(good(first), `accepting an invitation answered ${brief(first)}`);
        const again = await accept(token, 'Two');
        need(refused(again), `an invitation could be used twice: ${brief(again)}`);
        return 'only an administrator invites, and each invitation counts once';
      }
      case 'password': {
        // Somebody new, because an app may let each person be signed in only once.
        const { roles } = this.access as AccountAccess;
        const email = 'guest@people.example';
        const password = 'a fourth long phrase 79';
        const made = await this.signIn('guest', '/api/auth/invitations/accept', {
          token: await this.invitation('north-admin', email, roles.viewer),
          name: 'Guest',
          password,
        });
        need(good(made), `accepting an invitation answered ${brief(made)}`);
        const wrong = await this.signIn('guest', '/api/auth/sign-in', {
          email,
          password: `${password} but wrong`,
        });
        need(refused(wrong), `a wrong password was accepted: ${brief(wrong)}`);
        const right = await this.signIn('guest', '/api/auth/sign-in', { email, password });
        need(good(right), `the right password answered ${brief(right)}`);
        const list = await this.request('GET', this.path(concept), undefined, 'guest' as Who);
        need(good(list), `after signing in the list answered ${brief(list)}`);
        return 'the right password signs in and a wrong one does not';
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
        throw new Broken(`unknown rule type ${rule.type}`);
    }
  }
}

/** Runs each rule by itself. A broken harness is thrown, never turned into a result of the app. */
export const runRules = async (
  world: World,
  rules: readonly (readonly [string, Rule])[],
  report: (result: CheckResult) => void = () => undefined,
): Promise<CheckResult[]> => {
  const results: CheckResult[] = [];
  for (const [id, rule] of rules) {
    const result = await world
      .rule(rule)
      .then((detail): CheckResult => ({ id, say: rule.say, status: 'met', detail }))
      .catch((error: unknown): CheckResult => {
        if (!(error instanceof NotMet)) throw error;
        return { id, say: rule.say, status: 'not-met', detail: error.message.slice(0, 400) };
      });
    results.push(result);
    report(result);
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

/** On another, empty folder: is nothing there that was saved in the first one? */
export const compareAbsent = async (
  world: World,
  saved: readonly { path: string; row: Row }[],
): Promise<string> => {
  need(saved.length > 0, 'nothing had been saved, so nothing can be said about where');
  for (const { path, row } of saved) {
    const reply = await world.request('GET', path);
    need(
      !good(reply) || JSON.stringify(reply.body) !== JSON.stringify(row),
      `${path} is there although DATA_DIR named another, empty folder`,
    );
  }
  return `none of ${saved.length} records is there with another folder`;
};

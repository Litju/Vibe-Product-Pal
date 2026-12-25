import type { ImplementationSpecV1 } from '../implementation-spec';
import { entityAccessFor, type SystemAccess } from '../system-access';

/** What a generated app with accounts says about them. Each limit here is a real one. */

const operationWords = {
  list: 'list',
  read: 'read',
  create: 'add',
  update: 'change',
  delete: 'delete',
} as const;

/** Every access rule of the plan in words, one line each. */
export const accessRuleLines = (spec: ImplementationSpecV1, access: SystemAccess): string[] => {
  const labels = new Map(access.roles.map(({ name, label }) => [name, label] as const));
  const people = (roles: readonly string[]) =>
    roles.map((role) => labels.get(role) ?? role).join(', ');
  return spec.dataModel.entities.flatMap((entity) => {
    const rule = entityAccessFor(access, entity.name);
    return [
      `- ${entity.label}: ${entity.operations
        .map((operation) => `${operationWords[operation]}: ${people(rule.allow[operation] ?? [])}`)
        .join('; ')}.`,
      ...(rule.ownRows === undefined
        ? []
        : [
            `  - ${people(rule.ownRows.roles)}: only rows they created (${rule.ownRows.operations.join(', ')}).`,
          ]),
      ...(rule.guards ?? []).map(
        (guard) =>
          `  - \`${guard.field}\` = ${guard.values.join(', ')}: only ${people(guard.roles)}. "${guard.message}"`,
      ),
    ];
  });
};

export const ACCESS_NOT_SUPPORTED: readonly string[] = [
  'Email verification. The app sends no email, so an address is only what someone typed.',
  'Recovering a forgotten password. Nobody but the person can set it, and there is no link to reset it.',
  'Sign-in through another service (OAuth, OpenID Connect, SAML) and passkeys.',
  'A second factor.',
  'One account in several organizations, or switching between them.',
  'A record of who changed what. A row keeps only who created it.',
];

export const accessReadme = (spec: ImplementationSpecV1, access: SystemAccess): string[] => [
  '## Accounts',
  '',
  'Whoever signs up creates an organization and is its administrator. Everyone else joins with an',
  'invitation link that an administrator makes under **Members** and sends themselves: the app sends no',
  'email. A link works once, for one email address, until it expires or is cancelled. Every organization',
  'sees only its own rows. A row of another organization answers `404`.',
  '',
  'What each role may do, checked on the server for every request:',
  '',
  ...accessRuleLines(spec, access),
  '- Members and invitations: Administrator only. The last administrator cannot be removed or demoted.',
  '',
  'The rules are in `server/auth/policy.ts`, and `server/auth/guard.ts` applies them before every `/api`',
  'route. A new route answers `404` until it has a line in `policy.ts`.',
  '',
  '| Variable | Default | Meaning |',
  '| --- | --- | --- |',
  '| `APP_ORIGIN` | unset | The one address people open, for example `https://app.example.com` |',
  '| `TRUSTED_PROXIES` | `0` | How many proxies in front set `X-Forwarded-For` and `X-Forwarded-Host` |',
  '| `SESSION_COOKIE` | unset | `embedded` for an app shown inside a frame of another site |',
  '| `SESSION_IDLE_SECONDS` | `28800` | A session ends after this long without a request |',
  '| `SESSION_MAX_SECONDS` | `604800` | A session ends after this long in any case |',
  '| `INVITATION_SECONDS` | `259200` | How long an invitation link works |',
  '',
  '**On a server**, use https and set `APP_ORIGIN`. Then only that address may send changes, and the session',
  'cookie is `__Host-`, `Secure`, `HttpOnly` and `SameSite=Strict`. Set `TRUSTED_PROXIES` when a proxy is in',
  'front, or every visitor counts as one address and shares the limit on wrong passwords.',
  '',
  '**On your own computer** the app runs over plain http, so the cookie is not `Secure`. Changes are accepted',
  'only when `Origin` names the host of the request. Without `APP_ORIGIN`, plain http works only for',
  '`localhost` and `127.0.0.1`: from another computer nobody can sign in, because anyone on the way could',
  'read the password. To accept that on a network you trust, set `APP_ORIGIN=http://<address>:<port>`.',
  '',
  '`pnpm dev` is for your own computer. It sends the browser `src/`, `public/` and the packages, and never',
  'the database, the server or the other files of this folder.',
  '',
  '**Inside a frame of another site**, such as a hosted preview, browsers withhold `SameSite=Strict` cookies',
  'and nobody can stay signed in. `SESSION_COOKIE=embedded` makes the cookie `SameSite=None; Secure;',
  'Partitioned`: the browser then keeps a separate cookie for each site that embeds the app. It needs https.',
  'Changes from another origin are still refused, because that check does not depend on the cookie.',
  '',
  '`pnpm seed` adds the example rows to an organization that exists. Stop the server, then run it with',
  '`SEED_EMAIL` set to the email of an account. It never creates an account.',
  '',
  'Passwords are hashed with scrypt (N=2^15, r=8, p=3). Session and invitation tokens are stored only as',
  'SHA-256 hashes. Wrong passwords are limited to 10 for an account from one address, 50 for an account and',
  '100 for an address in 15 minutes, and to 10 for changing a password. A refused attempt is not counted',
  'any further.',
  '',
];

export const ACCESS_LIMITS_README: readonly string[] = [
  'Not supported:',
  '',
  ...ACCESS_NOT_SUPPORTED.map((line) => `- ${line}`),
  '',
  'Signing up with an email that has an account says so. Without sending email, the app cannot hide it.',
  'Someone who sends 50 wrong passwords for an account, from five addresses or more, can keep its owner out',
  'for up to 15 minutes. One address alone cannot: it is refused after 10.',
  'Anyone can sign up with any email, because none is checked. Someone who takes an address first keeps its',
  'owner from joining with it.',
  'Checking a password is slow on purpose. Many attempts at once, from many addresses, can keep sign-in busy.',
  'Row ids count up across all organizations, so they hint at how much the whole app is used.',
];

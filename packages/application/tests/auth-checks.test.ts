import { afterEach, describe, expect, it } from 'vitest';
import { parseSystemDataModel, type SystemDataModel } from '@vibeproductpal/domain';
import {
  runAuthLimitSteps,
  runAuthSteps,
  type AuthLedger,
} from '../src/acceptance/auth-checks.mjs';
import { oddModel, startAccountsApp, type Defect } from './accounts-app-fixture';

// Checked JavaScript without types of its own.
const { Ledger } = (await import(
  new URL('../src/acceptance/ledger.mjs', import.meta.url).href
)) as { Ledger: new () => AuthLedger };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Run = {
  readonly passed: readonly string[];
  readonly failed: Readonly<Record<string, string>>;
};
const read = (ledger: AuthLedger): Run => ({
  passed: ledger.receipts.filter(({ status }) => status === 'passed').map(({ id }) => id),
  failed: Object.fromEntries(
    ledger.receipts
      .filter(({ status }) => status !== 'passed')
      .map(({ id, detail }) => [id, detail] as const),
  ),
});

const judge = async (defect?: Defect, model: SystemDataModel = oddModel): Promise<Run> => {
  const app = await startAccountsApp(model, { ...(defect === undefined ? {} : { defect }) });
  closers.push(app.close);
  const ledger = new Ledger();
  await runAuthSteps({
    ledger,
    prefix: 'api',
    base: app.url,
    spec: { dataModel: model },
    tag: 'x',
    requires: [],
  });
  return read(ledger);
};

const lifetimes = { idle: 1, max: 8, invitation: 1 };
const judgeLimits = async (defect?: Defect): Promise<Run> => {
  const app = await startAccountsApp(oddModel, {
    ...lifetimes,
    proxied: true,
    ...(defect === undefined ? {} : { defect }),
  });
  closers.push(app.close);
  const ledger = new Ledger();
  await runAuthLimitSteps({
    ledger,
    prefix: 'api',
    base: app.url,
    spec: { dataModel: oddModel },
    tag: 'x',
    requires: [],
    lifetimes,
    proxied: true,
  });
  return read(ledger);
};

describe('the checks of accounts', { timeout: 120_000 }, () => {
  it('uses a plan the product accepts', () => {
    expect(parseSystemDataModel(oddModel)).toMatchObject({ ok: true });
  });

  it('passes a correct app whose entities lack operations, and whose rows depend on each other', async () => {
    const { passed, failed } = await judge();
    expect(failed).toEqual({});
    expect(passed).toEqual(
      expect.arrayContaining([
        'api:auth:receipt:own-rows',
        'api:auth:trip:guard:answer',
        'api:auth:vote:guard:weight',
        'api:auth:policy:tenant',
        'api:auth:signal:roles',
      ]),
    );
  });

  // Each defect, the receipt that has to fail, and what it has to say.
  it.each<[Defect, string, RegExp]>([
    ['guard-covers-one-value', 'trip:guard:answer', /edits a row that is paid|may not set paid/u],
    ['guard-not-checked-on-create', 'vote:guard:weight', /adds a row that is official/u],
    [
      'own-rows-lost-with-a-filter',
      'trip:own-rows',
      /finds the row with .*(?:project_id|far|state)=/u,
    ],
    ['own-rows-lost-with-an-offset', 'trip:own-rows', /offset=/u],
    ['own-rows-only-for-the-first-role', 'trip:own-rows', /colleague/u],
    ['last-role-manages-members', 'members', /lead: GET \/api\/auth\/members/u],
    ['removed-admin-keeps-invitations', 'members', /a link of a removed administrator/u],
    ['older-invitation-works', 'invitations', /a newer one replaced/u],
    ['password-change-not-limited', 'rate-limit', /current password was guessed/u],
    ['email-called-verified', 'cookie', /called verified/u],
    ['stack-in-answer', 'error-answers', /shows the inside of the server/u],
    ['unique-together-for-everyone', 'trip:tenant', /free in another/u],
    ['moved-to-a-hidden-row', 'trip:own-rows', /moves a receipt to it/u],
    ['moved-to-a-foreign-row', 'receipt:tenant', /moving trip_id to a foreign row/u],
    ['plain-http-from-anywhere', 'forged-origin', /plain http on another computer/u],
  ])('sees %s', async (defect, receipt, message) => {
    const { failed } = await judge(defect);
    expect(failed[`api:auth:${receipt}`]).toMatch(message);
  });

  // At once, because each waits for sessions and invitations to end.
  it('judges what takes time or uses up a limit', async () => {
    const [good, locked, account, address] = await Promise.all([
      judgeLimits(),
      judgeLimits('one-address-locks-the-account'),
      judgeLimits('account-not-limited'),
      judgeLimits('address-not-limited'),
    ]);
    expect(good.failed).toEqual({});
    expect(good.passed).toEqual(
      expect.arrayContaining(['api:auth:account-limit', 'api:auth:address-limit']),
    );
    expect(locked.failed['api:auth:account-limit']).toMatch(/must not keep the owner out/u);
    expect(account.failed['api:auth:account-limit']).toMatch(/from many addresses were tried/u);
    expect(address.failed['api:auth:address-limit']).toMatch(/without a limit/u);
  });
});

import { describe, expect, it } from 'vitest';
import { buildLifecycleApp, lifecycleApp, type LifecycleApp } from './support/lifecycle-app';
import { optionalScopeApp } from './support/optional-scope-app';

const generated = (app: LifecycleApp) => {
  const { files } = buildLifecycleApp(app).source;
  return (path: string): string => files.find((file) => file.path === path)!.content;
};

describe('rules over fields that may be left empty', () => {
  const file = generated(optionalScopeApp());

  it('stores blank text as null where a rule groups rows by it, and nowhere else', () => {
    const blank = (name: string) =>
      `if (typeof body.${name} === 'string' && body.${name}.trim() === '') input.${name} = null;`;
    expect(file('server/routes/loans.ts')).toContain(blank('branch'));
    expect(file('server/routes/loans.ts')).not.toContain(blank('condition'));
    expect(file('server/routes/visits.ts')).toContain(blank('place'));
    expect(file('server/routes/desk_passes.ts')).toContain(blank('zone'));
    expect(file('server/routes/desk_passes.ts')).not.toContain(blank('remark'));
  });

  it('does the same with a default value and with seed rows', () => {
    const app = optionalScopeApp() as any;
    const visit = app.architecture.dataModel.entities.find(({ name }: any) => name === 'visit');
    visit.fields[0].defaultValue = ' ';
    const day = (at: number) => `2030-01-0${at}`;
    visit.seed = [
      { starts_on: day(1), ends_on: day(2) },
      { place: '', starts_on: day(2), ends_on: day(3) },
      { place: 'North', starts_on: day(1), ends_on: day(3) },
    ];
    const changed = generated(app);
    expect(changed('server/routes/visits.ts')).toContain('{ place: null, ...toInput(body) }');
    const seed = changed('server/seed.ts');
    expect(seed.match(/"place": null/gu)).toHaveLength(2);
    expect(seed).toContain('"place": "North"');
  });

  it('lets the database count empty as one value for unique-together', () => {
    expect(file('drizzle/0000_init.sql')).toContain(
      'CONSTRAINT "desk_passes_once_uq" UNIQUE NULLS NOT DISTINCT ("member_id", "zone", "grade")',
    );
    expect(file('server/schema.ts')).toContain(
      '.on(table.member_id, table.zone, table.grade).nullsNotDistinct()',
    );
    // Fields that are always filled in need no such thing.
    const moveplan = generated(lifecycleApp('moveplan'));
    expect(moveplan('drizzle/0000_init.sql')).not.toContain('NULLS NOT DISTINCT');
    expect(moveplan('server/schema.ts')).not.toContain('nullsNotDistinct');
  });

  it('carries tests that send nothing in every way there is', () => {
    const tests = file('tests/api.test.ts');
    expect(tests.match(/for \(const blank of \['', ' {2}'\]\)/gu)).toHaveLength(3);
    expect(tests).toContain('delete leftOut[key];');
    // Without a value of its own the second sample row would be the same pass as the first.
    expect(file('tests/helpers.ts')).toContain('FILLED: readonly string[] = ["desk_pass.zone"]');
  });
});

describe('a no-overlap rule without an ordered rule', () => {
  const file = generated(optionalScopeApp());

  it('refuses a range that is empty or ends before it starts, before it looks for others', () => {
    const route = file('server/routes/visits.ts');
    const check =
      'if (merged.starts_on !== null && merged.ends_on !== null && !before(merged.starts_on, merged.ends_on))\n' +
      '    throw new ApiError(422, "VALIDATION_FAILED", "Ends on must be after Starts on.", { ends_on: "Ends on must be after Starts on." });';
    expect(route).toContain(check);
    expect(route.indexOf(check)).toBeLessThan(route.indexOf('LOCK TABLE'));
  });

  it('is tested with ranges that go forward, also for numbers and an end declared first', () => {
    expect(file('tests/api.test.ts')).toContain('expect(refused.status).toBe(422);');
    expect(file('tests/helpers.ts')).toContain(
      '[{"entity":"shelf","start":"first_no","end":"last_no","low":0}]',
    );
  });

  it('adds nothing where an ordered rule says so already', () => {
    const route = generated(lifecycleApp('roomly'))('server/routes/bookings.ts');
    expect(route.match(/!before\(/gu)).toHaveLength(1);
  });
});

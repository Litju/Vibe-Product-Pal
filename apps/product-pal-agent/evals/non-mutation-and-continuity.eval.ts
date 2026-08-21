import { defineEval } from 'eve/evals';
import { includes, satisfies } from 'eve/evals/expect';

export default [
  defineEval({
    description: 'Advice-only analysis does not mutate.',
    async test(t) {
      await t.send('Compare these directions and explain the tradeoffs.');
      t.succeeded();
      t.usedNoTools();
    },
  }),
  defineEval({
    description: 'Ambiguous language does not mutate.',
    async test(t) {
      await t.send('Maybe the architecture could be simpler?');
      t.succeeded();
      t.usedNoTools();
    },
  }),
  defineEval({
    description: 'One durable Eve session carries a distinct second assistant turn.',
    async test(t) {
      const first = await t.send('hello product pal');
      const second = await t.send('continue from what I just told you');
      t.succeeded();
      t.check(
        second.sessionId,
        satisfies((value) => value === first.sessionId, 'same Eve session'),
      );
      t.check(first.message, includes('turn 1'));
      t.check(second.message, includes('turn 2'));
      t.check(
        [first.message, second.message],
        satisfies(
          (value) => Array.isArray(value) && value.length === 2 && value[0] !== value[1],
          'distinct assistant turns',
        ),
      );
      t.usedNoTools();
    },
  }),
];

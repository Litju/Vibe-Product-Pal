import { expect, it } from 'vitest';
import { globRegExp } from '../src/glob';

it('finds files at the top of the project and in its folders', () => {
  const files = ['package.json', 'src/App.tsx', 'src/entities/loan.tsx', 'a.b/c+d.ts'];
  const found = (pattern: string) => files.filter((file) => globRegExp(pattern).test(file));
  expect(found('**/*')).toEqual(files);
  expect(found('**/*.tsx')).toEqual(files.slice(1, 3));
  expect(found('src/**/*.tsx')).toEqual(files.slice(1, 3));
  expect(found('./src/*')).toEqual(files.slice(1, 3));
  expect(found('*.json')).toEqual(['package.json']);
  expect(found('a.b/c+d.ts')).toEqual(['a.b/c+d.ts']);
  expect(found('ab/c')).toEqual([]);
});

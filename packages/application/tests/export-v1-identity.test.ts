import { describe, expect, it } from 'vitest';
import { ExportService } from '../src';
import {
  createBrainstormArtifact,
  createDesignSceneArtifact,
  createProductPrototypeArtifact,
  createSystemGraphArtifact,
  type JsonValue,
} from '@vibeproductpal/domain';

// Golden values captured from the pre-V2 ExportService (HEAD 48b55b1) for the 11-file V1 source bundle.
// A V1 package must stay byte-identical: same manifest hash and same sha256 for every file.
const GOLDEN = {
  'complete-project-true': {
    manifestHash: '58fd1021e47612514b9631a65276e57f1d6d14e9b9c8adc97f811ab7284bf725',
    files: [
      ['.gitignore', '61022f949eb49fe0ee5b774835be844845b3d71d9001f676d9ac82bd433e49a7'],
      ['README.md', '49bcc57ff23651d07063823aa97bc9a0b8aa21c236694690c2809cf5c55038bb'],
      ['package.json', 'd33d4e70781e12de9b9c26632fa2b772e4a62ee5ce87b01c218647c3208bf645'],
      ['index.html', '2121fd55a50b286090c355d02009826733d9631fc10260287a774b861386a537'],
      ['tsconfig.json', '56408a39654cd1e24d3c32f95ada8e0dd2e1e7502041704a7f48d68b55179ca1'],
      ['vite.config.ts', '0ea84b4e2909b04e4c1cb1b92392a9f85bcb46605472763b15935d3498ba8ed3'],
      ['src/main.tsx', 'deda1aba5c9fc87ab2aee2a2443f7171a3ccfcd000fe123071daf084155ff81d'],
      ['src/App.tsx', '4f51f638b23192ad62cdb517deb8504f2223f5d29ae36c4eee32c38ef670f92b'],
      ['src/product.ts', '0ff7807844ea4b7b919a805b32e56554a0c15dc6cf3409decc57730c6cadcb79'],
      ['src/styles.css', 'b18bfa2a9aa2681def834d88d5bb9c2716c9c1768d91176f0868903358229809'],
      ['tests/product.test.ts', '4183b05790059ccbb22f4df5ae2de84bf48c7a047b2c35ccdc0903cd2a8e9942'],
      ['.vpp/brainstorm.json', 'a8003cb617a3699e0f9786b7937581aa0e0d899c58c0aa8cf0a62a0e686a3b3a'],
      ['.vpp/system.json', 'f51dfbedc3b7e4a55c7b1e71d036b94864bbf700076d7c472398102020413066'],
      ['.vpp/design.json', '31da9c218715ad910c1b7b65d5d2efaa6875c1b009437822e2a85e52561b2bda'],
      ['.vpp/product.json', '5b35596e6ea2265f4e700d6dace1244939c32cb64a6cae0e667d30ac79b22346'],
      ['.vpp/provenance.json', '9c6e39603defbcda558c745230c4465f7294ef64ea35a06889d92160b8e022a2'],
      ['.vpp/manifest.json', '58fd1021e47612514b9631a65276e57f1d6d14e9b9c8adc97f811ab7284bf725'],
      ['.vpp/SHA256SUMS.txt', 'a6c5ae173e0b3251b95243806f404bc8246ff058c296849c2d8a5e2760947990'],
    ],
  },
  'complete-project-false': {
    manifestHash: '92b334a1022f6de71dfcfbc7f7b97fc7727e8832586eb6904e720a3538edde03',
    files: [
      ['.gitignore', '61022f949eb49fe0ee5b774835be844845b3d71d9001f676d9ac82bd433e49a7'],
      ['README.md', '49bcc57ff23651d07063823aa97bc9a0b8aa21c236694690c2809cf5c55038bb'],
      ['package.json', 'd33d4e70781e12de9b9c26632fa2b772e4a62ee5ce87b01c218647c3208bf645'],
      ['index.html', '2121fd55a50b286090c355d02009826733d9631fc10260287a774b861386a537'],
      ['tsconfig.json', '56408a39654cd1e24d3c32f95ada8e0dd2e1e7502041704a7f48d68b55179ca1'],
      ['vite.config.ts', '0ea84b4e2909b04e4c1cb1b92392a9f85bcb46605472763b15935d3498ba8ed3'],
      ['src/main.tsx', 'deda1aba5c9fc87ab2aee2a2443f7171a3ccfcd000fe123071daf084155ff81d'],
      ['src/App.tsx', '4f51f638b23192ad62cdb517deb8504f2223f5d29ae36c4eee32c38ef670f92b'],
      ['src/product.ts', '0ff7807844ea4b7b919a805b32e56554a0c15dc6cf3409decc57730c6cadcb79'],
      ['src/styles.css', 'b18bfa2a9aa2681def834d88d5bb9c2716c9c1768d91176f0868903358229809'],
      ['tests/product.test.ts', '4183b05790059ccbb22f4df5ae2de84bf48c7a047b2c35ccdc0903cd2a8e9942'],
      ['.vpp/brainstorm.json', 'a8003cb617a3699e0f9786b7937581aa0e0d899c58c0aa8cf0a62a0e686a3b3a'],
      ['.vpp/system.json', 'f51dfbedc3b7e4a55c7b1e71d036b94864bbf700076d7c472398102020413066'],
      ['.vpp/design.json', '31da9c218715ad910c1b7b65d5d2efaa6875c1b009437822e2a85e52561b2bda'],
      ['.vpp/product.json', '5b35596e6ea2265f4e700d6dace1244939c32cb64a6cae0e667d30ac79b22346'],
      ['.vpp/provenance.json', '9c6e39603defbcda558c745230c4465f7294ef64ea35a06889d92160b8e022a2'],
      ['.vpp/manifest.json', '92b334a1022f6de71dfcfbc7f7b97fc7727e8832586eb6904e720a3538edde03'],
      ['.vpp/SHA256SUMS.txt', '0fc4b1892eff65a8185c113064fa6d2d81c71b7595d3b5831542c3d5485baa2f'],
    ],
  },
  'clean-source-true': {
    manifestHash: 'ba8b21cf6e11710d04ae0342bfd17c7c3fbb6a55e54498bcd711e19927bd2b06',
    files: [
      ['.gitignore', '61022f949eb49fe0ee5b774835be844845b3d71d9001f676d9ac82bd433e49a7'],
      ['README.md', '49bcc57ff23651d07063823aa97bc9a0b8aa21c236694690c2809cf5c55038bb'],
      ['package.json', 'd33d4e70781e12de9b9c26632fa2b772e4a62ee5ce87b01c218647c3208bf645'],
      ['index.html', '2121fd55a50b286090c355d02009826733d9631fc10260287a774b861386a537'],
      ['tsconfig.json', '56408a39654cd1e24d3c32f95ada8e0dd2e1e7502041704a7f48d68b55179ca1'],
      ['vite.config.ts', '0ea84b4e2909b04e4c1cb1b92392a9f85bcb46605472763b15935d3498ba8ed3'],
      ['src/main.tsx', 'deda1aba5c9fc87ab2aee2a2443f7171a3ccfcd000fe123071daf084155ff81d'],
      ['src/App.tsx', '4f51f638b23192ad62cdb517deb8504f2223f5d29ae36c4eee32c38ef670f92b'],
      ['src/product.ts', '0ff7807844ea4b7b919a805b32e56554a0c15dc6cf3409decc57730c6cadcb79'],
      ['src/styles.css', 'b18bfa2a9aa2681def834d88d5bb9c2716c9c1768d91176f0868903358229809'],
      ['tests/product.test.ts', '4183b05790059ccbb22f4df5ae2de84bf48c7a047b2c35ccdc0903cd2a8e9942'],
      ['.vpp/brainstorm.json', 'a8003cb617a3699e0f9786b7937581aa0e0d899c58c0aa8cf0a62a0e686a3b3a'],
      ['.vpp/system.json', 'f51dfbedc3b7e4a55c7b1e71d036b94864bbf700076d7c472398102020413066'],
      ['.vpp/design.json', '31da9c218715ad910c1b7b65d5d2efaa6875c1b009437822e2a85e52561b2bda'],
      ['.vpp/product.json', '5b35596e6ea2265f4e700d6dace1244939c32cb64a6cae0e667d30ac79b22346'],
      ['.vpp/provenance.json', '9c6e39603defbcda558c745230c4465f7294ef64ea35a06889d92160b8e022a2'],
      ['.vpp/manifest.json', 'ba8b21cf6e11710d04ae0342bfd17c7c3fbb6a55e54498bcd711e19927bd2b06'],
      ['.vpp/SHA256SUMS.txt', 'd735cc4e27b1e90520e4c04cf74f7d708dfc7604c690753f7d1f9847dd2b045c'],
    ],
  },
  'clean-source-false': {
    manifestHash: '39e9276345a20128ed1c36fa1d61d3a0d63530b7434180bf1b50abdcd96a8a2e',
    files: [
      ['.gitignore', '61022f949eb49fe0ee5b774835be844845b3d71d9001f676d9ac82bd433e49a7'],
      ['README.md', '49bcc57ff23651d07063823aa97bc9a0b8aa21c236694690c2809cf5c55038bb'],
      ['package.json', 'd33d4e70781e12de9b9c26632fa2b772e4a62ee5ce87b01c218647c3208bf645'],
      ['index.html', '2121fd55a50b286090c355d02009826733d9631fc10260287a774b861386a537'],
      ['tsconfig.json', '56408a39654cd1e24d3c32f95ada8e0dd2e1e7502041704a7f48d68b55179ca1'],
      ['vite.config.ts', '0ea84b4e2909b04e4c1cb1b92392a9f85bcb46605472763b15935d3498ba8ed3'],
      ['src/main.tsx', 'deda1aba5c9fc87ab2aee2a2443f7171a3ccfcd000fe123071daf084155ff81d'],
      ['src/App.tsx', '4f51f638b23192ad62cdb517deb8504f2223f5d29ae36c4eee32c38ef670f92b'],
      ['src/product.ts', '0ff7807844ea4b7b919a805b32e56554a0c15dc6cf3409decc57730c6cadcb79'],
      ['src/styles.css', 'b18bfa2a9aa2681def834d88d5bb9c2716c9c1768d91176f0868903358229809'],
      ['tests/product.test.ts', '4183b05790059ccbb22f4df5ae2de84bf48c7a047b2c35ccdc0903cd2a8e9942'],
      ['.vpp/brainstorm.json', 'a8003cb617a3699e0f9786b7937581aa0e0d899c58c0aa8cf0a62a0e686a3b3a'],
      ['.vpp/system.json', 'f51dfbedc3b7e4a55c7b1e71d036b94864bbf700076d7c472398102020413066'],
      ['.vpp/design.json', '31da9c218715ad910c1b7b65d5d2efaa6875c1b009437822e2a85e52561b2bda'],
      ['.vpp/product.json', '5b35596e6ea2265f4e700d6dace1244939c32cb64a6cae0e667d30ac79b22346'],
      ['.vpp/provenance.json', '9c6e39603defbcda558c745230c4465f7294ef64ea35a06889d92160b8e022a2'],
      ['.vpp/manifest.json', '39e9276345a20128ed1c36fa1d61d3a0d63530b7434180bf1b50abdcd96a8a2e'],
      ['.vpp/SHA256SUMS.txt', 'd721e9ff56b006ba77283f6433671c0b526c5d47581f4fd7c9f61aa52ce3597e'],
    ],
  },
} as const;

const inputs = () => [
  {
    id: 'snapshot-b',
    projectId: 'project-1',
    arena: 'brainstorm' as const,
    payload: createBrainstormArtifact('project-1', 'Idea') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-s',
    projectId: 'project-1',
    arena: 'system' as const,
    payload: createSystemGraphArtifact('project-1', 'snapshot-b') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-d',
    projectId: 'project-1',
    arena: 'design' as const,
    payload: createDesignSceneArtifact('project-1', 'snapshot-s') as unknown as JsonValue,
    sourceRevision: 1,
  },
  {
    id: 'snapshot-p',
    projectId: 'project-1',
    arena: 'product' as const,
    payload: createProductPrototypeArtifact('project-1', 'snapshot-d') as unknown as JsonValue,
    sourceRevision: 1,
  },
];

describe('V1 export byte identity', () => {
  for (const [key, golden] of Object.entries(GOLDEN)) {
    const [profile, runtime] = key.split(/-(?=true|false$)/u) as [string, string];
    it(`keeps ${key} identical to the pre-V2 output`, () => {
      const result = new ExportService().create(
        'project-1',
        inputs(),
        runtime === 'true',
        profile as 'complete-project' | 'clean-source',
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.artifact).not.toHaveProperty('format');
      expect(result.data.artifact.manifestHash).toBe(golden.manifestHash);
      expect(result.data.files.map((file) => [file.path, file.sha256])).toEqual(golden.files);
    });
  }
});

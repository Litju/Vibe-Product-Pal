import { pathToFileURL } from 'node:url';

/**
 * One Node version authority for the whole repository.
 *
 * VibeProductPal requires Node 24 or newer: the Eve runtime that powers Product
 * Pal refuses to start below it. Without this gate Next boots, serves a page,
 * and only then does Eve die -- which reads as a broken product rather than an
 * unsupported toolchain. Fail here instead, before anything starts.
 */
export const MINIMUM_NODE_MAJOR = 24;

export const nodeMajorFor = (version) => Number.parseInt(version.replace(/^v/u, ''), 10);

export const unsupportedNodeMessage = (version) =>
  [
    '',
    `  VibeProductPal requires Node ${String(MINIMUM_NODE_MAJOR)} or newer. You are running ${version}.`,
    '',
    '  Product Pal runs on Eve, which refuses to start below Node 24. Starting',
    '  anyway would leave you with a web app whose assistant never works.',
    '',
    '  Install Node 24+ (see .nvmrc) and run the command again.',
    '',
  ].join('\n');

export const assertSupportedNode = (version = process.version) => {
  const major = nodeMajorFor(version);
  if (Number.isNaN(major) || major < MINIMUM_NODE_MAJOR)
    throw new Error(unsupportedNodeMessage(version));
};

// Executed directly by the repository's scripts as a preflight gate.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    assertSupportedNode();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

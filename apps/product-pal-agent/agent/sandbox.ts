import { defaultBackend, defineSandbox } from 'eve/sandbox';
import { justbash } from 'eve/sandbox/just-bash';

/**
 * Product Pal has no shell and no file tools: every one of them is disabled, and generated
 * code runs in the product's own isolated sandbox. Eve still opens a sandbox for a
 * conversation, to put the screenshot of a message in. In a container it outlived a window
 * that was closed by force. In this process it ends with the process.
 *
 * Eve normally copies a template that only its own `start` command prepares. The packaged
 * runtime does not use that command, so on a computer without a template every message with
 * a screenshot failed. The template holds nothing Product Pal reads; it starts empty.
 */
const inProcess = () => {
  const backend = justbash({ autoInstall: false });
  return {
    ...backend,
    create: (input: Parameters<typeof backend.create>[0]) =>
      backend.create({ ...input, templateKey: null }),
  };
};

export default defineSandbox({
  backend: process.env.VERCEL ? defaultBackend() : inProcess(),
});

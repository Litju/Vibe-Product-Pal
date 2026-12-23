import { defaultBackend, defineSandbox } from 'eve/sandbox';
import { justbash } from 'eve/sandbox/just-bash';

/**
 * Product Pal has no shell and no file tools: every one of them is disabled, and generated
 * code runs in the product's own isolated sandbox. Eve still opens a sandbox per
 * conversation. In a container it outlived a window that was closed by force, once per
 * conversation, for nothing. In this process it ends with the process.
 */
export default defineSandbox({
  backend: process.env.VERCEL ? defaultBackend() : justbash({ autoInstall: false }),
});

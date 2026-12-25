/** Small helpers for the evaluator's side. Nothing here starts a process. */
export const redact = (text, secrets) =>
  secrets.filter(Boolean).reduce((out, secret) => out.split(secret).join('***'), String(text));

export const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

/** One line without anything that moves a cursor, breaks the line or hides text. */
export const oneLine = (text) =>
  String(text)
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim();

/** Judged output for a terminal: every line is marked, so none can pass for the evaluator's own. */
export const quoted = (text, lines = 3) =>
  String(text)
    .split(/[\r\n\v\f\u0085\u2028\u2029]+/u)
    .map(oneLine)
    .filter(Boolean)
    .slice(-lines)
    .map((line) => `         | ${line}`)
    .join('\n');

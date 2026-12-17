/** Entry: sign in, create account, account security, opening & failure states. */
import { C } from '../lib/tokens.mjs';
import { button, ground, input, orbit, overline, p, plane, segmented, t } from '../lib/base.mjs';
import { appHeader, brandMark, dialog, veil, wordmark } from '../lib/nav.mjs';
import { rosette } from '../lib/artifacts.mjs';
import { circle, g, line, rect, text } from '../lib/svg.mjs';
import { icon } from '../lib/icons.mjs';
import { W, H } from '../lib/shell.mjs';
import { PROJECT_BOARDS } from './projects.mjs';

const authBackdrop = () =>
  g(
    {},
    ground(W, H),
    rect(W / 2 - 560, 40, 1120, 820, { fill: 'url(#g-spot)' }),
    g({ opacity: 0.5 }, rosette(W / 2, H / 2, 330, Array(8).fill('open'), { label: false, inner: 0.985 })),
    brandMark(32, 28),
    wordmark(72, 48),
    t(W - 32, 48, 'Plan · Structure · Design · Preview · Export', 'small', { fill: C.ink4, anchor: 'end' }),
  );

const googleButton = (x, y, w) =>
  g(
    { class: 'btn btn-secondary' },
    rect(x, y, w, 44, { r: 12, fill: C.plane3, stroke: C.line2, cls: 'bg' }),
    circle(x + w / 2 - 78, y + 22, 9, { stroke: C.ink, sw: 1.3 }),
    text(x + w / 2 - 78, y + 26.5, 'G', { size: 11.5, weight: 700, fill: C.ink, anchor: 'middle' }),
    text(x + w / 2 + 12, y + 27, 'Continue with Google', { size: 14, weight: 500, fill: C.ink, anchor: 'middle' }),
  );

const authCard = (mode, o = {}) => {
  const cw = 424;
  const fields = mode === 'signin' ? 2 : 4;
  const ch = 186 + 52 + 62 + 18 + fields * 70 + (o.mismatch ? 20 : 0) + 6 + 62 + 34;
  const x = (W - cw) / 2;
  const y = (H - ch) / 2 + 10;
  const parts = [plane(x, y, cw, ch, { level: 4, r: 22, fill: 'url(#g-float)', stroke: C.line2 })];
  parts.push(brandMark(x + cw / 2 - 20, y + 32, 40));
  parts.push(overline(x + cw / 2, y + 100, 'Private alpha', { anchor: 'middle' }));
  parts.push(text(x + cw / 2, y + 136, 'Welcome to VibeProductPal', { font: 'serif', size: 28, fill: C.ink, anchor: 'middle', ls: -0.3 }));
  parts.push(t(x + cw / 2, y + 162, 'Sign in or create an approved account to continue.', 'small', { fill: C.ink3, anchor: 'middle' }));
  let cy = y + 186;
  parts.push(segmented(x + 32, cy, ['Sign in', 'Create account'], mode === 'signin' ? 0 : 1, { itemW: (cw - 64 - 6) / 2, h: 36 }));
  cy += 52;
  parts.push(googleButton(x + 32, cy, cw - 64));
  cy += 62;
  parts.push(line(x + 32, cy + 0.5, x + cw / 2 - 56, cy + 0.5, { stroke: C.line2 }), line(x + cw / 2 + 56, cy + 0.5, x + cw - 32, cy + 0.5, { stroke: C.line2 }));
  parts.push(text(x + cw / 2, cy + 4.5, 'or with email', { size: 12, fill: C.ink3, anchor: 'middle' }));
  cy += 18;
  const f = [];
  if (mode === 'signup') f.push(['Name', 'Gabriela Ortiz', 'default']);
  f.push(['Email', o.email ?? 'gabriela@studio.example', mode === 'signin' ? 'default' : 'default']);
  f.push(['Password', '••••••••••••', mode === 'signin' ? 'focus' : 'default']);
  if (mode === 'signup') f.push(['Confirm password', '••••••••••', 'focus']);
  f.forEach(([label, value, state]) => {
    parts.push(input(x + 32, cy, cw - 64, { label, value, state, error: mode === 'signup' && label === 'Confirm password' && o.mismatch ? 'Passwords do not match.' : undefined }));
    cy += 70 + (mode === 'signup' && label === 'Confirm password' && o.mismatch ? 20 : 0);
  });
  cy += 6;
  parts.push(button(x + 32, cy, mode === 'signin' ? 'Sign in' : 'Create account', { kind: 'primary', size: 'lg', width: cw - 64, state: o.busy ? 'loading' : 'default' }));
  cy += 62;
  parts.push(t(x + cw / 2, cy + 6, 'Access is limited to approved private-alpha accounts.', 'caption', { fill: C.ink4, anchor: 'middle' }));
  return g({}, parts);
};

const signIn = () => g({}, authBackdrop(), authCard('signin'));
const signUp = () => g({}, authBackdrop(), authCard('signup', { mismatch: true }));

const security = () => {
  const behind = g({}, ...[PROJECT_BOARDS[0].render()]);
  const dw = 540;
  const dh = 262;
  return g(
    {},
    veil(W, H, behind),
    dialog(W - dw - 24, 72, dw, dh, {
      kicker: 'Account',
      title: 'Security',
      close: true,
      desc: 'Add a passkey for faster, phishing-resistant sign-in on this account.',
      body: (x, y, w) =>
        g(
          {},
          rect(x, y + 8, w, 64, { r: 12, fill: C.plane2, stroke: C.line2 }),
          rect(x + 14, y + 22, 36, 36, { r: 10, fill: C.plane4, stroke: C.line }),
          icon('fingerprint-pattern', x + 23, y + 31, 18, { stroke: C.ink }),
          text(x + 62, y + 36, 'Passkeys', { size: 13.5, weight: 600, fill: C.ink }),
          text(x + 62, y + 54, 'Use your device or password manager.', { size: 12, fill: C.ink3 }),
          button(x + w - 14, y + 24, 'Add a passkey', { kind: 'secondary', size: 'sm', icon: 'plus', anchor: 'end' }),
        ),
    }),
    // The avatar that opened it stays lit above the veil.
    g({ transform: 'translate(0 0)' }, appHeaderAvatar()),
  );
};
const appHeaderAvatar = () => g({}, circle(W - 35, 28, 18, { stroke: C.vellum, sw: 1.5 }), circle(W - 35, 28, 15, { fill: 'url(#g-float)', stroke: C.line2 }), text(W - 35, 33.7, 'G', { font: 'serif', size: 15.6, weight: 500, fill: C.ink, anchor: 'middle' }));

const opening = () =>
  g(
    {},
    ground(W, H),
    rect(W / 2 - 400, H / 2 - 300, 800, 600, { fill: 'url(#g-spot)' }),
    orbit(W / 2, H / 2 - 40, 34, { ring: C.line3, dot: 4 }),
    g({ opacity: 0.8 }, rosette(W / 2, H / 2 - 40, 64, Array(8).fill('open'), { label: false, inner: 0.86 })),
    text(W / 2, H / 2 + 74, 'Opening your workspace…', { font: 'serif', italic: true, size: 22, fill: C.ink2, anchor: 'middle' }),
    appHeader(W, { variant: 'projects' }),
  );

const failed = () =>
  g(
    {},
    ground(W, H),
    rect(W / 2 - 400, H / 2 - 300, 800, 600, { fill: 'url(#g-spot)' }),
    orbit(W / 2, H / 2 - 60, 30, { ring: C.ink4, core: C.ink4, animate: false }),
    line(W / 2 - 22, H / 2 - 38, W / 2 + 22, H / 2 - 82, { stroke: C.ink3, sw: 1.4 }),
    text(W / 2, H / 2 + 24, 'Your workspace could not be opened.', { font: 'serif', size: 30, fill: C.ink, anchor: 'middle', ls: -0.3 }),
    p(W / 2, H / 2 + 56, 'Nothing was changed. Try again, or go back to your projects and open it from there.', 'body', { width: 460, fill: C.ink3, lh: 22, anchor: 'middle' }).svg,
    button(W / 2 + 6, H / 2 + 104, 'Try again', { kind: 'primary', size: 'lg', icon: 'rotate-cw' }),
    button(W / 2 - 6, H / 2 + 104, 'Back to projects', { kind: 'quiet', size: 'lg', icon: 'layout-grid', anchor: 'end' }),
    appHeader(W, { variant: 'projects' }),
  );

export const ENTRY_BOARDS = [
  { file: '20-entry-sign-in', group: 'Entry', title: 'Sign in', width: W, height: H, render: signIn },
  { file: '21-entry-create-account', group: 'Entry', title: 'Create account · mismatch error', width: W, height: H, render: signUp },
  { file: '22-entry-account-security', group: 'Entry', title: 'Account · security (passkeys)', width: W, height: H, render: security },
  { file: '23-entry-opening', group: 'Entry', title: 'Opening a workspace', width: W, height: H, render: opening },
  { file: '24-entry-open-failed', group: 'Entry', title: 'Workspace could not open', width: W, height: H, render: failed },
];

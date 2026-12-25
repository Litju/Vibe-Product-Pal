/**
 * The owner's approval of a live run: a signature over exactly what would run. The key that signs
 * stays with the owner. The repository has only its public half, so nobody who can merely run the
 * commands can approve anything, and any later change makes the approval worthless. It is good for
 * a few days and for one ledger, the folder on one computer that counts what the run has used.
 *
 * It guards against mistakes and not against whoever runs the commands: they can change this very
 * check, or use the provider's key without it. Only a limit at the provider stops that.
 */
import { execFileSync } from 'node:child_process';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BENCH, REPOSITORY, sha256, stable } from './files.ts';
import { isInside } from './holdout.ts';
import type { Limits } from './record.ts';

export const OWNER_KEY = 'live/owner-key.pem';

/** Everything that decides what a live run does, what it may use and how it is judged. */
export interface Statement {
  readonly schema: 'vppbench.approval.v2';
  readonly run: string;
  readonly plan: string;
  readonly tasks: Readonly<Record<string, string>>;
  readonly evaluator: string;
  readonly runner: string;
  readonly protocol: string;
  /** The one commit of the product that is tried. */
  readonly product: string;
  /** Where the requests go, and to which model. */
  readonly upstream: string;
  readonly model: string;
  readonly limits: Readonly<Record<string, Limits>>;
  readonly trials: number;
  readonly repeats: number;
  readonly total: Limits;
  /** The one ledger that counts this run. With another or an emptied one nothing is approved. */
  readonly ledger: string;
}
/** From when to when an approval is good. The owner signs this as well. */
export interface Period {
  readonly signedAt: string;
  readonly expires: string;
}
export interface Approval {
  readonly statement: Statement & Period;
  readonly signature: string;
}
/** An approval that was checked here and now. Nothing but `checkApproval` makes one. */
export interface Verified {
  /** Fingerprint of the key that signed it. */
  readonly key: string;
  /** Hash of the statement without its period, so an approval that was renewed is the same one. */
  readonly approval: string;
  readonly statement: Statement & Period;
}
export const DAYS = 3;
const MOST_DAYS = 14;
const DAY = 86_400_000;
const checked = new WeakSet<Verified>();

export const keyPrint = (key: KeyObject): string =>
  sha256(key.export({ type: 'spki', format: 'der' }));

/** Only the committed key counts, so replacing it is a change everybody can see. */
export const ownerKey = (): KeyObject => {
  let text: string;
  try {
    text = execFileSync(
      'git',
      [
        '-C',
        REPOSITORY,
        'show',
        `HEAD:${relative(REPOSITORY, BENCH).replaceAll('\\', '/')}/${OWNER_KEY}`,
      ],
      { encoding: 'utf8', stdio: 'pipe' },
    );
  } catch {
    throw new Error(
      `NO_OWNER_KEY: ${OWNER_KEY} is not committed, so nobody can approve a live run. Nothing was sent.`,
    );
  }
  return createPublicKey(text);
};

/** Makes the owner's key. The private half is encrypted and never enters the repository. */
export const makeOwnerKey = (privateFile: string, passphrase: string): string => {
  const at = resolve(privateFile);
  if (isInside(REPOSITORY, at)) throw new Error('keep the private key outside the repository');
  if (existsSync(at)) throw new Error(`there is a file already: ${at}`);
  if (passphrase.length < 12) throw new Error('the passphrase needs at least 12 characters');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(
    at,
    privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }),
    { mode: 0o600, flag: 'wx' },
  );
  return publicKey.export({ type: 'spki', format: 'pem' }) as string;
};

export const signStatement = (
  statement: Statement,
  privateFile: string,
  passphrase: string,
  { days = DAYS, at = new Date() }: { readonly days?: number; readonly at?: Date } = {},
): Approval => {
  if (!Number.isFinite(days) || days <= 0 || days > MOST_DAYS)
    throw new Error(`an approval is good for at most ${MOST_DAYS} days`);
  const signed = {
    ...statement,
    signedAt: at.toISOString(),
    expires: new Date(at.getTime() + days * DAY).toISOString(),
  };
  return {
    statement: signed,
    signature: sign(
      null,
      Buffer.from(stable(signed)),
      createPrivateKey({ key: readFileSync(privateFile, 'utf8'), passphrase }),
    ).toString('base64'),
  };
};

/** Says why an approval is not good at this moment, or for as long as a trial may take from it. */
const outside = ({ signedAt, expires }: Period, at: Date, minutes: number): string | undefined => {
  const [from, to] = [Date.parse(signedAt), Date.parse(expires)];
  if (!Number.isFinite(from) || !Number.isFinite(to) || to - from > MOST_DAYS * DAY)
    return 'it does not say for which few days it is good';
  // The clocks of two computers are never quite the same.
  if (at.getTime() < from - 10 * 60_000) return `it is only good from ${signedAt}`;
  return at.getTime() + minutes * 60_000 > to ? `it was good until ${expires}` : undefined;
};

/** Refuses anything but the owner's signature under exactly this statement, in its few days. */
export const checkApproval = (
  approval: Approval,
  now: Statement,
  key: KeyObject = ownerKey(),
  at = new Date(),
): Verified => {
  const signed = approval.statement;
  if (
    !verify(null, Buffer.from(stable(signed)), key, Buffer.from(approval.signature ?? '', 'base64'))
  )
    throw new Error("NOT_APPROVED: the signature is not the owner's. Nothing was sent.");
  const { signedAt: _from, expires: _to, ...plain } = signed;
  const changed = (Object.keys(now) as (keyof Statement)[]).filter(
    (name) => stable(signed[name]) !== stable(now[name]),
  );
  if (changed.length > 0 || stable(plain) !== stable(now))
    throw new Error(
      `NOT_APPROVED: changed since the owner signed: ${changed.join(', ') || 'the statement'}. Nothing was sent.`,
    );
  const late = outside(signed, at, 0);
  if (late !== undefined) throw new Error(`NOT_APPROVED: ${late}. Nothing was sent.`);
  const verified = Object.freeze({
    key: keyPrint(key),
    approval: sha256(stable(plain)),
    statement: signed,
  });
  checked.add(verified);
  return verified;
};

/**
 * Refuses what `checkApproval` did not make, what was not signed with the committed key, and what
 * runs out before a trial of this length could end.
 */
export const requireVerified = (
  approved: Verified | undefined,
  minutes: number,
  key?: KeyObject,
  at = new Date(),
): Verified => {
  if (approved === undefined || !checked.has(approved))
    throw new Error(
      "NOT_APPROVED: without a stand-in a trial needs the owner's approval, checked just before. Nothing was sent.",
    );
  if (approved.key !== keyPrint(key ?? ownerKey()))
    throw new Error("NOT_APPROVED: the signature is not the owner's. Nothing was sent.");
  const late = outside(approved.statement, at, minutes);
  if (late !== undefined)
    throw new Error(
      `NOT_APPROVED: ${late}, and this trial may take ${minutes} minutes. Nothing was sent.`,
    );
  return approved;
};

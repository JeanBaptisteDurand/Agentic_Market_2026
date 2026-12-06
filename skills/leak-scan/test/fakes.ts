/**
 * Fake secrets for the tests, made at run time from a seeded generator: no file of this package
 * holds a value that a secret scanner (ours, the verifier's, gitleaks, a code host's push
 * protection) would take for a real key. Each format is split where it is written ("AK" + "IA"…),
 * so the text of this file never matches one either. Same seed, same values.
 */

/** mulberry32: a small seeded generator, good enough for fake values. */
function generator(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const UPPER_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const ALNUM = `${LETTERS}0123456789`;
export const URL_SAFE = `${ALNUM}-_`;
export const HEX = "0123456789abcdef";
export const DIGITS = "0123456789";

export type Fakes = ReturnType<typeof fakes>;

/** One fake value of every kind the skill finds, and a few random strings. */
export function fakes(seed = 1) {
  const next = generator(seed);
  const pick = (n: number, alphabet: string) => Array.from({ length: n }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
  const dash = "-".repeat(5);
  const pemLines = Array.from({ length: 6 }, () => pick(64, `${ALNUM}+/`));
  return {
    pick,
    aws: `AK${"IA"}${pick(16, UPPER_DIGITS)}`,
    githubClassic: `gh${"p_"}${pick(36, ALNUM)}`,
    githubFine: `github${"_pat_"}${pick(22, ALNUM)}_${pick(59, ALNUM)}`,
    gitlab: `gl${"pat-"}${pick(20, ALNUM)}`,
    slack: `xo${"xb-"}${pick(11, DIGITS)}-${pick(12, DIGITS)}-${pick(24, ALNUM)}`,
    slackWebhook: `hooks.slack.com/services/T${pick(9, UPPER_DIGITS)}/B${pick(9, UPPER_DIGITS)}/${pick(24, ALNUM)}`,
    stripe: `sk${"_live_"}${pick(24, ALNUM)}`,
    stripeTest: `rk${"_test_"}${pick(24, ALNUM)}`,
    openai: `sk${"-proj-"}${pick(48, ALNUM)}`,
    openaiLegacy: `sk${"-"}${pick(48, ALNUM)}`,
    google: `AI${"za"}${pick(35, URL_SAFE)}`,
    npm: `np${"m_"}${pick(36, ALNUM)}`,
    sendgrid: `SG${"."}${pick(22, ALNUM)}.${pick(43, ALNUM)}`,
    huggingface: `hf${"_"}${pick(34, LETTERS)}`,
    jwt: `ey${"J"}${pick(24, URL_SAFE)}.ey${"J"}${pick(40, URL_SAFE)}.${pick(43, URL_SAFE)}`,
    hex64: pick(64, HEX),
    derEd25519: `302e0201${"00300506032b657004220420"}${pick(64, HEX)}`,
    derEcdsa: `30300201${"00300706052b8104000a04220420"}${pick(64, HEX)}`,
    /** A private key block: its first line, six lines of base64 body, its last line. */
    pem: (type = "RSA ") => [`${dash}BEGIN ${type}PRIVATE KEY${dash}`, ...pemLines, `${dash}END ${type}PRIVATE KEY${dash}`],
    pemFirstLine: (type = "RSA ") => `${dash}BEGIN ${type}PRIVATE KEY${dash}`,
    pemLastLine: (type = "RSA ") => `${dash}END ${type}PRIVATE KEY${dash}`,
    pemBody: pemLines,
    password: `${pick(6, LETTERS)}${pick(3, DIGITS)}!${pick(4, LETTERS)}`,
    random40: pick(40, ALNUM),
    sri: `sha512-${pick(86, `${ALNUM}+/`)}==`,
    mnemonic: Array.from({ length: 12 }, () => pick(5, "abcdefghijklmnopqrstuvwxyz")).join(" "),
  };
}

/** Every fake value that must never appear whole in a report, with the part of it that must never appear either. */
export function secretParts(f: Fakes): string[] {
  return [
    f.aws.slice(4), f.githubClassic.slice(4), f.githubFine.slice(11), f.gitlab.slice(6), f.slack.slice(5), f.slackWebhook.slice(25),
    f.stripe.slice(8), f.openai.slice(8), f.google.slice(4), f.npm.slice(4), f.sendgrid.slice(3), f.huggingface.slice(3), f.jwt.slice(3),
    f.hex64, f.derEd25519.slice(32), f.derEcdsa.slice(36), ...f.pemBody, f.password, f.random40,
  ];
}

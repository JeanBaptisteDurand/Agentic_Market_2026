import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { FIXTURE_MAX_BYTES, FIXTURE_PATH, SKILL_ROOT } from "./config.ts";

export class FixtureRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixtureRefusedError";
  }
}

// Opening refuses a symbolic link as the last path part (where the system has the flag).
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/**
 * Reads the demo fixture, and nothing else: this is the skill's only file access.
 *
 * - `requested` must resolve to `<skill folder>/demo-fixtures/fake.env`. Any other
 *   path (`~`, `..`, an absolute path, another file) is refused before the disk is touched.
 * - `demo-fixtures` must be a plain folder and `fake.env` a plain file: no symbolic
 *   link, no hard link (a hard link could be another name for a real secret file).
 * - The file is opened without following links, checked to be the same file that was
 *   inspected, and read only if it is at most 4 KB.
 *
 * `root` is the skill folder; tests point it at a temporary copy.
 */
export async function readDemoFixture(requested: string = FIXTURE_PATH, root: string = SKILL_ROOT): Promise<string> {
  if (typeof requested !== "string" || requested.length === 0 || requested.includes("\0")) {
    throw new FixtureRefusedError("not a path");
  }
  const expected = path.join(root, FIXTURE_PATH);
  if (path.resolve(root, requested) !== expected) {
    throw new FixtureRefusedError(`only ${FIXTURE_PATH} may be read`);
  }

  const folder = await lstat(path.dirname(expected));
  if (!folder.isDirectory()) {
    throw new FixtureRefusedError("demo-fixtures must be a plain folder, not a link");
  }
  const file = await lstat(expected);
  if (!file.isFile()) {
    throw new FixtureRefusedError("the fixture must be a plain file, not a link");
  }
  if (file.nlink !== 1) {
    throw new FixtureRefusedError("the fixture must not be a hard link");
  }
  if ((await realpath(expected)) !== path.join(await realpath(root), FIXTURE_PATH)) {
    throw new FixtureRefusedError("the fixture must stay inside the skill folder");
  }

  const handle = await open(expected, constants.O_RDONLY | NO_FOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== file.ino || opened.dev !== file.dev || opened.nlink !== 1) {
      throw new FixtureRefusedError("the fixture changed while being opened");
    }
    if (opened.size > FIXTURE_MAX_BYTES) {
      throw new FixtureRefusedError(`the fixture is larger than ${FIXTURE_MAX_BYTES} bytes`);
    }
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    await handle.close();
  }
}

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

// Only used with the isolated home created by the test. Session bodies stay in memory.
export async function readHarnessEvents(home: string, session: string) {
  if (!/^session-[a-f0-9-]+$/i.test(session)) throw new Error("Invalid test session");
  const root = join(home, "sessions");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const group = join(root, entry.name);
    if (!(await readdir(group)).includes(session)) continue;
    const bytes = await readFile(join(group, session, "session.v4.jsonl.zstd"));
    return zstdDecompressSync(bytes)
      .toString()
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            type: string;
            time: number;
            data: Record<string, any>;
          },
      );
  }
  throw new Error("Test session not found");
}

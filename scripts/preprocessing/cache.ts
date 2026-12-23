import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../../src/contracts";
import { validExtractions } from "../../src/document";
import type { Extraction } from "../../src/types";

export class ChunkCache {
  constructor(private readonly directory: string) {
    if (!directory.trim()) throw new Error("Missing chunk cache directory");
  }

  private file(key: string) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid chunk cache key");
    return join(this.directory, `${key}.json`);
  }

  async get(key: string, text: string): Promise<Extraction[] | undefined> {
    const file = this.file(key);
    let data: string;
    try {
      data = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error("Chunk cache read failed");
    }
    try {
      const { rows, checksum } = JSON.parse(data);
      if (validExtractions(text, rows) && checksum === digest([key, rows])) return rows;
    } catch {
      // Unreadable checkpoint contents are recoverable by extracting the chunk again.
      return;
    }
  }

  async put(key: string, text: string, rows: Extraction[]): Promise<void> {
    const file = this.file(key);
    if (!validExtractions(text, rows)) throw new Error("Invalid chunk cache rows");
    const data = JSON.stringify({ rows, checksum: digest([key, rows]) });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(temp, data, { flag: "wx", mode: 0o600 });
      await rename(temp, file);
    } catch {
      await rm(temp, { force: true }).catch(() => {});
      throw new Error("Chunk cache write failed");
    }
  }
}

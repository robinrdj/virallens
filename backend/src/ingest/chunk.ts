import type { Page } from "./extract.js";

export interface Chunk {
  index: number;
  page: number;
  content: string;
}

export interface ChunkOptions {
  /** Target chunk size in characters (~4 characters per token). */
  targetChars?: number;
  /** Characters of trailing context repeated at the start of the next chunk. */
  overlapChars?: number;
}

const isTableLine = (line: string) => line.startsWith("| ") && line.endsWith(" |");

/**
 * Split pages into chunks for retrieval.
 *
 * - A chunk never spans two pages, so every citation points at one exact page.
 * - Chunks break on line boundaries, so a table row is never cut in half.
 * - When a table continues into a new chunk, its header row is repeated at the
 *   top, so "Pro | $25 | $250" still says which column is which.
 * - Neighbouring chunks overlap a little so a sentence on the boundary isn't lost.
 */
export function chunkPages(pages: Page[], opts: ChunkOptions = {}): Chunk[] {
  const target = opts.targetChars ?? 1200;
  const overlap = opts.overlapChars ?? 200;
  const chunks: Chunk[] = [];

  for (const { page, text } of pages) {
    const lines = splitLongLines(text.split("\n"), target);
    let current: string[] = [];
    let size = 0;
    let tableHeader: string | null = null;

    const flush = () => {
      const body = current.join("\n").trim();
      if (body) chunks.push({ index: chunks.length, page, content: body });
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const prev = lines[i - 1];
      if (isTableLine(line) && !(prev && isTableLine(prev))) tableHeader = line;
      if (!isTableLine(line)) tableHeader = null;

      if (size + line.length + 1 > target && current.length) {
        flush();
        // Start the next chunk with a little overlap from the end of this one.
        const carry: string[] = [];
        let carried = 0;
        for (let j = current.length - 1; j >= 0 && carried < overlap; j--) {
          carry.unshift(current[j]);
          carried += current[j].length + 1;
        }
        current = carry;
        size = carried;
        // Repeat the table header if we're mid-table and it isn't already there.
        if (tableHeader && line !== tableHeader && !current.includes(tableHeader)) {
          current.unshift(tableHeader);
          size += tableHeader.length + 1;
        }
      }
      current.push(line);
      size += line.length + 1;
    }
    flush();
  }
  return chunks;
}

/** Break any single line longer than the target (e.g. a text file with no newlines) at word boundaries. */
function splitLongLines(lines: string[], target: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (line.length <= target) {
      out.push(line);
      continue;
    }
    let rest = line;
    while (rest.length > target) {
      let cut = rest.lastIndexOf(" ", target);
      if (cut < target * 0.5) cut = target;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

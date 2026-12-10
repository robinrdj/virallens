import path from "node:path";
import { createRequire } from "node:module";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { HttpError } from "../auth.js";

/** One page of extracted text. Text files are a single page. */
export interface Page {
  page: number;
  text: string;
}

export type FileKind = "pdf" | "text";

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
// pdfjs requires forward slashes and a trailing "/" even on Windows.
const standardFontDataUrl = path.join(pdfjsRoot, "standard_fonts").replace(/\\/g, "/") + "/";

/** Decide the file type from its bytes and name. Never trust the browser's MIME type. */
export function detectKind(filename: string, bytes: Buffer): FileKind {
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  const ext = path.extname(filename).toLowerCase();
  if ([".txt", ".md", ".markdown", ".csv"].includes(ext) && looksLikeText(bytes)) return "text";
  throw new HttpError(
    415,
    "Unsupported file type. Upload a PDF or a plain-text file (.txt, .md, .csv).",
  );
}

function looksLikeText(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, 4096);
  return !sample.includes(0); // NUL bytes mean binary
}

export async function extractPages(kind: FileKind, bytes: Buffer): Promise<Page[]> {
  if (kind === "text") {
    const text = normalise(bytes.toString("utf8").replace(/^﻿/, ""));
    return text ? [{ page: 1, text }] : [];
  }
  return extractPdf(bytes);
}

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

async function extractPdf(bytes: Buffer): Promise<Page[]> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    // Untrusted files: no XFA forms, no font loading into the runtime.
    // (pdfjs v6 removed the old eval code path, so isEvalSupported no longer exists.)
    enableXfa: false,
    disableFontFace: true,
    standardFontDataUrl,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise.catch((err: Error) => {
      if (err?.name === "PasswordException") {
        throw new HttpError(422, "This PDF is password-protected. Remove the password and upload it again.");
      }
      throw new HttpError(422, "This PDF couldn't be read. It may be damaged.");
    });
    const pages: Page[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str.trim()) continue; // skip spacer items
        items.push({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          w: it.width,
          h: Math.abs(it.transform[3]) || it.height || 10,
        });
      }
      pages.push({ page: n, text: layoutPage(items) });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * Rebuild reading order from positioned text so tables keep their rows.
 * Items on the same baseline form a line; a wide horizontal gap between
 * items becomes a " | " column break. Consecutive lines with column breaks
 * are emitted as a Markdown-style table so the model can read rows and columns.
 */
export function layoutPage(items: Item[]): string {
  if (!items.length) return "";
  // Top of page first, then left to right.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Item[][] = [];
  for (const it of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - it.y) <= Math.min(line[0].h, it.h) * 0.5) line.push(it);
    else lines.push([it]);
  }

  const rendered = lines.map((line) => {
    line.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    let cell = "";
    let prevEnd: number | null = null;
    for (const it of line) {
      const gap = prevEnd === null ? 0 : it.x - prevEnd;
      if (prevEnd !== null && gap > it.h * 1.5) {
        cells.push(cell.trim());
        cell = "";
      } else if (prevEnd !== null && gap > it.h * 0.15 && !cell.endsWith(" ") && !it.str.startsWith(" ")) {
        cell += " ";
      }
      cell += it.str;
      prevEnd = it.x + it.w;
    }
    cells.push(cell.trim());
    return cells.filter(Boolean);
  });

  const out: string[] = [];
  for (let i = 0; i < rendered.length; i++) {
    const cells = rendered[i];
    const isRow = cells.length >= 2;
    const neighbourIsRow = (rendered[i - 1]?.length ?? 0) >= 2 || (rendered[i + 1]?.length ?? 0) >= 2;
    out.push(isRow && neighbourIsRow ? `| ${cells.join(" | ")} |` : cells.join("  "));
  }
  return normalise(out.join("\n"));
}

function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const textChars = (p: Page) => p.text.replace(/\s/g, "").length;

/** True when a PDF yielded (almost) no text at all, e.g. a scan. We don't OCR. */
export function looksScanned(pages: Page[]): boolean {
  return pages.length > 0 && pages.reduce((n, p) => n + textChars(p), 0) < 20;
}

/** Pages with no readable text (often scanned pages inside an otherwise digital PDF). */
export function emptyPageNumbers(pages: Page[]): number[] {
  return pages.filter((p) => textChars(p) < 3).map((p) => p.page);
}

import crypto from "node:crypto";
import { config } from "../config.js";
import { geminiEmbedder } from "./gemini.js";

/** All stored vectors have this many dimensions (the column is vector(1024)). */
export const EMBEDDING_DIMS = 1024;

export type InputType = "document" | "query";

export interface Embedder {
  /** Stored with every chunk. Vectors from different models must never be compared. */
  readonly model: string;
  /** True for the offline stand-in, so the UI and logs can say so. */
  readonly isStandIn: boolean;
  embed(texts: string[], type: InputType): Promise<number[][]>;
}

const BATCH = 64;

async function postJson(url: string, apiKey: string, body: unknown): Promise<unknown> {
  // Retry rate limits and server errors with backoff; give up on other client errors.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 3) {
      // Don't include the response body: it may echo document text.
      throw new Error(`Embedding request failed with HTTP ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
}

async function inBatches(texts: string[], fn: (batch: string[]) => Promise<number[][]>) {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) out.push(...(await fn(texts.slice(i, i + BATCH))));
  return out;
}

interface EmbeddingResponse {
  data: { embedding: number[]; index: number }[];
}

function ordered(res: unknown, expected: number): number[][] {
  const data = [...(res as EmbeddingResponse).data].sort((a, b) => a.index - b.index);
  if (data.length !== expected) throw new Error("Embedding response had the wrong number of vectors");
  for (const d of data) {
    if (d.embedding.length !== EMBEDDING_DIMS) throw new Error(`Expected ${EMBEDDING_DIMS}-dim embeddings`);
  }
  return data.map((d) => d.embedding);
}

/** Voyage AI (Anthropic's recommended provider). Keys come from MongoDB Atlas. */
export function voyageEmbedder(apiKey: string, model: string, baseUrl: string): Embedder {
  return {
    model: `voyage:${model}`,
    isStandIn: false,
    embed: (texts, type) =>
      inBatches(texts, async (batch) =>
        ordered(
          await postJson(`${baseUrl}/embeddings`, apiKey, {
            input: batch,
            model,
            input_type: type,
            output_dimension: EMBEDDING_DIMS,
          }),
          batch.length,
        ),
      ),
  };
}

/** OpenAI embeddings, shortened to 1024 dimensions. */
export function openaiEmbedder(apiKey: string, model: string, baseUrl: string): Embedder {
  return {
    model: `openai:${model}`,
    isStandIn: false,
    embed: (texts) =>
      inBatches(texts, async (batch) =>
        ordered(
          await postJson(`${baseUrl}/embeddings`, apiKey, { input: batch, model, dimensions: EMBEDDING_DIMS }),
          batch.length,
        ),
      ),
  };
}

/**
 * OFFLINE STAND-IN, not a real embedding model.
 * Hashes words and word pairs into a 1024-dim vector, so texts that share words
 * score as similar. It does not understand meaning ("cancel" won't match
 * "terminate"). Used only until a real API key is configured, so the whole
 * pipeline can run and be tested without network access.
 */
export function localHashEmbedder(): Embedder {
  return {
    model: "local:hash-v1",
    isStandIn: true,
    async embed(texts) {
      return texts.map(hashEmbed);
    },
  };
}

const STOP = new Set(
  "a an and are as at be by for from has have in is it its of on or that the this to was were will with what which who how when where do does did can i you we they".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}$%.]+/gu) ?? [])
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t && !STOP.has(t));
}

function hashEmbed(text: string): number[] {
  const v = new Float64Array(EMBEDDING_DIMS);
  const toks = tokenize(text);
  const add = (feature: string, weight: number) => {
    const h = crypto.createHash("md5").update(feature).digest();
    const idx = h.readUInt32LE(0) % EMBEDDING_DIMS;
    v[idx] += (h[4] & 1 ? 1 : -1) * weight;
  };
  toks.forEach((t, i) => {
    add(t, 1);
    if (i > 0) add(`${toks[i - 1]} ${t}`, 0.5);
  });
  const norm = Math.hypot(...v) || 1;
  return Array.from(v, (x) => x / norm);
}

/**
 * Pick the embedder from config. EMBEDDING_PROVIDER forces one; otherwise
 * EMBEDDING_API_KEY means Voyage, and GEMINI_API_KEY alone means Gemini.
 * Production refuses to run on the stand-in.
 */
export function createEmbedder(): Embedder {
  const key = config.embeddingApiKey;
  let named = config.embeddingProvider;
  if ((named === "voyage" || named === "openai") && !key) {
    console.warn(`[embeddings] EMBEDDING_PROVIDER=${named} but EMBEDDING_API_KEY is empty; choosing from the keys that are set.`);
    named = undefined;
  }
  const provider = named ?? (key ? "voyage" : config.geminiApiKey ? "gemini" : "local");
  if (provider === "gemini" && (key ?? config.geminiApiKey)) {
    return geminiEmbedder(key ?? config.geminiApiKey!, config.embeddingModel ?? "gemini-embedding-2");
  }
  if (key && provider === "voyage") {
    return voyageEmbedder(key, config.embeddingModel ?? "voyage-4", config.embeddingBaseUrl ?? "https://ai.mongodb.com/v1");
  }
  if (key && provider === "openai") {
    return openaiEmbedder(
      key,
      config.embeddingModel ?? "text-embedding-3-small",
      config.embeddingBaseUrl ?? "https://api.openai.com/v1",
    );
  }
  if (config.isProd) {
    throw new Error("Set GEMINI_API_KEY or EMBEDDING_API_KEY in production. The local stand-in is for development only.");
  }
  console.warn("[embeddings] No embedding key set: using the offline word-hash STAND-IN. Retrieval quality is limited.");
  return localHashEmbedder();
}

/** Serialise for pgvector: '[0.1,0.2,...]'. */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

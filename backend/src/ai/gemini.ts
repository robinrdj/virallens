import { GoogleGenAI } from "@google/genai";
import { EMBEDDING_DIMS, type Embedder } from "./embeddings.js";
import {
  DRAFT_JSON_SCHEMA,
  SYSTEM_PROMPT,
  buildUserMessage,
  draftSchema,
  type Answerer,
  type Turn,
} from "./answerer.js";

/*
 * Google Gemini, through the official @google/genai SDK (Interactions API for
 * answers, embedContent for embeddings). Works on the free tier.
 *
 * PRIVACY NOTE: on Google's free (unpaid) tier, Google may use submitted content
 * to improve its products and human reviewers may read it. Use a paid (billing-
 * enabled) project for real private documents. See README, "Biggest risks".
 */

function isRetryable(err: unknown): boolean {
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  return status === 429 || (typeof status === "number" && status >= 500);
}

/** Free-tier limits are low, so back off and retry on 429s instead of failing the upload. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts - 1 || !isRetryable(err)) throw err;
      const wait = 1000 * 2 ** i;
      const status = (err as { status?: number })?.status ?? "?";
      console.warn(`[gemini] HTTP ${status} (rate limit or server error); retrying in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

function historyText(history: Turn[]): string {
  if (!history.length) return "";
  const lines = history.map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`);
  return `Earlier in this conversation (for context only; answer only from the sources below):\n${lines.join("\n")}\n\n`;
}

export function geminiAnswerer(apiKey: string, model: string): Answerer {
  const ai = new GoogleGenAI({ apiKey });
  return {
    model: `gemini:${model}`,
    isStandIn: false,
    async answer(question, history, sources) {
      const interaction = await withRetry(() =>
        ai.interactions.create({
          model,
          system_instruction: SYSTEM_PROMPT,
          input: historyText(history) + buildUserMessage(question, sources),
          response_format: { type: "text", mime_type: "application/json", schema: DRAFT_JSON_SCHEMA },
          generation_config: { thinking_level: "low", max_output_tokens: 8192 },
          // Don't keep this request on Google's side for later retrieval.
          store: false,
        }),
      );
      const text = interaction.output_text ?? "";
      if (!text.trim()) throw new Error("Gemini returned no output");
      const parsed = draftSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error("Gemini returned an answer in an unexpected shape");
      return { kind: "draft", draft: parsed.data };
    },
  };
}

const EMBED_BATCH = 20;

export function geminiEmbedder(apiKey: string, model: string): Embedder {
  const ai = new GoogleGenAI({ apiKey });
  return {
    model: `gemini:${model}`,
    isStandIn: false,
    async embed(texts, type) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const batch = texts.slice(i, i + EMBED_BATCH).map((t) =>
          // gemini-embedding-2 takes the task as a text prefix instead of a taskType option.
          type === "query" ? `task: question answering | query: ${t}` : `title: none | text: ${t}`,
        );
        const res = await withRetry(() =>
          ai.models.embedContent({
            model,
            // One Content per text, so each gets its own vector.
            contents: batch.map((text) => ({ parts: [{ text }] })),
            config: { outputDimensionality: EMBEDDING_DIMS },
          }),
        );
        const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
        if (vectors.length !== batch.length || vectors.some((v) => v.length !== EMBEDDING_DIMS)) {
          throw new Error("Gemini returned an unexpected number or size of embeddings");
        }
        out.push(...vectors);
      }
      return out;
    },
  };
}

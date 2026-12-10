import { GoogleGenAI } from "@google/genai";
import { EMBEDDING_DIMS, type Embedder } from "./embeddings.js";
import {
  DRAFT_JSON_SCHEMA,
  ProviderBusyError,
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

/**
 * The free tier is often rate-limited (429) or overloaded (503), so back off
 * and retry. If it's still busy after the last attempt, throw ProviderBusyError
 * so the user gets a clear "try again shortly" message.
 */
async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err)) throw err;
      if (i >= attempts - 1) throw new ProviderBusyError(err);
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
    async answer(question, history, sources, scope) {
      const interaction = await withRetry(
        () =>
          ai.interactions.create(
            {
              model,
              system_instruction: SYSTEM_PROMPT,
              input: historyText(history) + buildUserMessage(question, sources, scope),
              response_format: { type: "text", mime_type: "application/json", schema: DRAFT_JSON_SCHEMA },
              // Medium thinking: summaries and counts across a document need some reasoning.
              generation_config: { thinking_level: "medium", max_output_tokens: 16384 },
              // Don't keep this request on Google's side for later retrieval.
              store: false,
            },
            // Our own retry loop (logged) replaces the SDK's silent one.
            { timeout: 90_000, maxRetries: 0 },
          ),
        5,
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

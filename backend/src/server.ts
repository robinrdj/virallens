import { config } from "./config.js";
import { openDb } from "./db/index.js";
import { createApp } from "./app.js";
import { createEmbedder } from "./ai/embeddings.js";
import { createAnswerer } from "./ai/answerer.js";
import { reembedStaleChunks } from "./documents.js";

const db = await openDb();
const embedder = createEmbedder();
const answerer = createAnswerer();

// If the embedding model changed (e.g. a real key replaced the stand-in),
// bring existing chunks up to date before serving searches.
const updated = await reembedStaleChunks(db, embedder);
if (updated) console.log(`[embeddings] Re-embedded ${updated} chunks with ${embedder.model}`);

const app = createApp({ db, embedder, answerer });

app.listen(config.port, () => {
  console.log(
    `API listening on http://localhost:${config.port} ` +
      `(database: ${db.kind}, embeddings: ${embedder.model}, answers: ${answerer.model})`,
  );
});

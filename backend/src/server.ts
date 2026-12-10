import { config } from "./config.js";
import { openDb } from "./db/index.js";
import { createApp } from "./app.js";

const db = await openDb();
const app = createApp({ db });

app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port} (database: ${db.kind})`);
});

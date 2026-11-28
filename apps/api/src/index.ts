import { createApp } from "./app";
import { createDatabase } from "./db";

const port = Number(process.env.PORT || 3001);
const db = await createDatabase();
const app = createApp(db);

app.listen(port);
console.log(`Budget API listening on http://localhost:${port}`);

const shutdown = async () => {
  await db.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

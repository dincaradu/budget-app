import { createApp } from "./app";
import { createDatabase } from "./db";
import { startBnrAutoSync } from "./services/bnr";

async function connectDatabaseWithRetry(maxAttempts = 15, delayMs = 2000) {
  const url = process.env.DATABASE_URL ?? "";
  const isSqlite = url.startsWith("sqlite:") || url === ":memory:";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await createDatabase();
    } catch (error) {
      if (isSqlite || attempt === maxAttempts) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `Database connection attempt ${attempt}/${maxAttempts} failed (${message}). Retrying in ${delayMs}ms...`
      );
      await Bun.sleep(delayMs);
    }
  }

  throw new Error("Failed to connect to database");
}

const port = Number(process.env.PORT || 3001);
const hostname = process.env.HOST || "0.0.0.0";
const db = await connectDatabaseWithRetry();
const app = createApp(db);

app.listen({ port, hostname });
console.log(`Budget API listening on http://${hostname}:${port}`);

const stopBnrSync = startBnrAutoSync(db);

const shutdown = async () => {
  stopBnrSync();
  await db.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

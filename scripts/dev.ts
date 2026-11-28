const apiProc = Bun.spawn(["bun", "run", "--cwd", "apps/api", "dev"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

const webProc = Bun.spawn(["bun", "run", "--cwd", "apps/web", "dev"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

function shutdown() {
  apiProc.kill();
  webProc.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await Promise.race([apiProc.exited, webProc.exited]);
shutdown();

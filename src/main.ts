import { environment, localToken } from "./config";
import { Graph } from "./graph";
import { api } from "./http";
import { engine } from "./database";
import { Fault } from "./contracts";
import { explorer } from "./explorer";
import { buildWeb } from "../scripts/web";

async function main() {
  const settings = await environment();
  const assets = await buildWeb();
  const admin = settings.admin ?? (await localToken());
  const graph = await Graph.open(settings.graph);
  const site = explorer(assets, api(graph, { admin, readersFile: settings.readersFile }));
  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: settings.port,
      maxRequestBodySize: 2_000_000,
      idleTimeout: 120,
      fetch: site.fetch,
    });
  } catch (error) {
    await graph.close();
    throw error;
  }
  const worker = () => graph.embeddings.drain().catch(() => console.error("Embedding worker will retry"));
  let running: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | undefined;
  if (settings.graph.inference) {
    running = worker();
    timer = setInterval(() => {
      running = worker();
    }, 1500);
  }
  let sweep: Promise<unknown> | undefined;
  const review = () => {
    if (!sweep)
      sweep = graph
        .promoteReady()
        .catch(() => console.error("Schema evaluation will retry"))
        .finally(() => {
          sweep = undefined;
        });
  };
  review();
  const governanceTimer = setInterval(review, 30_000);
  console.log(
    `kg-next ${server.url} graph=${settings.graph.graph} surrealdb=${engine} inference=${settings.graph.inference ? "enabled" : "offline"}`,
  );
  if (!settings.admin) console.log("Local administrator credential is stored in data/admin-token");
  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    clearInterval(governanceTimer);
    await server.stop(false);
    await Promise.all([running, sweep]);
    await site.close();
    await graph.close();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // Child-process smoke tests can request an orderly shutdown via stdin.
  if (process.argv.includes("--stop-on-eof")) {
    for await (const _ of Bun.stdin.stream()) {
      /* wait for parent */
    }
    await stop();
  }
}
main().catch((error) => {
  const safe =
    error instanceof Fault || (error instanceof Error && error.message.startsWith("Invalid settings:"));
  console.error(
    "Startup failed:",
    safe ? error.message : error instanceof Error ? error.name : "unknown error",
  );
  process.exitCode = 1;
});

import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { buildWeb } from "./web";

// NAPI-RS selects its .node file with createRequire at runtime. Bun's bundler
// needs a literal require to place that platform's binary in the executable.
const abi =
  process.platform === "win32"
    ? "-msvc"
    : process.platform === "linux"
      ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } })?.header
          ?.glibcVersionRuntime
        ? "-gnu"
        : "-musl"
      : "";
const target = `@surrealdb/node-native-${process.platform}-${process.arch}${abi}`;
const binding = require.resolve(target);
if (!binding.endsWith(".node")) throw new Error("Missing native engine for " + target);
await mkdir("dist", { recursive: true });
const web = await buildWeb();
const result = await Bun.build({
  root: process.cwd(),
  entrypoints: ["./src/main.ts"],
  target: "bun",
  compile: { outfile: resolve("dist", process.platform === "win32" ? "kg-next.exe" : "kg-next") },
  plugins: [
    {
      name: "embedded-explorer",
      setup(build) {
        build.onLoad({ filter: /[\\/]scripts[\\/]web\.ts$/ }, () => ({
          loader: "js",
          contents: "export async function buildWeb() { return " + JSON.stringify(web) + " }",
        }));
      },
    },
    {
      name: "embedded-surreal",
      setup(build) {
        build.onLoad({ filter: /[\\/]node-native[\\/]dist[\\/]index\.js$/ }, () => ({
          loader: "js",
          contents: `export const {SurrealNodeEngine, NotificationReceiver, QueryStream} = require(${JSON.stringify(binding)});`,
        }));
      },
    },
  ],
});
if (!result.success) throw new AggregateError(result.logs, "Build failed");
console.log(result.outputs[0]!.path);

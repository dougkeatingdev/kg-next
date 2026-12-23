import { join } from "node:path";

// Build in memory from source. The executable replaces this module with
// these same assets at compile time, so it never needs Node or a package tree.
export async function buildWeb() {
  const root = join(import.meta.dir, "..");
  const css = Bun.spawn(
    [process.execPath, "node_modules/@tailwindcss/cli/dist/index.mjs", "-i", "web/style.css", "--minify"],
    { cwd: root, stdout: "pipe", stderr: "inherit" },
  );
  const [html, result, styles, font] = await Promise.all([
    Bun.file(join(root, "web/index.html")).text(),
    Bun.build({
      entrypoints: [join(root, "web/main.tsx")],
      target: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    }),
    new Response(css.stdout).text(),
    Bun.file(require.resolve("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")).arrayBuffer(),
  ]);
  if ((await css.exited) !== 0 || !styles) throw new Error("Explorer stylesheet build failed");
  if (!result.success || result.outputs.length !== 1)
    throw new AggregateError(result.logs, "Explorer build failed");
  return {
    "/": html,
    "/explorer.js": await result.outputs[0]!.text(),
    "/explorer.css": styles.replace(
      "inter.woff2",
      "data:font/woff2;base64," + Buffer.from(font).toString("base64"),
    ),
  };
}

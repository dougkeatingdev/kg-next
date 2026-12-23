import { api } from "./http";
import { createSampleGraph } from "./sample";
import type { buildWeb } from "../scripts/web";

const types = {
  "/": "text/html",
  "/explorer.css": "text/css",
  "/explorer.js": "text/javascript",
};

export function explorer(assets: Awaited<ReturnType<typeof buildWeb>>, live: ReturnType<typeof api>) {
  // Only the explicit sample routes can reach this private, offline graph.
  // No live grant is issued to the page, and no sample credential goes to the live API.
  const token = crypto.randomUUID();
  let sample: ReturnType<typeof createSampleGraph> | undefined;
  return {
    async fetch(request: Request) {
      const { pathname } = new URL(request.url);
      if (request.method === "GET" && Object.hasOwn(types, pathname)) {
        const key = pathname as keyof typeof types;
        return new Response(assets[key], {
          headers: {
            "Content-Type": types[key] + "; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src data:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-cache",
          },
        });
      }
      if (
        request.method === "POST" &&
        ["/sample/query", "/sample/ask", "/sample/schema/view"].includes(pathname)
      ) {
        try {
          const graph = await (sample ??= createSampleGraph().catch((error) => {
            sample = undefined;
            throw error;
          }));
          const body = await request.text();
          return api(graph, { admin: token })(
            new Request("http://localhost/v1/" + pathname.slice(8), {
              method: "POST",
              body,
              headers: {
                "Content-Type": request.headers.get("content-type") ?? "",
                Authorization: "Bearer " + token,
              },
            }),
          );
        } catch {
          return Response.json({ error: "Unable to open the sample graph" }, { status: 503 });
        }
      }
      return live(request);
    },
    async close() {
      await (await sample)?.close();
    },
  };
}

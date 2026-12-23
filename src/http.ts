import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { check, extractionSchema, Fault, scopeId } from "./contracts";
import { Graph, proof } from "./graph";
import { engine } from "./database";
import { profile } from "./profile";

type Grant = { admin: boolean; scopes: string[]; epoch: number };
type Access = { admin: string; readersFile?: string };
const readers = z.array(
  z.strictObject({
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    scopes: z.array(scopeId).min(1).max(16),
    epoch: z.number().int().nonnegative(),
  }),
);
const sha = (token: string) => createHash("sha256").update(token).digest();

async function authorize(token: string, request: Request, access: Access): Promise<Grant> {
  check(token.length >= 24 && token.length <= 256, "Authentication required", 401);
  const hash = sha(token);
  if (timingSafeEqual(hash, sha(access.admin))) {
    const scopes = (request.headers.get("X-KG-Scopes") ?? "public")
      .split(",")
      .map((s) => scopeId.parse(s.trim()));
    return { admin: true, scopes, epoch: 0 };
  }
  if (access.readersFile) {
    let matches;
    try {
      matches = readers
        .parse(JSON.parse(await readFile(access.readersFile, "utf8")))
        .filter((r) => timingSafeEqual(hash, Buffer.from(r.tokenHash, "hex")));
    } catch {
      throw new Fault(403, "Access configuration unavailable");
    }
    if (matches.length === 1) {
      const { scopes, epoch } = matches[0]!;
      return { admin: false, scopes, epoch };
    }
  }
  throw new Fault(401, "Authentication required");
}

function snapshots(secret: string, graph: string, token: string, grant: Grant) {
  const key = sha(secret);
  const aad = Buffer.from(JSON.stringify([graph, sha(token).toString("hex"), grant]));
  return {
    seal(k: number) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const revision = Buffer.alloc(8);
      revision.writeBigUInt64BE(BigInt(k));
      return Buffer.concat([iv, cipher.update(revision), cipher.final(), cipher.getAuthTag()]).toString(
        "base64url",
      );
    },
    open(snapshot: string) {
      try {
        const bytes = Buffer.from(snapshot, "base64url");
        if (bytes.length !== 36) throw new Error();
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(bytes.subarray(-16));
        return Number(
          Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).readBigUInt64BE(),
        );
      } catch {
        throw new Fault(400, "Invalid snapshot for this reader");
      }
    },
  };
}
function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export function api(graph: Graph, access: Access) {
  return async function handle(req: Request): Promise<Response> {
    try {
      const path = new URL(req.url).pathname;
      if (path === "/health" && req.method === "GET") return json({ status: "ok", engine });
      const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
      const grant = await authorize(token, req, access);
      const { admin, scopes } = grant;
      const read =
        path === "/v1/query" ||
        path === "/v1/paths" ||
        path === "/v1/entities/resolve" ||
        path === "/v1/ask" ||
        path === "/v1/schema/view";
      check(admin || read, "Administrator access required", 403);
      if (path === "/v1/catalog" && req.method === "GET") return json(await graph.catalog());
      if (path === "/v1/review" && req.method === "GET") return json(await graph.review(scopes));
      if (req.method === "GET" && path === "/v1/schema/audits") return json(await graph.audits(scopes));
      check(req.method === "POST", "Unknown route", 404);
      check(
        req.headers.get("content-type")?.split(";")[0] === "application/json",
        "Expected a JSON body",
        415,
      );
      const body = z.record(z.string(), z.unknown()).parse(await req.json().catch(() => null));
      if (path === "/v1/catalog") return json(await graph.release(body));
      if (path === "/v1/index/migrate") return json(await graph.migrate(body));
      if (path === "/v1/publish") return json(await graph.publish(body));
      if (path === "/v1/replay") return json(await graph.replay(body, scopes));
      if (path === "/v1/diff") return json(await graph.diff(body, scopes));
      if (path === "/v1/extract") return json(await graph.extract(extractionSchema.parse(body).text));
      if (path === "/v1/entities/links") return json(await graph.identify(body, scopes));
      if (path === "/v1/documents/stage") return json(await graph.stageDocument(body, scopes));
      if (path === "/v1/documents/get") return json(await graph.document(body, scopes));
      if (path === "/v1/documents/commit") return json(await graph.commitDocument(body, scopes));
      if (path === "/v1/documents/ingest") return json(await graph.ingestDocument(body, scopes));
      if (path === "/v1/schema/profile") return json(profile(body));
      if (path === "/v1/schema/discover") return json(await graph.discover(body, scopes));
      if (path === "/v1/schema/explore") return json(await graph.explore(body, scopes));
      if (path === "/v1/schema/align") return json(await graph.align(body, scopes));
      if (path === "/v1/schema/crosswalk") return json(await graph.crosswalk(body, scopes));
      if (path === "/v1/schema/evaluate") return json(await graph.evaluate(body, scopes));
      if (path === "/v1/schema/rollback") return json(await graph.rollback(body, scopes));
      if (path === "/v1/schema/monitor") return json(await graph.monitor(body, scopes));
      check(read, "Unknown route", 404);
      const vault = snapshots(access.admin, graph.config.graph, token, grant);
      check(admin || (body.k === undefined && body.asOf === undefined), "Use an authorized snapshot", 403);
      if (body.snapshot !== undefined) {
        check(body.k === undefined && body.asOf === undefined, "Specify one knowledge coordinate");
        body.k = vault.open(z.string().max(100).parse(body.snapshot));
        delete body.snapshot;
        // A reader must not learn from a plan switch that an unrelated write
        // has advanced the graph since their snapshot was issued.
        if (!admin && path === "/v1/query" && (body.plan ?? graph.config.plan) === "dual")
          body.plan = "history";
      }
      const recheck = async () => {
        const latest = await authorize(token, req, access);
        check(
          JSON.stringify(latest) === JSON.stringify(grant),
          "Authorization changed during the request",
          403,
        );
      };
      if (path === "/v1/schema/view") {
        const result = await graph.schemaView(body, scopes, admin);
        await recheck();
        return json(result);
      }
      if (path === "/v1/ask") {
        const result = await graph.ask(body, scopes, { reader: !admin, authorize: recheck });
        const { k, catalog, uncertainty, trace, ...answer } = result;
        return json(admin ? result : { ...answer, snapshot: vault.seal(k) });
      }
      const result =
        path === "/v1/query"
          ? await graph.query(body, scopes)
          : path === "/v1/entities/resolve"
            ? await graph.resolveEntity(body, scopes)
            : await graph.path(body, scopes);
      const { k, catalog, uncertainty, ...base } = result;
      const meta = admin ? { k, catalog, uncertainty } : { snapshot: vault.seal(k) };
      const payload =
        "hits" in base
          ? {
              ...base,
              ...meta,
              retrieval: admin ? base.retrieval : undefined,
              hits: base.hits.map((h) => ({ ...h, segments: h.segments.map(proof) })),
              disputes: base.disputes.map(proof),
              expansion: base.expansion && {
                partial: base.expansion.partial,
                visited: admin ? base.expansion.visited : undefined,
                paths: base.expansion.paths.map((p) => ({ ...p, edges: p.edges.map(proof) })),
              },
            }
          : "windows" in base
            ? { ...base, ...meta }
            : {
                ...base,
                ...meta,
                visited: admin && "visited" in base ? base.visited : undefined,
                paths: base.paths.map((p) => ({ ...p, edges: p.edges.map(proof) })),
              };
      await recheck();
      if (!admin) {
        // Keep the immutable source span, but withhold operational review metadata.
        return new Response(
          JSON.stringify(payload, (key, value) =>
            key === "document" && value?.stage && value?.chunks ? undefined : value,
          ),
          {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          },
        );
      }
      return json(payload);
    } catch (error) {
      if (error instanceof Fault) return json({ error: error.message }, error.status);
      if (error instanceof z.ZodError)
        return json(
          { error: "Invalid input", issues: error.issues.map(({ path, message }) => ({ path, message })) },
          400,
        );
      // Database and provider errors may contain source text or credentials.
      console.error("Request failed:", error instanceof Error ? error.name : "unknown error");
      return json({ error: "Request failed" }, 500);
    }
  };
}

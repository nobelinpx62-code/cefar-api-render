import http from "node:http";
import { Readable } from "node:stream";

// Marca ambiente Node.js (usado em /health)
globalThis.__CEFAR_NODE_RUNTIME = true;

// Polyfill leve do caches.default da Cloudflare em memória (LRU com TTL)
const memCacheStore = new Map();
const MAX_CACHE_ENTRIES = 400;

function parseMaxAge(cacheControl) {
  const m = String(cacheControl || "").match(/max-age=(\d+)/i);
  return m ? Number(m[1]) : 60;
}

if (typeof globalThis.caches === "undefined") {
  globalThis.caches = {
    default: {
      async match(reqOrUrl) {
        const key = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl?.url;
        if (!key) return undefined;
        const entry = memCacheStore.get(key);
        if (!entry) return undefined;
        if (entry.exp <= Date.now()) {
          memCacheStore.delete(key);
          return undefined;
        }
        return new Response(entry.body.slice(0), {
          status: entry.status,
          headers: new Headers(entry.headers),
        });
      },
      async put(reqOrUrl, res) {
        const key = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl?.url;
        if (!key || !res) return;
        const ttl = parseMaxAge(res.headers.get("cache-control"));
        if (ttl <= 0) return;
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 20 * 1024 * 1024) return;
        if (memCacheStore.size >= MAX_CACHE_ENTRIES) {
          const oldest = memCacheStore.keys().next().value;
          if (oldest) memCacheStore.delete(oldest);
        }
        const hdrs = [];
        res.headers.forEach((v, k) => hdrs.push([k, v]));
        memCacheStore.set(key, {
          status: res.status,
          headers: hdrs,
          body: new Uint8Array(buf),
          exp: Date.now() + ttl * 1000,
        });
      },
      async delete(reqOrUrl) {
        const key = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl?.url;
        return key ? memCacheStore.delete(key) : false;
      },
    },
  };
}

const workerModule = await import("./worker.js");
const worker = workerModule.default;

const PORT = Number(process.env.PORT || 8080);
const HOST = "0.0.0.0";

const server = http.createServer(async (nodeReq, nodeRes) => {
  try {
    const proto = nodeReq.headers["x-forwarded-proto"] || "http";
    const host = nodeReq.headers.host || `localhost:${PORT}`;
    const fullUrl = `${proto}://${host}${nodeReq.url || "/"}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(nodeReq.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }

    const method = (nodeReq.method || "GET").toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    const init = {
      method,
      headers,
      ...(hasBody ? { body: Readable.toWeb(nodeReq), duplex: "half" } : {}),
    };

    const webReq = new Request(fullUrl, init);
    const ctx = {
      waitUntil(promise) {
        Promise.resolve(promise).catch((err) => console.error("[waitUntil]", err));
      },
      passThroughOnException() {},
    };

    const webRes = await worker.fetch(webReq, process.env, ctx);
    const outHeaders = {};
    webRes.headers.forEach((val, key) => {
      outHeaders[key] = val;
    });

    nodeRes.writeHead(webRes.status, outHeaders);
    if (webRes.body && method !== "HEAD") {
      Readable.fromWeb(webRes.body).pipe(nodeRes);
    } else {
      nodeRes.end();
    }
  } catch (err) {
    console.error("[server]", err);
    if (!nodeRes.headersSent) {
      nodeRes.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      nodeRes.end(JSON.stringify({ error: err?.message || "Erro interno no servidor." }));
    } else {
      nodeRes.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CefarCloud API (Render Node) rodando em http://${HOST}:${PORT}`);
});

if (typeof worker.scheduled === "function") {
  setInterval(() => {
    const ctx = { waitUntil: (p) => Promise.resolve(p).catch(() => {}) };
    worker.scheduled({}, process.env, ctx).catch(() => {});
  }, 60 * 1000);
}

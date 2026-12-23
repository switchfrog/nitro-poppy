import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer } from "node:http2";
import { connect as connectTcp } from "node:net";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import {
  createApp,
  defineEventHandler,
  setResponseHeaders,
  toNodeListener,
  toWebHandler,
} from "h3";
import { H3 } from "nitro/h3";
import { poppy } from "nitro-poppy";

const organization = { name: "Books", domain: "books.example" };
const path = "/.well-known/poppy.json";
const hosts = ["books.example", "books.example:80", "other.example"];

test("h3 matches encoded resource paths before interpreting query delimiters", async () => {
  const handler = poppy({
    organization,
    oauth: {
      issuer: "https://auth.example",
      resourcePaths: ["/mcp", "/mcp%20tools", "/mcp%3Ftools"],
    },
  });
  const fetch = toWebHandler(createApp().use(defineEventHandler(handler)));
  for (const suffix of ["/mcp%20tools", "/mcp%3Ftools"]) {
    const response = await fetch(
      new Request("https://books.example/.well-known/oauth-protected-resource" + suffix),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).resource, "https://books.example" + suffix);
  }
});

test("h3 on Node rejects duplicate Host fields even when both hosts are listed", async (t) => {
  const app = createApp().use(defineEventHandler(poppy({ organization, hosts })));
  const server = createHttpServer(toNodeListener(app)).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const socket = connectTcp(address.port, "127.0.0.1");
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: books.example\r\nHost: other.example\r\nConnection: close\r\n\r\n`,
  );
  assert.match(await text(socket), /^HTTP\/1\.1 404 /);
});

test("HTTP/2 accepts :authority alone but rejects conflicting Host even when both are allowed", async (t) => {
  const app = createApp().use(defineEventHandler(poppy({ organization, hosts })));
  const listener = toNodeListener(app);
  const server = createServer().on("request", listener).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const session = connect(`http://127.0.0.1:${address.port}`);
  t.after(() => session.destroy());
  for (const [headers, status] of [
    [{}, 200],
    [{ host: "BOOKS.example:443" }, 200],
    [{ host: "other.example" }, 404],
    [{ "if-none-match": "*" }, 304],
  ] as const) {
    const stream = session.request({
      ":path": path,
      ":authority": organization.domain,
      ...headers,
    });
    stream.resume();
    const [response] = await once(stream, "response");
    assert.equal(response[":status"], status);
  }
});

test("h3 Fetch adapters reject conflicting Host and URL, except HTTP's omitted default port", async () => {
  const handler = poppy({ organization, hosts });
  const legacy = toWebHandler(createApp().use(defineEventHandler(handler)));
  const app = new H3().use(handler);
  for (const fetch of [legacy, (request: Request) => app.fetch(request)]) {
    for (const [origin, host, status] of [
      ["https://books.example", "other.example", 404],
      ["https://books.example", "books.example:80", 404],
      ["http://books.example:90", "books.example:80", 404],
      ["http://other.example", "books.example:80", 404],
      ["http://books.example", "books.example:80", 200],
      ["https://books.example", "BOOKS.example:443", 200],
    ] as const) {
      const response = await fetch(new Request(origin + path, { headers: { host } }));
      assert.equal(response.status, status, `${origin} Host: ${host}`);
      if (status === 200)
        assert.equal(
          (await response.json()).organization.domain,
          host === "books.example:80" ? host : organization.domain,
        );
    }
  }
});

test("both h3 adapters discard inherited cache directives and validators on every managed status", async () => {
  const inherited = {
    vary: "Origin",
    etag: '"app"',
    "last-modified": "Tue, 01 Dec 2026 00:00:00 GMT",
    "content-length": 999,
    "cloudflare-cdn-cache-control": "public",
    "netlify-cdn-cache-control": "public",
  };
  const handler = poppy({ organization });
  const legacy = createApp()
    .use(defineEventHandler((event) => setResponseHeaders(event, inherited)))
    .use(defineEventHandler(handler));
  const app = new H3();
  app.use((event) => {
    for (const [key, value] of Object.entries(inherited)) event.res.headers.set(key, String(value));
  });
  app.use(handler);
  for (const fetch of [toWebHandler(legacy), (request: Request) => app.fetch(request)]) {
    for (const [init, status] of [
      [{}, 200],
      [{ headers: { "if-none-match": "*" } }, 304],
      [{ headers: { host: "preview.example" } }, 404],
      [{ method: "DELETE" }, 405],
      [{ headers: { "if-match": '"app"' } }, 412],
    ] as const) {
      const response = await fetch(new Request("https://books.example" + path, init));
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("vary"), "Origin, Host");
      for (const header of ["cloudflare-cdn-cache-control", "netlify-cdn-cache-control"])
        assert.equal(response.headers.get(header), "no-store");
      assert.notEqual(response.headers.get("content-length"), "999");
      assert.equal(response.headers.get("etag"), null);
      assert.equal(response.headers.get("last-modified"), null);
      if (status === 405) assert.equal(response.headers.get("allow"), "GET, HEAD");
    }
  }
});

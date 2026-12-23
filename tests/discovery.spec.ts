import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp, defineEventHandler, setCookie, setResponseHeader, toWebHandler } from "h3";
import { poppy, type PoppyOptions } from "nitro-poppy";
import suite from "poppy-conformance/vectors/config-vectors.json" with { type: "json" };

const organization = { name: "Bookshop", domain: "books.example" };
const issuer = "https://auth.example/books";
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";

assert.equal(suite.vectors.length, 50);
for (const { id, config, valid } of suite.vectors) {
  test(`Poppy 1.0: ${id}`, () => {
    const configure = () => poppy(config as PoppyOptions);
    if (valid) assert.doesNotThrow(configure);
    else assert.throws(configure, TypeError);
  });
}

function serve(options: Partial<PoppyOptions> = {}) {
  const app = createApp();
  app.use(
    defineEventHandler((event) => {
      setCookie(event, "theme", "light");
      setResponseHeader(event, "vary", "Origin");
      setResponseHeader(event, "cache-control", "public");
      setResponseHeader(event, "vercel-cdn-cache-control", "public, max-age=600");
      setResponseHeader(event, "etag", '"app"');
    }),
  );
  app.use(defineEventHandler(poppy({ organization, ...options })));
  app.use(defineEventHandler(() => "app"));
  const handle = toWebHandler(app);
  return (path: string, init?: RequestInit) =>
    handle(new Request("https://books.example" + path, init));
}

test("publishes a snapshot of the declared services, not the caller's objects", async () => {
  const hints = { read: { changes: "none" as const, personal_data: true } };
  const details = { locales: ["de"] };
  const get = serve({
    supported_versions: { "0.3": "https://books.example/v03" },
    web: { browser_session_endpoint: "https://books.example/join", unscoped: true },
    oauth: {
      issuer,
      scopes: { read: "Read orders", "poppy:browser-sign-in": "Full account access" },
      scope_hints: hints,
      scopes_supported: [],
    },
    agent: {
      protocols: [
        {
          type: "poppy",
          description: "Books",
          endpoint: "https://books.example/chat",
          access: "signed_in",
        },
      ],
    },
    tasks: { endpoint: "https://books.example/tasks" },
    extensions: { "books.example/search": [{ version: "1", details }] },
  });
  details.locales.push("en");
  hints.read.personal_data = false;
  const response = await get(discovery + "?probe");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("vary"), "Origin, Host");
  assert.match(response.headers.get("set-cookie")!, /theme=light/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("vercel-cdn-cache-control"), "no-store");
  assert.equal(response.headers.get("etag"), null);
  assert.deepEqual(await response.json(), {
    protocol_version: "1.0",
    organization,
    supported_versions: { "0.3": "https://books.example/v03" },
    web: { browser_session_endpoint: "https://books.example/join", unscoped: true },
    auth: {
      issuer,
      scopes: { read: "Read orders", "poppy:browser-sign-in": "Full account access" },
      scope_hints: { read: { changes: "none", personal_data: true } },
    },
    agent: {
      protocols: [
        {
          type: "poppy",
          description: "Books",
          endpoint: "https://books.example/chat",
          access: "signed_in",
        },
      ],
    },
    tasks: { endpoint: "https://books.example/tasks" },
    extensions: { "books.example/search": [{ version: "1", details: { locales: ["de"] } }] },
  });
  assert.deepEqual(await (await get(metadata)).json(), {
    resource: "https://books.example",
    authorization_servers: [issuer],
  });
});

test("leaves the app's OAuth route and unrelated paths alone", async () => {
  for (const get of [serve(), serve({ oauth: { issuer }, manageOAuthRoute: false })]) {
    for (const path of [metadata, metadata + "/mcp", discovery + "/", "/"]) {
      assert.equal(await (await get(path)).text(), "app");
    }
  }
  const response = await serve({ manageOAuthRoute: true })(metadata);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "not_found" });
});

test("serves metadata for same-host MCP and explicitly configured resources", async () => {
  const get = serve({
    oauth: { issuer, resourcePaths: ["/orders"] },
    apis: [{ type: "mcp", url: "https://books.example/mcp", description: "Books" }],
  });
  for (const path of ["/orders", "/mcp"]) {
    assert.deepEqual(await (await get(metadata + path)).json(), {
      resource: "https://books.example" + path,
      authorization_servers: [issuer],
    });
  }
  assert.equal(await (await get(metadata + "/other")).text(), "app");
});

test("hosts replaces the default domain and binds each document to its own origin", async () => {
  const hosts = ["shop.example", "shop.example:8443"];
  const apis = [{ type: "mcp" as const, description: "Books", url: "https://books.example/mcp" }];
  assert.throws(() => serve({ oauth: { issuer, disabled: true, scopes_supported: ["read"] } }), {
    field: "oauth.scopes_supported",
  });
  const app = createApp().use(
    defineEventHandler(
      poppy({
        organization,
        hosts,
        apis,
        web: { disabled: true },
        oauth: { issuer, disabled: true },
      }),
    ),
  );
  const get = toWebHandler(app);
  for (const domain of hosts) {
    const origin = `https://${domain}`;
    const document = await (await get(new Request(origin + discovery))).json();
    assert.deepEqual(document.organization, { name: organization.name, domain });
    assert.deepEqual(document.apis, apis);
    assert.deepEqual(document.auth, { issuer, disabled: true });
    assert.deepEqual(await (await get(new Request(origin + metadata))).json(), {
      resource: origin,
      authorization_servers: [issuer],
    });
  }
  assert.equal((await get(new Request("https://books.example" + discovery))).status, 404);
  assert.equal((await serve({ enabled: false })(discovery)).status, 404);
});

test("checks authority and resource existence before preconditions", async () => {
  const get = serve({ oauth: { issuer } });
  for (const path of [discovery, metadata]) {
    for (const host of ["preview.example", "books.example:443:443", "books.example:8443:443"]) {
      const response = await get(path, { headers: { host, "if-none-match": "*" } });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    for (const method of ["POST", "PUT", "OPTIONS", "PATCH", "DELETE"]) {
      const response = await get(path, { method });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "GET, HEAD");
    }
    for (const method of ["GET", "HEAD"]) {
      const probe = (headers: Record<string, string>) => get(path, { method, headers });
      assert.equal((await probe({ "if-match": "*" })).status, 200);
      assert.equal((await probe({ "if-match": '"old"', "if-none-match": "*" })).status, 412);
      const response = await probe({ "if-none-match": "*" });
      assert.equal(response.status, 304);
      assert.equal(await response.text(), "");
    }
  }
});

test("rejects lossy URLs and ambiguous hosts and never invokes custom serialization hooks", async () => {
  for (const hosts of [[], ["127.1"], ["999.1.2.3"], ["0x7f.0.0.1"], ["012.0.0.1"], ["1.2.3.999"]])
    assert.throws(() => serve({ hosts }), /hosts/);
  assert.throws(() => serve({ oauth: { issuer: "https://auth.example:443" } }), /oauth.issuer/);
  assert.throws(
    () =>
      serve({
        apis: [{ type: "mcp", description: "Books", url: "https://books.example/mcp#fragment" }],
      }),
    { field: "apis[0].url" },
  );
  assert.throws(
    () => serve({ extensions: { "books.example/x": [{ version: "1", value: NaN }] } }),
    /JSON/,
  );
  const hidden = Object.defineProperty({ version: "1" }, "toJSON", {
    value: () => assert.fail("toJSON called"),
  });
  const get = serve({ extensions: { "books.example/x": [hidden] } });
  assert.deepEqual((await (await get(discovery)).json()).extensions, {
    "books.example/x": [{ version: "1" }],
  });
});

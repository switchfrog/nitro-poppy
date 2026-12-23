import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { join } from "node:path";
import { test } from "node:test";
import { Miniflare } from "miniflare";
import * as nitro3 from "nitro/builder";
import { build, createNitro, prepare } from "nitropack";
import { poppyModule, type NitroModuleContext } from "nitro-poppy";

// The workspace link ships source; the standalone npm dependency ships dist.
const conformance = new URL(".", import.meta.resolve("poppy-conformance/package.json"));
if (existsSync(new URL("tsconfig.build.json", conformance)))
  execFileSync("tsc", ["-p", "tsconfig.build.json"], { cwd: conformance, stdio: "inherit" });
const { runPoppyConformance } = await import("poppy-conformance");

const organization = {
  name: "Bücher process.env.NODE_ENV (_import_meta_url_)",
  domain: "books.example",
};
const issuer = "https://auth.example/books";
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";

test("Nitro refuses static output and double registration, reserving only managed paths", (t) => {
  const module = poppyModule({ organization });
  const options: NitroModuleContext["options"] = {
    handlers: [],
    virtual: {},
    baseURL: "/books/",
    routeRules: { [discovery]: { cache: true, cors: true }, [metadata]: { cache: true } },
  };
  assert.throws(() => module.setup({ options: { ...options, static: true } }), /server preset/);
  const warn = t.mock.method(console, "warn", () => {});
  module.setup({ options });
  assert.match(warn.mock.calls[0].arguments[0], /\/books\/\.well-known\//);
  assert.throws(() => module.setup({ options }), /only once/);
  assert.deepEqual(options.routeRules[metadata], { cache: true });
  assert.deepEqual(options.routeRules[discovery], {
    cache: false,
    cors: true,
    isr: false,
    prerender: false,
  });
  const managed = { ...options, virtual: {}, handlers: [], baseURL: "/" };
  poppyModule({
    organization,
    oauth: { issuer, resourcePaths: ["/orders"] },
    apis: [{ type: "mcp", url: "https://books.example/mcp", description: "Books" }],
  }).setup({ options: managed });
  for (const path of [metadata, metadata + "/orders", metadata + "/mcp"]) {
    assert.deepEqual(managed.routeRules[path], { cache: false, isr: false, prerender: false });
  }
});

test("Nitro 3 boots with its own h3 adapter", async (t) => {
  const rootDir = await mkdtemp(join(process.cwd(), ".fixture-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const nitro = await nitro3.createNitro({
    rootDir,
    preset: "node-middleware",
    logLevel: 0,
    modules: [poppyModule({ organization })],
  });
  t.after(() => nitro.close());
  await nitro3.prepare(nitro);
  await nitro3.build(nitro);
  const { middleware } = await import(join(nitro.options.output.serverDir, "index.mjs"));
  const server = createServer(middleware).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const req = request({
    hostname: "127.0.0.1",
    port: address.port,
    path: discovery,
    headers: { host: organization.domain },
  });
  req.end();
  const [response] = await once(req, "response");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(await text(response)).organization, organization);
});

for (const preset of ["node-listener", "vercel", "cloudflare-module"]) {
  test(`Nitro ${preset}`, async (t) => {
    const rootDir = await mkdtemp(join(process.cwd(), ".fixture-"));
    t.after(() => rm(rootDir, { recursive: true, force: true }));
    const nitro = await createNitro({
      rootDir,
      preset,
      compatibilityDate: "2026-12-23",
      logLevel: 0,
      routeRules: {
        [discovery]: {
          headers: {
            "content-length": "999",
            "cloudflare-cdn-cache-control": "public, max-age=600",
            "netlify-cdn-cache-control": "public, max-age=600",
          },
        },
      },
      modules: [
        poppyModule({
          organization,
          ...(preset === "vercel" ? {} : { oauth: { issuer } }),
        }),
      ],
      handlers: [
        { route: metadata, handler: "#app-metadata" },
        { route: "/**", handler: "#app" },
      ],
      virtual: {
        "#app-metadata": `import { defineEventHandler } from "h3"; export default defineEventHandler(() => "app metadata")`,
        "#app": `import { defineEventHandler } from "h3"; export default defineEventHandler(() => "app")`,
      },
    });
    t.after(() => nitro.close());
    await prepare(nitro);
    await build(nitro);
    const entry = join(nitro.options.output.serverDir, "index.mjs");
    if (preset === "cloudflare-module") {
      const worker = new Miniflare({
        host: "127.0.0.1",
        cf: false,
        telemetry: { enabled: false },
        workers: [
          {
            config: {
              name: "nitro",
              compatibilityDate: "2026-12-10",
              compatibilityFlags: ["nodejs_compat"],
              manifest: {
                mainModule: "server.js",
                modules: { "server.js": { type: "esm", contents: await readFile(entry, "utf8") } },
              },
            },
          },
        ],
      });
      t.after(() => worker.dispose());
      // dispatchFetch rewrites Host to the simulator's loopback address.
      const origin = await worker.ready;
      function get(path: string, method = "GET", host = organization.domain) {
        return new Promise<IncomingMessage>((resolve, reject) => {
          request(
            new URL(path, origin),
            { method, headers: { host, "x-forwarded-host": organization.domain } },
            resolve,
          )
            .on("error", reject)
            .end();
        });
      }
      const doc = await get(discovery);
      assert.equal(doc.statusCode, 200);
      assert.equal(doc.headers["cache-control"], "no-store");
      assert.equal(doc.headers["x-content-type-options"], "nosniff");
      assert.match(doc.headers.vary!, /host/i);
      assert.deepEqual(JSON.parse(await text(doc)), {
        protocol_version: "1.0",
        organization,
        web: {},
        auth: { issuer },
      });
      const post = await get(discovery, "POST");
      assert.equal(post.statusCode, 405);
      assert.equal(post.headers.allow, "GET, HEAD");
      post.resume();
      const denied = await get(discovery, "GET", "preview.example");
      assert.equal(denied.statusCode, 404);
      assert.equal(denied.headers["cache-control"], "no-store");
      denied.resume();
      const head = await get(metadata, "HEAD");
      assert.equal(head.statusCode, 200);
      assert.equal(await text(head), "");
      assert.deepEqual(JSON.parse(await text(await get(metadata))), {
        resource: "https://books.example",
        authorization_servers: [issuer],
      });
      assert.equal(await text(await get("/")), "app");
      return;
    }
    const app = await import(entry);
    const server = createServer(app.listener ?? app.default).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    const report = await runPoppyConformance({
      url,
      host: organization.domain,
      ...(preset === "vercel" ? { skipOAuthRoute: true } : { issuer }),
    });
    assert.deepEqual(
      report.checks.filter((check) => !check.ok),
      [],
    );
    assert.equal(await (await fetch(url + "/")).text(), "app");
    if (preset === "vercel")
      assert.equal(await (await fetch(url + metadata)).text(), "app metadata");
  });
}

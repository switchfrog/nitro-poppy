import assert from "node:assert/strict";
import { test } from "node:test";
import { poppy, type PoppyOptions } from "nitro-poppy";

const issuer = "https://auth.example";
const organization = { name: "Books", domain: "books.example" };
const configure = (options: Partial<PoppyOptions>) => poppy({ organization, ...options });

test("unscoped browser sign-in preserves explicitly supplied scope tokens without descriptions", () => {
  const web = { browser_session_endpoint: "https://books.example/join", unscoped: true };
  const oauth = { issuer, scopes_supported: ["poppy:browser-sign-in"] };
  const api = { url: "https://books.example/api", description: "Search" };
  for (const type of [undefined, "mcp", "openapi"] as const) {
    const handler = configure({ web, oauth, apis: type ? [{ ...api, type }] : undefined });
    const body = handler({
      url: new URL("https://books.example/.well-known/oauth-protected-resource"),
      req: { method: "GET", headers: new Headers() },
      res: { headers: new Headers() },
    });
    assert.ok(body);
    assert.deepEqual(JSON.parse(body).scopes_supported, oauth.scopes_supported);
  }
  configure({ web, oauth: { issuer, disabled: true } });
  configure({ web: { ...web, unscoped: false }, oauth });
});

test("mediated sign-in fields cannot shadow each other or OAuth parameters", () => {
  const field = { name: "account", label: "Account", secret: false };
  function signIn(fields: (typeof field)[], scopes = ["read"]) {
    return configure({
      oauth: { issuer },
      extensions: { "mediated-sign-in": [{ version: "1", fields, scopes }] },
    });
  }
  signIn([field]);
  for (const name of ["client_secret", "grant_type", "one_time_code", "account ", "a,b"])
    assert.throws(() => signIn([{ ...field, name }]), {
      field: "extensions.mediated-sign-in[0].fields[0].name",
    });
  assert.throws(() => signIn([field, field]), {
    field: "extensions.mediated-sign-in[0].fields[1].name",
  });
  assert.throws(() => signIn([{ ...field, label: "" }]), {
    field: "extensions.mediated-sign-in[0].fields[0].label",
  });
  assert.throws(() => signIn([JSON.parse('{"name":"user","label":"User","secret":1}')]), {
    field: "extensions.mediated-sign-in[0].fields[0].secret",
  });
  assert.throws(() => signIn([field], ["bad scope"]), {
    field: "extensions.mediated-sign-in[0].scopes[0]",
  });
});

test("extensions and conversation access require the matching capability", () => {
  const protocol = { type: "poppy", endpoint: "https://books.example/chat", description: "Chat" };
  const agent = { protocols: [{ ...protocol, access: "signed_in" as const }] };
  const extensions = {
    "mediated-sign-in": [
      { version: "1", fields: [{ name: "user", label: "User", secret: false }], scopes: ["read"] },
    ],
  };
  for (const oauth of [undefined, { issuer, disabled: true }]) {
    assert.throws(() => configure({ agent, oauth }), /enabled issuer/);
    assert.throws(() => configure({ extensions, oauth }), /enabled issuer/);
  }
  for (const name of ["operations", "browser-control"]) {
    const entry =
      name === "operations"
        ? { version: "3", endpoint: "https://books.example/ops" }
        : { version: "1" };
    assert.throws(() => configure({ extensions: { [name]: [entry] } }), /browser_session_endpoint/);
    configure({
      web: { browser_session_endpoint: "https://books.example/join" },
      extensions: { [name]: [entry] },
    });
  }
  assert.throws(
    () => configure({ agent: { protocols: [{ ...protocol, endpoint: protocol.endpoint + "/" }] } }),
    /trailing slash/,
  );
  assert.throws(
    () => configure({ agent: { protocols: [{ ...protocol, type: "other", access: "session" }] } }),
    /access/,
  );
});

test("UCP Ask requires the serving host's exact profile URL", () => {
  const extensions = { ucp: [{ version: "1" }] };
  const ucp = (endpoint: string) => ({
    protocols: [{ type: "ucp", endpoint, description: "Ask" }],
  });
  const agent = ucp("https://books.example/.well-known/ucp");
  configure({ agent, extensions });
  assert.throws(() => configure({ agent, extensions: { ucp: [{ version: "2" }] } }), {
    field: "agent.protocols[0].type",
  });
  assert.throws(() => configure({ agent }), /ucp/i);
  assert.throws(
    () => configure({ agent, extensions, hosts: ["books.example", "www.books.example"] }),
    /ucp/i,
  );
  for (const url of [
    "https://other.example/.well-known/ucp",
    "https://BOOKS.example/.well-known/ucp",
    "https://books.example/.well-known/UCP",
    "https://books.example/.well-known/ucp?",
  ])
    assert.throws(() => configure({ agent: ucp(url), extensions }), /ucp/i);
});

test("version links identify distinct, non-reserved documents on a single serving host", () => {
  const base = "https://books.example";
  const supported_versions = { "0.3": base + "/old" };
  configure({ supported_versions });
  configure({
    supported_versions: {
      ...supported_versions,
      "0.4": base + "/old/",
      "0.5": base + "/.well-known/%70oppy.json?x",
    },
  });
  assert.throws(
    () => configure({ supported_versions, hosts: ["books.example", "other.example"] }),
    /single serving/,
  );
  for (const target of [
    "https://other.example/old",
    base + "/.well-known/poppy.json?x",
    base + "/.well-known/oauth-protected-resource",
  ])
    assert.throws(() => configure({ supported_versions: { "0.3": target } }), /supported_versions/);
  for (const version of ["1.0", "01.2", "v2"])
    assert.throws(
      () => configure({ supported_versions: { [version]: base + "/old" } }),
      /major.minor/,
    );
});

for (const [a, b] of [
  ["/old", "/old"],
  ["/old", "/%6fld"],
  ["/old", "/old?"],
  ["/old?q='x'", "/old?q=%27x%27"],
  ["", "/"],
]) {
  test(`rejects duplicate version links ${a} and ${b}`, () => {
    const base = "https://books.example";
    assert.throws(() => configure({ supported_versions: { "0.3": base + a, "0.4": base + b } }), {
      field: "supported_versions.0.4",
    });
  });
}

test("rejects sparse arrays with shadowed methods", () => {
  const hosts = Object.assign(new Array<string>(2), {
    includes: () => false,
    map: () => ["bad host"],
  });
  assert.throws(() => configure({ hosts }), /hosts/);
});

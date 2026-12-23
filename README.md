# nitro-poppy

Nitro module and `h3` middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery (`/.well-known/poppy.json`) and [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth metadata (`/.well-known/oauth-protected-resource`) across Nitro 2 (`nitropack`), Nitro 3 RC (`nitro`), and standalone `h3` v1/v2.

```sh
npm install nitro-poppy
```

> **Nuxt apps:** Use [`nuxt-poppy`](https://www.npmjs.com/package/nuxt-poppy) instead, never both. Mounting both builds silently, and `nitro-poppy`'s global middleware shadows `nuxt-poppy`'s routes while bypassing `NUXT_POPPY_ENABLED` and `NUXT_POPPY_HOSTS`.

## Quick start (`nitro.config.ts`)

Add `poppyModule` to `modules` in `nitro.config.ts` (built on [`poppy-core`](https://www.npmjs.com/package/poppy-core) for Node.js 22.18+, Cloudflare Workers, and Vercel server presets):

```ts
// nitro.config.ts
import { defineNitroConfig } from "nitropack/config"; // "nitro/config" on Nitro 3 RC
import { poppyModule, type PoppyOptions } from "nitro-poppy";

export default defineNitroConfig({
  modules: [
    poppyModule({
      organization: { name: "Example", domain: "example.com" },
      manageOAuthRoute: true,
    } satisfies PoppyOptions),
  ],
});
```

This publishes signed-out browsing discovery (`"web": {}`) at `/.well-known/poppy.json` and a JSON `404` (`{"error":"not_found"}`) at `/.well-known/oauth-protected-resource` instead of an HTML catch-all. If your app already serves `/.well-known/oauth-protected-resource`, omit `manageOAuthRoute: true`; without `oauth`, leaving that route to your app is the default.

`poppyModule` requires a server preset (it throws when `static: true`) and automatically adds `{ cache: false, isr: false, prerender: false }` to `routeRules` for every managed path so broad `/**` cache or ISR rules cannot freeze one host's document.

### Check locally

Send your configured `Host` header to the local server (`localhost` is not a valid Poppy domain; use a dotted hostname or canonical IPv4 address without `https://` or `:443`):

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

## Manual Nitro middleware and standalone `h3`

If you prefer a file in `middleware/` (or `server/middleware/` when `serverDir` points to `server`) instead of `poppyModule`, name the file so it runs ahead of auth guards, session cookies, and locale redirects:

```ts
// middleware/00.poppy.ts
import { defineEventHandler } from "h3"; // "nitro/h3" on Nitro 3 RC
import { poppy, type PoppyOptions } from "nitro-poppy";

export default defineEventHandler(
  poppy({
    organization: { name: "Example", domain: "example.com" },
    manageOAuthRoute: true,
  } satisfies PoppyOptions),
);
```

When using a manual middleware file, add `{ cache: false, isr: false, prerender: false }` to `routeRules` for your managed `/.well-known/*` paths yourself.

In a standalone `h3` v1 app, wrap `poppy(options)` in `defineEventHandler` before cookies, auth, or catch-all routes:

```ts
import { createApp, defineEventHandler } from "h3";
import { poppy } from "nitro-poppy";

export const app = createApp();
app.use(
  defineEventHandler(
    poppy({ organization: { name: "Example", domain: "example.com" } }),
  ),
);
```

On `h3` v2, pass `poppy(options)` directly to `new H3().use(poppy(options))`.

## OAuth, MCP, and APIs

`nitro-poppy` only publishes public metadata; your routes still enforce OAuth tokens and `Poppy-Session` headers. Never put credentials in `PoppyOptions`.

```ts
import type { PoppyOptions } from "nitro-poppy";

export const options = {
  organization: {
    name: "Example",
    domain: "example.com",
    logo_uri: "https://example.com/logo.png",
  },
  web: {
    browser_session_endpoint: "https://example.com/poppy/join",
  },
  apis: [
    { type: "openapi", url: "https://api.example.com/openapi.json", description: "Orders and returns" },
    { type: "mcp", url: "https://example.com/mcp", description: "Catalog search" },
  ],
  oauth: {
    issuer: "https://auth.example.com",
    scopes_supported: ["catalog:search", "orders:read", "poppy:browser-sign-in"],
    scopes: {
      "catalog:search": "Search products via MCP",
      "orders:read": "Read order status and tracking",
      "poppy:browser-sign-in": "Browse signed in with the permissions you approve",
    },
    scope_hints: {
      "catalog:search": { changes: "none", personal_data: false },
      "orders:read": { changes: "none", personal_data: true },
    },
    resourcePaths: ["/v1/orders"],
  },
} satisfies PoppyOptions;
```

Configuring `oauth` adds `auth` to `poppy.json` and defaults `manageOAuthRoute` to `true`, serving `/.well-known/oauth-protected-resource`:

```json
{
  "resource": "https://example.com",
  "authorization_servers": ["https://auth.example.com"],
  "scopes_supported": ["catalog:search", "orders:read", "poppy:browser-sign-in"]
}
```

Alongside the root metadata route, `nitro-poppy` automatically serves path-scoped RFC 9728 metadata (and disables `routeRules` caching) for same-host `mcp` APIs (`/.well-known/oauth-protected-resource/mcp`) and any `oauth.resourcePaths` (`/.well-known/oauth-protected-resource/v1/orders`). Managed same-host MCP URLs must use a lowercase host without a query string or root trailing slash, and your authorization server's RFC 8414 metadata must list each protected resource URL (such as `https://example.com`, without a trailing slash) in `protected_resources`.

## Options

`poppyModule` and `poppy` validate `PoppyOptions` at setup and throw `PoppyConfigError` (a `TypeError` exposing `err.field`) on invalid values. `nitro-poppy` also re-exports `Api`, `Extension`, `OAuth`, `PoppyEvent`, `Protocol`, and `ScopeHint`.

```ts
interface PoppyOptions {
  organization: {
    name: string;
    domain: string; // dotted host or canonical IPv4; no scheme, path, localhost, or :443
    logo_uri?: string; // https:// URL
  };
  hosts?: readonly string[]; // replaces [organization.domain]; sets domain and resource per matched host
  enabled?: boolean; // default true; false returns JSON 404 on managed paths
  manageOAuthRoute?: boolean; // default true with oauth, false otherwise
  web?: {
    browser_session_endpoint?: string; // https:// base URL; no query or trailing slash
    unscoped?: boolean; // browser join grants full account access
    disabled?: boolean; // API/agent-only preference; requires apis or agent and no join URL
  };
  apis?: readonly {
    type: "openapi" | "mcp";
    url: string; // https:// URL
    description: string;
  }[];
  oauth?: {
    issuer: string; // exact https:// issuer URL; no query, fragment, or :443
    disabled?: boolean; // publish issuer identity while turning off agent sign-in
    scopes_supported?: readonly string[]; // requires manageOAuthRoute: true
    resourcePaths?: readonly string[]; // extra RFC 9728 subpaths, e.g. ["/v1/orders"]
    scopes?: Record<string, string>; // descriptions under auth.scopes in poppy.json
    scope_hints?: Record<string, {
      changes: "none" | "reversible" | "irreversible";
      personal_data: boolean;
    }>;
  };
  agent?: {
    protocols: readonly {
      type: string; // "poppy" endpoints omit query/trailing slash; "ucp" needs extensions.ucp
      endpoint: string;
      description: string;
      access?: "session" | "signed_in";
    }[];
  };
  tasks?: { endpoint: string };
  extensions?: Record<string, readonly { version: string; endpoint?: string; [key: string]: unknown }[]>;
  supported_versions?: Record<string, string>; // single-host alternate major.minor document URLs
  protocol_version?: "1.0";
}
```

## Host isolation and deployment

A static file in `public/.well-known/` lets `*.vercel.app` and `*.workers.dev` preview builds claim to be `example.com`. On managed paths, `nitro-poppy` checks the incoming `Host` or HTTP/2 `:authority` against the request URL, strips a default `:443`, ignores `X-Forwarded-Host` and `Forwarded`, and fails closed with `404` on missing, duplicate, or conflicting authorities. Responses (`200`, `304` on `If-None-Match: *`, `404`, `405` with `Allow: GET, HEAD`, and `412` on non-`*` `If-Match`) set `Cache-Control: no-store`, `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, and `Vary: Host` (appending `Host` to any existing `Vary`), while clearing stale validators and rewriting inherited CDN `*-Cache-Control` headers to `no-store`.

Nitro evaluates `routeRules` `redirect` and `proxy` rules before server middleware runs, even ahead of `poppyModule`, so keep global redirects and proxies off `/.well-known/**` and remove static copies from `public/.well-known/`. On Cloudflare Workers, enable `nodejs_compat` if a standalone Worker imports `poppy()` directly from `"nitro-poppy"`, because the package entrypoint loads `node:url` (`poppyModule`'s generated runtime chunk does not).

Agents always probe `/.well-known/*` at the HTTPS origin root. Preserve the public `Host` header through reverse proxies, and if Nitro runs under a non-root `baseURL` such as `"/shop"`, rewrite `/.well-known/*` internally to `/shop/.well-known/*` at the front proxy instead of redirecting.

Check any local or deployed server with [`poppy-conformance`](https://github.com/switchfrog/poppy-conformance):

```sh
npx poppy-conformance --url http://127.0.0.1:3000 --host example.com
```

## License

[MIT](https://github.com/switchfrog/nitro-poppy/blob/main/LICENSE)

import { createResponder, staleHeaders, type ParsedOptions, type PoppyRequest } from "poppy-core";

export type PoppyEvent =
  | {
      url: URL;
      req: { method: string; headers: Headers };
      res: { status?: number | undefined; headers: Headers };
    }
  | {
      method: string;
      path: string;
      web?: { url?: URL } | undefined;
      node: {
        req: {
          url?: string | undefined;
          headers: Record<string, string | string[] | undefined>;
          headersDistinct?: Record<string, string[] | undefined> | undefined;
        };
        res: {
          statusCode: number;
          setHeader(name: string, value: string): void;
          getHeader(name: string): unknown;
          removeHeader(name: string): void;
        };
      };
    };

function request(event: PoppyEvent): PoppyRequest | undefined {
  const modern = "url" in event;
  // h3 v1 decodes event.path, turning an encoded question mark into a query delimiter.
  const path = modern ? event.url.pathname : (event.node.req.url ?? event.path);
  if (!path.startsWith("/.well-known/")) return;
  const url = modern ? event.url : event.web?.url;
  // h3 v1's Headers conversion throws on HTTP/2 pseudo-headers.
  const get = modern
    ? (name: string) => event.req.headers.get(name)
    : (name: string) => {
        const value = event.node.req.headers[name];
        return Array.isArray(value) ? value.join(", ") : value;
      };
  // Node discards all but the first Host line in ordinary headers.
  const host = modern
    ? get("host")
    : (event.node.req.headersDistinct?.host?.join(", ") ?? get("host"));
  // URL drops :80 on HTTP hops, even when it identifies a distinct HTTPS site.
  const httpDefault = url?.protocol === "http:" && host?.toLowerCase() === `${url.host}:80`;
  const authority = url ? (httpDefault ? undefined : url.host) : get(":authority");
  return {
    path: modern ? path : path.split("?", 1)[0],
    method: modern ? event.req.method : event.method,
    host: host ?? authority,
    authority,
    ifMatch: get("if-match"),
    ifNoneMatch: get("if-none-match"),
  };
}

export function createHandler(config: ParsedOptions) {
  const { respond } = createResponder(config);
  return (event: PoppyEvent) => {
    const input = request(event);
    if (!input) return;
    const response = respond(input);
    if (!response) return;
    const { status, body, headers } = response;
    const modern = "url" in event;
    if (modern) event.res.status = status;
    else event.node.res.statusCode = status;
    const output = modern
      ? event.res.headers
      : {
          get: (name: string) => event.node.res.getHeader(name),
          set: (name: string, value: string) => event.node.res.setHeader(name, value),
          delete: (name: string) => event.node.res.removeHeader(name),
        };
    for (const name of staleHeaders) {
      if (name.endsWith("-Control") && output.get(name) != null) output.set(name, "no-store");
      else output.delete(name);
    }
    for (const [name, value] of Object.entries(headers)) {
      const vary = name === "Vary" && output.get(name);
      output.set(name, vary ? `${vary}, ${value}` : value);
    }
    return body ?? "";
  };
}

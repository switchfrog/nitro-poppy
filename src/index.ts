import { fileURLToPath } from "node:url";
import { createPoppy, parseOptions, type PoppyOptions } from "poppy-core";
import { createHandler } from "./runtime";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "poppy-core";
export type { PoppyEvent } from "./runtime";

/** Wrap in defineEventHandler() for standalone h3 middleware. */
export function poppy(options: PoppyOptions) {
  return createHandler(parseOptions(options));
}

export interface NitroModuleContext {
  meta?: { majorVersion: number };
  options: {
    baseURL?: string | undefined;
    static?: boolean | undefined;
    virtual: Record<string, unknown>;
    handlers: { handler: string; middleware?: boolean | undefined }[];
    routeRules: Record<string, object>;
  };
}

/** Add to Nitro's modules array. Only validated public configuration goes into the server. */
export function poppyModule(options: PoppyOptions) {
  const { config, paths } = createPoppy(options);
  return {
    name: "nitro-poppy",
    setup({ options, meta }: NitroModuleContext) {
      const handler = "#nitro-poppy/middleware";
      if (options.static) throw new TypeError("[nitro-poppy] Discovery requires a server preset.");
      if (handler in options.virtual)
        throw new TypeError("[nitro-poppy] Register the module only once.");
      if (options.baseURL && options.baseURL !== "/")
        console.warn(
          `[nitro-poppy] Proxy /.well-known/ to ${options.baseURL.replace(/\/$/, "")}/.well-known/ at the origin root.`,
        );
      const runtime = fileURLToPath(new URL("./runtime.mjs", import.meta.url));
      const h3 = meta?.majorVersion === 3 ? "nitro/h3" : "h3";
      // Nitro replaces build constants such as process.dev even inside string literals.
      const data = encodeURIComponent(JSON.stringify(config)).replace(
        /[-.!~*'()]/g,
        (c) => "%" + c.charCodeAt(0).toString(16),
      );
      options.virtual[handler] = `
        import { defineEventHandler } from "${h3}";
        import { createHandler } from ${JSON.stringify(runtime)};
        export default defineEventHandler(createHandler(JSON.parse(decodeURIComponent("${data}"))));
      `;
      options.handlers.unshift({ handler, middleware: true });
      for (const path of paths) {
        options.routeRules[path] = {
          ...options.routeRules[path],
          cache: false,
          isr: false,
          prerender: false,
        };
      }
    },
  };
}

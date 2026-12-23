import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const archive = resolve(
  execFileSync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8" }).trim(),
);
execFileSync("publint", ["--strict", archive], { stdio: "inherit" });
execFileSync("attw", [archive], { stdio: "inherit" });

const cwd = mkdtempSync(resolve(tmpdir(), "nitro-consumer-"));
const core = process.argv[2] ? [resolve(process.argv[2])] : [];
try {
  writeFileSync(resolve(cwd, "package.json"), '{"type":"module","private":true}');
  copyFileSync("scripts/smoke.ts", resolve(cwd, "smoke.ts"));
  const options = { cwd, stdio: "inherit" } as const;
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--prefix",
      cwd,
      archive,
      ...core,
      "h3@1.15.11",
      "@types/node@26.6.12",
    ],
    options,
  );
  execFileSync(
    "tsc",
    [
      "--target",
      "ES2022",
      "--lib",
      "ES2022,WebWorker",
      "--types",
      "node",
      "--module",
      "NodeNext",
      "--strict",
      "--declaration",
      "--emitDeclarationOnly",
      "--exactOptionalPropertyTypes",
      "smoke.ts",
    ],
    options,
  );
  execFileSync(process.execPath, ["smoke.ts"], options);
  const load = createRequire(resolve(cwd, "package.json"));
  const { poppyModule }: typeof import("nitro-poppy") = load("nitro-poppy");
  poppyModule({ organization: { name: "Shop", domain: "shop.example" } });
} finally {
  rmSync(cwd, { recursive: true, force: true });
}

// Bundles the server and workspace packages into dist/cli.js and copies in the built web UI and
// the sample store. npm dependencies stay external and are installed with the package.
import { chmodSync, cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const repo = new URL("../../", import.meta.url).pathname;
const web = `${repo}apps/web/dist`;
if (!existsSync(`${web}/index.html`)) {
  throw new Error(
    "apps/web/dist is missing: build the web app first (pnpm --filter @rpi/web build)",
  );
}

rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: Object.keys(pkg.dependencies),
  define: { __VERSION__: JSON.stringify(pkg.version) },
  banner: { js: "#!/usr/bin/env node" },
  legalComments: "none",
  logLevel: "warning",
});
chmodSync("dist/cli.js", 0o755);
cpSync(web, "dist/web", { recursive: true });
cpSync(`${repo}fixtures/sample.json`, "dist/fixtures/sample.json");
cpSync(`${repo}sql`, "dist/sql", { recursive: true });
for (const file of ["README.md", "LICENSE"]) cpSync(`${repo}${file}`, file);
console.log(`built rag-pipeline-inspector ${pkg.version} → dist/`);

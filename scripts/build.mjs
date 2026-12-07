import { build } from "esbuild";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const stage = await mkdtemp(".folio-build-");
try {
  for (const target of ["backend", "desktop", "page", "web"]) {
    const config = manifest[target];
    const desktop = target === "desktop";
    const backend = target === "backend";
    await build({
      entryPoints: [`src/${target}/index.ts`],
      outfile: path.join(stage, config.entry ?? config.script),
      format: desktop ? "iife" : "esm",
      platform: backend ? "node" : "browser",
      target: backend ? "node22" : "es2022",
      bundle: true,
      charset: "utf8"
    });
    if (config.style) {
      const styles = desktop || target === "web" ? [target, "page"] : [target];
      const css = await Promise.all(styles.map(name => readFile(`src/${name}/style.css`, "utf8")));
      await writeFile(path.join(stage, config.style), css.join("\n"));
    }
  }
  for (const asset of [manifest.icon, ...manifest.screenshots]) {
    const target = path.join(stage, asset);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(asset, target);
  }
  await copyFile("manifest.json", path.join(stage, "manifest.json"));
  await rm("dist", { recursive: true, force: true });
  await rename(stage, "dist");
} finally {
  await rm(stage, { recursive: true, force: true });
}

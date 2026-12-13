import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Course } from "../core/Course";
import type {
  ContentServiceNode,
  CourseNode,
  HtmlNode,
  StaticAsset,
} from "../core/types";
import { SCORM_12_DRIVER_JS } from "../scorm/driver";

const TEXT_EXTENSIONS = new Set([".html", ".js", ".css", ".json", ".xml", ".svg"]);

export interface AstroPluginOptions {
  /** Directorio raíz del proyecto Astro (por defecto: `process.cwd()`). */
  projectDir?: string;
  /** Carpeta de salida de Astro (por defecto: `dist`). */
  distDir?: string;
  /** Si es `true`, ejecuta `astro build` sobre `projectDir` (por defecto: `false`). */
  runBuild?: boolean;
  /** Carpeta destino dentro del paquete D2L para los assets de `_astro` (por defecto: `shared`). */
  sharedTargetDir?: string;
  /** Habilita `@tailwindcss/vite` en páginas `.astro` sueltas (por defecto: auto-detecta si está instalado). */
  tailwind?: boolean;
}

/**
 * Reescribe todas las ocurrencias de `/_astro` por `/Content/enforced/${keyword}`
 * para que Brightspace resuelva los assets dentro del espacio del curso.
 */
export function rewriteAstroPaths(content: string, keyword: string): string {
  return content.replaceAll("/_astro", `/Content/enforced/${keyword}`);
}

/**
 * Plugin para compilar páginas `.astro` y `.md` declaradas en `.page(..., { source })`
 * o actividades `.scorm(..., { source })`, y proyectos Astro existentes,
 * reescribiendo `/_astro` hacia `/Content/enforced/${keyword}`.
 */
export function astroPlugin(options: AstroPluginOptions = {}) {
  return <TContext extends Record<string, unknown>, TSlugs extends string>(
    app: Course<TContext, TSlugs>
  ) => {
    const projectDir = path.resolve(options.projectDir ?? process.cwd());
    const distDir = path.resolve(projectDir, options.distDir ?? "dist");
    const sharedTargetDir = options.sharedTargetDir ?? "shared";

    return app
      .decorate("astroDistDir", distDir)
      .onBeforeBuild(async (ctx) => {
        // 1. Compilar páginas `.astro`/`.md` y actividades `.scorm({ source })`
        const astroTargets = collectAstroTargets(ctx.nodes);
        if (astroTargets.length > 0) {
          await compileStandaloneAstroTargets(
            astroTargets,
            ctx.assets,
            ctx.metadata.keyword,
            sharedTargetDir,
            options.tailwind
          );
        }

        // 2. Modo proyecto Astro completo (si runBuild está activo)
        if (options.runBuild) {
          await runAstroBuild(projectDir);
        }

        // 3. Recolectar assets de dist/_astro hacia sharedTargetDir si existe el dist del proyecto
        const astroDir = path.join(distDir, "_astro");
        if (existsSync(astroDir)) {
          await collectAstroAssets(astroDir, sharedTargetDir, ctx.assets, ctx.metadata.keyword);
        }

        // 4. Resolver páginas HTML compiladas en dist/content/<slug>/index.html
        const contentDir = path.join(distDir, "content");
        if (existsSync(contentDir)) {
          await resolveAstroHtmlNodes(ctx.nodes, contentDir, ctx.metadata.keyword);
        }
      })
      .onTransformAsset((asset, ctx) => {
        const ext = path.extname(asset.targetPath).toLowerCase();
        if (typeof asset.content === "string" && TEXT_EXTENSIONS.has(ext)) {
          return {
            ...asset,
            content: rewriteAstroPaths(asset.content, ctx.metadata.keyword),
          };
        }
        return asset;
      });
  };
}

type AstroTarget =
  | { kind: "html"; node: HtmlNode; routeSlug: string }
  | { kind: "scorm"; node: ContentServiceNode; routeSlug: string };

function isAstroSource(sourcePath?: string): boolean {
  return Boolean(sourcePath?.endsWith(".astro") || sourcePath?.endsWith(".md"));
}

function collectAstroTargets(
  nodes: CourseNode[],
  acc: AstroTarget[] = []
): AstroTarget[] {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      collectAstroTargets(node.children, acc);
    } else if (
      node.type === "html" &&
      node.content === undefined &&
      isAstroSource(node.sourcePath)
    ) {
      acc.push({ kind: "html", node, routeSlug: node.slug });
    } else if (
      node.type === "contentservice" &&
      !node.sourceDir &&
      isAstroSource(node.sourcePath)
    ) {
      // Sin guion bajo inicial: Astro ignora archivos en src/pages/ que empiezan con `_`
      acc.push({ kind: "scorm", node, routeSlug: `scorm-page-${node.slug}` });
    }
  }
  return acc;
}

async function compileStandaloneAstroTargets(
  targets: AstroTarget[],
  assets: StaticAsset[],
  keyword: string,
  sharedTargetDir: string,
  tailwindOption?: boolean
): Promise<void> {
  const stagingDir = path.resolve(
    process.cwd(),
    `.astro-staging-${crypto.randomUUID().slice(0, 8)}`
  );
  const pagesDir = path.join(stagingDir, "src", "pages");

  const useTailwind =
    tailwindOption !== undefined
      ? tailwindOption
      : existsSync(path.resolve(process.cwd(), "node_modules/@tailwindcss/vite"));

  const astroConfig = useTailwind
    ? `import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  output: "static",
  build: {
    inlineStylesheets: "always",
  },
  vite: {
    plugins: [tailwindcss()],
  },
});
`
    : `import { defineConfig } from "astro/config";
export default defineConfig({
  output: "static",
  build: {
    inlineStylesheets: "always",
  },
});
`;

  try {
    await mkdir(pagesDir, { recursive: true });
    await Bun.write(path.join(stagingDir, "astro.config.mjs"), astroConfig);

    for (const target of targets) {
      const src = path.resolve(target.node.sourcePath!);
      if (!existsSync(src)) {
        throw new Error(
          `No se encontró el archivo fuente para "${target.node.slug}": ${src}`
        );
      }
      const ext = path.extname(src);
      await copyFile(src, path.join(pagesDir, `${target.routeSlug}${ext}`));
    }

    await runAstroBuild(stagingDir);

    const outDist = path.join(stagingDir, "dist");
    const astroAssetsDir = path.join(outDist, "_astro");
    let hasHtmlTargets = false;

    for (const target of targets) {
      const htmlPath =
        target.routeSlug === "index"
          ? path.join(outDist, "index.html")
          : path.join(outDist, target.routeSlug, "index.html");

      if (!existsSync(htmlPath)) {
        throw new Error(
          `Astro no generó salida HTML esperada para "${target.node.slug}" en ${htmlPath}`
        );
      }

      const raw = await Bun.file(htmlPath).text();

      if (target.kind === "html") {
        hasHtmlTargets = true;
        target.node.content = rewriteAstroPaths(raw, keyword);
      } else {
        const scormOutDir = path.join(
          os.tmpdir(),
          "ponti-scorm-astro",
          `${keyword}-${target.node.slug}`
        );
        await rm(scormOutDir, { recursive: true, force: true });
        await mkdir(scormOutDir, { recursive: true });

        const withDriver = injectScormDriverTag(raw.replaceAll("/_astro", "./_astro"));
        await Bun.write(path.join(scormOutDir, "index.html"), withDriver);
        await Bun.write(path.join(scormOutDir, "scormdriver.js"), SCORM_12_DRIVER_JS);

        if (existsSync(astroAssetsDir)) {
          await cp(astroAssetsDir, path.join(scormOutDir, "_astro"), {
            recursive: true,
          });
        }

        target.node.sourceDir = scormOutDir;
        target.node.entry = "index.html";
      }
    }

    if (hasHtmlTargets && existsSync(astroAssetsDir)) {
      await collectAstroAssets(astroAssetsDir, sharedTargetDir, assets, keyword);
    }
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

function injectScormDriverTag(html: string): string {
  if (html.includes("scormdriver.js")) {
    return html;
  }
  const tag = '<script src="./scormdriver.js"></script>';
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n  ${tag}`);
  }
  return `${tag}\n${html}`;
}

async function runAstroBuild(rootDir: string): Promise<void> {
  const localBin = path.resolve(process.cwd(), "node_modules/.bin/astro");
  const cmd = existsSync(localBin) ? [localBin, "build"] : ["bunx", "astro", "build"];

  const proc = Bun.spawn(cmd, {
    cwd: rootDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    const stdout = await new Response(proc.stdout).text();
    throw new Error(`Error al compilar Astro (${exitCode}): ${stderr || stdout}`);
  }
}

async function collectAstroAssets(
  astroDir: string,
  sharedTargetDir: string,
  assets: StaticAsset[],
  keyword: string
): Promise<void> {
  const files = await walkFiles(astroDir);
  for (const file of files) {
    const rel = path.relative(astroDir, file);
    const ext = path.extname(file).toLowerCase();
    const targetPath = path.posix.join(sharedTargetDir, rel.split(path.sep).join("/"));

    if (TEXT_EXTENSIONS.has(ext)) {
      const raw = await Bun.file(file).text();
      assets.push({
        targetPath,
        content: rewriteAstroPaths(raw, keyword),
        materialType: "content",
      });
    } else {
      assets.push({
        targetPath,
        sourcePath: file,
        materialType: "content",
      });
    }
  }
}

async function resolveAstroHtmlNodes(
  nodes: CourseNode[],
  contentDir: string,
  keyword: string
): Promise<void> {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      await resolveAstroHtmlNodes(node.children, contentDir, keyword);
    } else if (node.type === "html") {
      await applyCompiledAstroHtml(node, contentDir, keyword);
    }
  }
}

async function applyCompiledAstroHtml(
  node: HtmlNode,
  contentDir: string,
  keyword: string
): Promise<void> {
  if (node.content !== undefined) {
    node.content = rewriteAstroPaths(node.content, keyword);
    return;
  }
  const candidate = path.join(contentDir, node.slug, "index.html");
  if (existsSync(candidate)) {
    const raw = await Bun.file(candidate).text();
    node.content = rewriteAstroPaths(raw, keyword);
  }
}

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full)));
    } else {
      results.push(full);
    }
  }
  return results;
}

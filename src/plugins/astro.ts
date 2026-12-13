import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Course } from "../core/Course";
import type { CourseNode, HtmlNode, StaticAsset } from "../core/types";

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
 * o proyectos Astro existentes, reescribiendo `/_astro` hacia `/Content/enforced/${keyword}`.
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
        // 1. Compilar páginas `.astro` sueltas declaradas con `.page(..., { source: "...astro" })`
        const astroNodes = collectAstroNodes(ctx.nodes);
        if (astroNodes.length > 0) {
          await compileStandaloneAstroPages(
            astroNodes,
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

function collectAstroNodes(nodes: CourseNode[], acc: HtmlNode[] = []): HtmlNode[] {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      collectAstroNodes(node.children, acc);
    } else if (
      node.type === "html" &&
      node.content === undefined &&
      (node.sourcePath?.endsWith(".astro") || node.sourcePath?.endsWith(".md"))
    ) {
      acc.push(node);
    }
  }
  return acc;
}

async function compileStandaloneAstroPages(
  nodes: HtmlNode[],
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

    for (const node of nodes) {
      const src = path.resolve(node.sourcePath!);
      if (!existsSync(src)) {
        throw new Error(`No se encontró el archivo fuente para "${node.slug}": ${src}`);
      }
      const ext = path.extname(src);
      await copyFile(src, path.join(pagesDir, `${node.slug}${ext}`));
    }

    await runAstroBuild(stagingDir);

    const outDist = path.join(stagingDir, "dist");
    for (const node of nodes) {
      const htmlPath =
        node.slug === "index"
          ? path.join(outDist, "index.html")
          : path.join(outDist, node.slug, "index.html");

      if (!existsSync(htmlPath)) {
        throw new Error(`Astro no generó salida HTML esperada para "${node.slug}" en ${htmlPath}`);
      }

      const raw = await Bun.file(htmlPath).text();
      node.content = rewriteAstroPaths(raw, keyword);
    }

    const astroAssetsDir = path.join(outDist, "_astro");
    if (existsSync(astroAssetsDir)) {
      await collectAstroAssets(astroAssetsDir, sharedTargetDir, assets, keyword);
    }
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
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

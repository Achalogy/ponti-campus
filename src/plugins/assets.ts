import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Course } from "../core/Course";
import type { CourseNode } from "../core/types";

export interface AssetsPluginOptions {
  /** Carpeta local cuyos archivos se copiarán al paquete del curso. */
  localDir?: string;
  /** Prefijo destino dentro del ZIP (por defecto: raíz `""`). */
  targetPrefix?: string;
  /**
   * Adaptador opcional para descargar imágenes remotas (ej. desde SharePoint vía PnPjs)
   * y convertirlas en assets locales dentro del paquete.
   */
  remoteResolver?: (url: string) => Promise<{ filename: string; data: Uint8Array }>;
}

/**
 * Plugin para recolectar assets locales y resolver recursos remotos (como imágenes de SharePoint).
 */
export function assetsPlugin(options: AssetsPluginOptions = {}) {
  return <TContext extends Record<string, unknown>, TSlugs extends string>(
    app: Course<TContext, TSlugs>
  ) => {
    return app.onBeforeBuild(async (ctx) => {
      if (options.localDir && existsSync(options.localDir)) {
        const files = await walkFiles(options.localDir);
        for (const file of files) {
          const rel = path.relative(options.localDir, file).split(path.sep).join("/");
          const targetPath = options.targetPrefix
            ? path.posix.join(options.targetPrefix, rel)
            : rel;
          ctx.assets.push({
            targetPath,
            sourcePath: file,
            materialType: "content",
          });
        }
      }

      if (options.remoteResolver) {
        await resolveModuleImages(ctx.nodes, ctx.assets, options.remoteResolver);
      }
    });
  };
}

async function resolveModuleImages(
  nodes: CourseNode[],
  assets: { targetPath: string; content?: string | Uint8Array; materialType?: string }[],
  resolver: NonNullable<AssetsPluginOptions["remoteResolver"]>
): Promise<void> {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      if (
        node.image?.src &&
        (node.image.src.startsWith("http://") || node.image.src.startsWith("https://"))
      ) {
        const { filename, data } = await resolver(node.image.src);
        node.image.src = filename;
        assets.push({
          targetPath: filename,
          content: data,
          materialType: "content",
        });
      }
      await resolveModuleImages(node.children, assets, resolver);
    }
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

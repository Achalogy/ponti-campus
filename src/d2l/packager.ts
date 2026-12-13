import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type {
  BuildContext,
  ContentServiceNode,
  CourseHooks,
  CourseNode,
  HtmlNode,
  PackageResult,
  StaticAsset,
} from "../core/types";
import { ScormBuilder } from "../scorm/ScormBuilder";
import { ManifestBuilder } from "./ManifestBuilder";
import { validatePackage, validateTree } from "./validator";
import { escapeXml } from "./xml";

/**
 * Materializa el árbol del curso, los assets estáticos y `imsmanifest.xml` en `ctx.outDir`,
 * ejecuta los hooks de ciclo de vida y validación, y opcionalmente genera un ZIP para Brightspace.
 */
export async function buildAndPackage<TContext extends Record<string, unknown>>(
  ctx: BuildContext<TContext>,
  hooks: CourseHooks<TContext>,
  zipPath?: string
): Promise<PackageResult> {
  // 1. Ejecutar hooks onBeforeBuild
  for (const hook of hooks.beforeBuild) {
    await hook(ctx);
  }

  // 2. Validar árbol del curso (detección de slugs repetidos)
  const treeErrors = validateTree(ctx.nodes).filter((i) => i.level === "error");
  if (treeErrors.length > 0) {
    const summary = treeErrors.map((e) => `[${e.code}] ${e.message}`).join("\n");
    throw new Error(`Validación del árbol del curso fallida:\n${summary}`);
  }

  // 3. Preparar directorio de salida limpio
  await rm(ctx.outDir, { recursive: true, force: true });
  await mkdir(ctx.outDir, { recursive: true });

  // 4. Transformar, deduplicar por hash SHA-256 y escribir assets estáticos
  const transformedAssets: StaticAsset[] = [];
  for (let asset of ctx.assets) {
    for (const hook of hooks.transformAsset) {
      const transformed = await hook(asset, ctx);
      if (transformed) {
        asset = transformed;
      }
    }
    transformedAssets.push(asset);
  }

  const { uniqueAssets: processedAssets, aliasMap } = await deduplicateAssets(transformedAssets);
  if (aliasMap.size > 0) {
    remapNodeImageAliases(ctx.nodes, aliasMap);
  }

  for (const asset of processedAssets) {
    const dest = path.join(ctx.outDir, asset.targetPath);
    await mkdir(path.dirname(dest), { recursive: true });

    if (asset.content !== undefined) {
      await Bun.write(dest, asset.content);
    } else if (asset.sourcePath) {
      await copyFile(asset.sourcePath, dest);
    }
  }

  // 5. Materializar páginas HTML y descriptores ContentService del árbol (remapeando aliases)
  await materializeNodes(ctx.nodes, ctx.outDir, { itemCounter: 0 }, aliasMap);

  // 5. Construir imsmanifest.xml
  const builder = new ManifestBuilder();
  const manifest = builder.build(ctx.metadata, ctx.nodes, processedAssets);
  let manifestXml = manifest.xml;

  for (const hook of hooks.manifestReady) {
    const updated = await hook(manifestXml, ctx);
    if (typeof updated === "string") {
      manifestXml = updated;
    }
  }

  const manifestPath = path.join(ctx.outDir, "imsmanifest.xml");
  await Bun.write(manifestPath, manifestXml);

  // 6. Validar integridad del paquete
  const issues = validatePackage(manifestXml, ctx.outDir);
  const errors = issues.filter((i) => i.level === "error");
  if (errors.length > 0) {
    const summary = errors.map((e) => `[${e.code}] ${e.message}`).join("\n");
    throw new Error(`Validación del paquete D2L fallida:\n${summary}`);
  }

  // 7. Crear ZIP con imsmanifest.xml en la raíz exacta
  const resolvedZipPath = zipPath
    ? path.resolve(zipPath)
    : path.resolve(`${ctx.outDir}.zip`);

  if (zipPath) {
    await mkdir(path.dirname(resolvedZipPath), { recursive: true });
    await rm(resolvedZipPath, { force: true });

    const proc = Bun.spawn(["zip", "-r", "-q", resolvedZipPath, "."], {
      cwd: path.resolve(ctx.outDir),
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(`Error al comprimir el paquete ZIP (${exitCode}): ${stderr}`);
    }
  }

  const result: PackageResult = {
    outDir: ctx.outDir,
    zipPath: zipPath ? resolvedZipPath : "",
    manifestPath,
    stats: {
      items: manifest.stats.items,
      resources: manifest.stats.resources,
      assets: processedAssets.length,
    },
  };

  for (const hook of hooks.afterPackage) {
    await hook(result, ctx);
  }

  return result;
}

async function materializeNodes(
  nodes: CourseNode[],
  outDir: string,
  state: { itemCounter: number },
  aliasMap: Map<string, string>
): Promise<void> {
  for (const node of nodes) {
    state.itemCounter += 1;
    const currentId = state.itemCounter;

    if (node.type === "wrapper") {
      await materializeNodes(node.children, outDir, state, aliasMap);
    } else if (node.type === "html") {
      await writeHtmlNode(node, outDir, aliasMap);
    } else if (node.type === "contentservice") {
      await writeContentServiceNode(node, currentId, outDir);
    }
  }
}

async function writeHtmlNode(
  node: HtmlNode,
  outDir: string,
  aliasMap: Map<string, string>
): Promise<void> {
  const dest = path.join(outDir, `${node.slug}.html`);
  await mkdir(path.dirname(dest), { recursive: true });

  let html: string;
  if (node.content !== undefined) {
    html = node.content;
  } else if (node.sourcePath) {
    const file = Bun.file(node.sourcePath);
    if (!(await file.exists())) {
      throw new Error(`No se encontró el archivo fuente para "${node.slug}": ${node.sourcePath}`);
    }
    html = await file.text();
  } else {
    // HTML mínimo por defecto si no se proveyó contenido ni archivo fuente
    html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>${escapeXml(node.title)}</title>
</head>
<body>
  <h1>${escapeXml(node.title)}</h1>
</body>
</html>
`;
  }

  for (const [dup, canonical] of aliasMap.entries()) {
    html = html.replaceAll(dup, canonical);
  }
  await Bun.write(dest, html);
}

async function writeContentServiceNode(
  node: ContentServiceNode,
  itemId: number,
  outDir: string
): Promise<void> {
  const csTopicPath = path.join(outDir, `cs_topic_${itemId}.xml`);
  const zipRelPath = `contentservice_objects/${node.contentId}_latest.zip`;
  const zipAbsPath = path.join(outDir, zipRelPath);

  const topicXml = `<content-service-topic>
  <source>contentservice_objects\\${node.contentId}_latest.zip</source>
  <content-id>${node.contentId}</content-id>
  <revision-tag>latest</revision-tag>
  <is-non-lti>True</is-non-lti>
  <content-title>${escapeXml(node.slug)}.zip</content-title>
  <recommended-player>${node.recommendedPlayer}</recommended-player>
  <player-show-nav-bar>${node.showNavBar ? "True" : "False"}</player-show-nav-bar>
  <review-retake>${node.reviewRetake ? "True" : "False"}</review-retake>
  <create-grade>${node.createGrade ? "True" : "False"}</create-grade>
  <grade-calculation-method>${node.gradeCalculationMethod}</grade-calculation-method>
</content-service-topic>
`;
  await Bun.write(csTopicPath, topicXml);

  if (node.sourceDir) {
    const scorm = new ScormBuilder();
    await scorm.packDirectory({
      sourceDir: node.sourceDir,
      zipPath: zipAbsPath,
      identifier: node.contentId,
      title: node.title,
      entryHref: node.entry,
    });
  }
}

async function deduplicateAssets(assets: StaticAsset[]): Promise<{
  uniqueAssets: StaticAsset[];
  aliasMap: Map<string, string>;
}> {
  const seenTargets = new Set<string>();
  const hashToTarget = new Map<string, string>();
  const aliasMap = new Map<string, string>();
  const uniqueAssets: StaticAsset[] = [];

  for (const asset of assets) {
    if (seenTargets.has(asset.targetPath)) {
      continue;
    }

    const bytes = await readAssetBytes(asset);
    if (bytes) {
      const hasher = new Bun.CryptoHasher("sha256");
      hasher.update(bytes);
      const hash = hasher.digest("hex");
      const existingTarget = hashToTarget.get(hash);

      if (existingTarget && (asset.materialType ?? "content") === "content") {
        aliasMap.set(asset.targetPath, existingTarget);
        continue;
      }
      hashToTarget.set(hash, asset.targetPath);
    }

    seenTargets.add(asset.targetPath);
    uniqueAssets.push(asset);
  }

  return { uniqueAssets, aliasMap };
}

async function readAssetBytes(asset: StaticAsset): Promise<Uint8Array | null> {
  if (asset.content !== undefined) {
    return typeof asset.content === "string"
      ? new TextEncoder().encode(asset.content)
      : asset.content;
  }
  if (asset.sourcePath) {
    const file = Bun.file(asset.sourcePath);
    if (await file.exists()) {
      return new Uint8Array(await file.arrayBuffer());
    }
  }
  return null;
}

function remapNodeImageAliases(
  nodes: CourseNode[],
  aliasMap: Map<string, string>
): void {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      if (node.image?.src) {
        const base = path.basename(node.image.src);
        const canonical = aliasMap.get(base) ?? aliasMap.get(node.image.src);
        if (canonical) {
          node.image.src = canonical;
        }
      }
      if (node.descriptionHtml) {
        for (const [dup, canonical] of aliasMap.entries()) {
          node.descriptionHtml = node.descriptionHtml.replaceAll(dup, canonical);
        }
      }
      remapNodeImageAliases(node.children, aliasMap);
    }
  }
}

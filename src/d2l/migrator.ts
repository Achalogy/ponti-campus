import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

export interface MigrationResult {
  outDir: string;
  entryFile: string;
  metadata: {
    title: string;
    keyword: string;
    manifestId: string;
    language: string;
  };
  stats: {
    modules: number;
    pages: number;
    quizzes: number;
    dropboxes: number;
    discussions: number;
    scorm: number;
    assets: number;
    configs: number;
  };
}

interface ParsedResource {
  identifier: string;
  materialType: string;
  href: string;
}

interface ParsedItem {
  identifier: string;
  identifierref: string;
  title: string;
  description: string;
  resourceTypeKey: string;
  dateStart?: string;
  dateEnd?: string;
  dateDue?: string;
  children: ParsedItem[];
}

const D2L_CONFIG_TYPES = new Set([
  "d2lsyllabus",
  "d2ldropbox",
  "d2lgrades",
  "d2lgroups",
  "d2ldiscussion",
  "d2lcourseimage",
  "d2lorgunitconfig",
]);

/**
 * Migra un paquete ZIP exportado de Brightspace (D2L) a un proyecto TypeScript
 * completo (`curso.ts`, `pages/`, `scorm/`, `assets/` y `config/`) compatible con `@achadev/ponti-campus`.
 */
export async function fromD2LZip(
  zipPath: string,
  targetDir: string
): Promise<MigrationResult> {
  const absZip = path.resolve(zipPath);
  if (!existsSync(absZip)) {
    throw new Error(`No se encontró el archivo ZIP: ${absZip}`);
  }

  const outDir = path.resolve(targetDir);
  const staging = path.join(outDir, ".migrate-tmp");
  const pagesDir = path.join(outDir, "pages");
  const scormBaseDir = path.join(outDir, "scorm");
  const assetsDir = path.join(outDir, "assets");
  const configDir = path.join(outDir, "config");

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  await mkdir(pagesDir, { recursive: true });

  try {
    const proc = Bun.spawn(["unzip", "-q", "-o", absZip, "-d", staging], {
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(`Error al descomprimir "${absZip}": ${stderr}`);
    }

    const manifestFile = path.join(staging, "imsmanifest.xml");
    if (!existsSync(manifestFile)) {
      throw new Error(`El ZIP "${absZip}" no contiene imsmanifest.xml en la raíz.`);
    }

    const rawXml = (await Bun.file(manifestFile).text()).replace(/^\uFEFF/, "");
    const metadata = parseMetadata(rawXml);
    const resources = parseResources(rawXml);
    const items = parseOrganizationItems(rawXml);

    const usedSlugs = new Set<string>();
    const referencedResourceIds = new Set<string>();
    const handledFiles = new Set<string>(["imsmanifest.xml"]);
    const stats = {
      modules: 0,
      pages: 0,
      quizzes: 0,
      dropboxes: 0,
      discussions: 0,
      scorm: 0,
      assets: 0,
      configs: 0,
    };

    const renderChildren = async (
      nodes: ParsedItem[],
      indent: string
    ): Promise<string[]> => {
      const lines: string[] = [];

      for (const item of nodes) {
        if (item.identifierref) {
          referencedResourceIds.add(item.identifierref);
        }
        const res = resources.get(item.identifierref);
        const titleStr = JSON.stringify(item.title || "Sin título");

        if (res?.materialType === "contentmodule" || item.children.length > 0) {
          stats.modules += 1;
          const childLines = await renderChildren(item.children, `${indent}    `);
          const modOptions = item.description
            ? `, { descriptionHtml: ${JSON.stringify(item.description)} }`
            : "";

          if (childLines.length > 0) {
            lines.push(`${indent}.module(${titleStr}, (mod) =>`);
            lines.push(`${indent}  mod`);
            lines.push(...childLines);
            lines.push(`${indent}${modOptions ? modOptions : ""})`);
          } else {
            lines.push(
              `${indent}.module(${titleStr}, (mod) => mod${modOptions ? `, ${modOptions.slice(2)}` : ""})`
            );
          }
          continue;
        }

        const slug = uniqueSlug(item.title || item.identifier, usedSlugs);

        if (
          item.resourceTypeKey === "D2L.ContentService" ||
          res?.materialType === "contentservice"
        ) {
          stats.scorm += 1;
          const scormOpts = await extractContentService(
            staging,
            res?.href ?? "",
            slug,
            item.title || slug,
            scormBaseDir
          );
          lines.push(`${indent}.scorm(${JSON.stringify(slug)}, ${scormOpts})`);
        } else if (item.resourceTypeKey === "D2L.LE.Quizzing.Quiz") {
          stats.quizzes += 1;
          lines.push(
            `${indent}.quiz(${JSON.stringify(slug)}, ${renderQuickLinkObj(item, res)})`
          );
        } else if (item.resourceTypeKey === "D2L.LE.Dropbox.Dropbox") {
          stats.dropboxes += 1;
          lines.push(
            `${indent}.dropbox(${JSON.stringify(slug)}, ${renderQuickLinkObj(item, res)})`
          );
        } else if (item.resourceTypeKey === "D2L.LE.Discussions.DiscussionTopic") {
          stats.discussions += 1;
          lines.push(
            `${indent}.discussion(${JSON.stringify(slug)}, ${renderQuickLinkObj(item, res)})`
          );
        } else if (res?.materialType === "contentlink") {
          lines.push(
            `${indent}.quicklink(${JSON.stringify(slug)}, { type: "custom", ...${renderQuickLinkObj(item, res)} })`
          );
        } else {
          stats.pages += 1;
          const relHref = decodeURIComponent(res?.href ?? "").replaceAll("\\", "/");
          const srcHtml = relHref ? path.join(staging, relHref) : "";
          const destRel = `./pages/${slug}.html`;
          if (srcHtml && existsSync(srcHtml)) {
            handledFiles.add(relHref);
            // Reescribir rutas antiguas `/content/enforced/<curso>/<archivo>` a rutas relativas si el archivo existe en el ZIP
            const rawHtml = await Bun.file(srcHtml).text();
            const fixedHtml = rawHtml.replace(
              /\/content\/enforced\/[^/"'\s]+\/([^"'\s<>]+)/gi,
              (fullMatch, relAsset: string) => {
                const decoded = decodeURIComponent(relAsset);
                return existsSync(path.join(staging, decoded)) ? decoded : fullMatch;
              }
            );
            await Bun.write(path.join(pagesDir, `${slug}.html`), fixedHtml);
          } else {
            await Bun.write(
              path.join(pagesDir, `${slug}.html`),
              `<!DOCTYPE html><html lang="es-co"><head><meta charset="UTF-8" /><title>${item.title}</title></head><body><h1>${item.title}</h1></body></html>`
            );
          }
          lines.push(
            `${indent}.page(${JSON.stringify(slug)}, { title: ${titleStr}, source: ${JSON.stringify(destRel)} })`
          );
        }
      }

      return lines;
    };

    const bodyLines = await renderChildren(items, "  ");

    // Migrar XMLs de configuración de D2L y assets estáticos no referenciados como <item>
    const extraLines: string[] = [];
    for (const [id, res] of resources.entries()) {
      if (referencedResourceIds.has(id) || !res.href) {
        continue;
      }
      const relHref = decodeURIComponent(res.href).replaceAll("\\", "/");
      const srcPath = path.join(staging, relHref);
      if (!existsSync(srcPath)) {
        continue;
      }

      if (D2L_CONFIG_TYPES.has(res.materialType)) {
        stats.configs += 1;
        handledFiles.add(relHref);
        await mkdir(configDir, { recursive: true });
        const destFile = path.join(configDir, path.basename(relHref));
        await copyFile(srcPath, destFile);
        const relDest = `./config/${path.basename(relHref)}`;
        extraLines.push(
          `  .d2lConfig(${JSON.stringify(res.materialType)}, { source: ${JSON.stringify(relDest)} }, ${JSON.stringify(relHref)})`
        );
      } else if (res.materialType === "content") {
        stats.assets += 1;
        handledFiles.add(relHref);
        const destFile = path.join(assetsDir, relHref);
        await mkdir(path.dirname(destFile), { recursive: true });
        await copyFile(srcPath, destFile);
        const relDest = `./assets/${relHref}`;
        extraLines.push(
          `  .asset(${JSON.stringify(relHref)}, { source: ${JSON.stringify(relDest)} })`
        );
      }
    }

    // Copiar imágenes, documentos y demás archivos estáticos del ZIP no declarados en <resources>
    const allStagingFiles = await walkStagingFiles(staging);
    for (const relFile of allStagingFiles) {
      if (
        handledFiles.has(relFile) ||
        relFile.startsWith("contentservice_objects/") ||
        /^cs_topic_\d+\.xml$/i.test(relFile) ||
        /\.(?:xml|html?)$/i.test(relFile)
      ) {
        continue;
      }
      stats.assets += 1;
      handledFiles.add(relFile);
      const destFile = path.join(assetsDir, relFile);
      await mkdir(path.dirname(destFile), { recursive: true });
      await copyFile(path.join(staging, relFile), destFile);
      extraLines.push(
        `  .asset(${JSON.stringify(relFile)}, { source: ${JSON.stringify(`./assets/${relFile}`)} })`
      );
    }

    const entryFile = path.join(outDir, "curso.ts");

    const script = [
      'import { Course } from "@achadev/ponti-campus";',
      "",
      "await new Course({",
      `  title: ${JSON.stringify(metadata.title)},`,
      `  keyword: ${JSON.stringify(metadata.keyword)},`,
      `  manifestId: ${JSON.stringify(metadata.manifestId)},`,
      `  language: ${JSON.stringify(metadata.language)},`,
      "})",
      ...extraLines,
      ...bodyLines,
      "  .listen(4321);",
      "",
    ].join("\n");

    await Bun.write(entryFile, script);

    return {
      outDir,
      entryFile,
      metadata,
      stats,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function extractContentService(
  stagingDir: string,
  csTopicHref: string,
  slug: string,
  title: string,
  scormBaseDir: string
): Promise<string> {
  const fields: string[] = [`title: ${JSON.stringify(title)}`];
  const topicPath = csTopicHref ? path.join(stagingDir, csTopicHref) : "";

  if (topicPath && existsSync(topicPath)) {
    const topicXml = await Bun.file(topicPath).text();
    const sourceRel = topicXml
      .match(/<source>([\s\S]*?)<\/source>/)?.[1]
      ?.trim()
      .replaceAll("\\", "/");
    const contentId = topicXml.match(/<content-id>([\s\S]*?)<\/content-id>/)?.[1]?.trim();
    const createGrade = topicXml.match(/<create-grade>([\s\S]*?)<\/create-grade>/)?.[1]?.trim();

    if (contentId) {
      fields.push(`contentId: ${JSON.stringify(contentId)}`);
    }
    if (createGrade?.toLowerCase() === "true") {
      fields.push("createGrade: true");
    }

    if (sourceRel) {
      const scormZip = path.join(stagingDir, sourceRel);
      if (existsSync(scormZip)) {
        const destScormDir = path.join(scormBaseDir, slug);
        await mkdir(destScormDir, { recursive: true });
        const proc = Bun.spawn(["unzip", "-q", "-o", scormZip, "-d", destScormDir], {
          stderr: "pipe",
        });
        const exitCode = await proc.exited;
        if (exitCode === 0) {
          fields.push(`sourceDir: ${JSON.stringify(`./scorm/${slug}`)}`);
        }
      }
    }
  }

  return `{ ${fields.join(", ")} }`;
}

function renderQuickLinkObj(item: ParsedItem, res?: ParsedResource): string {
  const fields: string[] = [`title: ${JSON.stringify(item.title)}`];
  const href = res?.href ?? "";
  const ouMatch = href.match(/[?&]ou=(\d+)/);
  const rCodeMatch = href.match(/[?&]rCode=([^&]+)/);
  fields.push(`orgUnitId: ${JSON.stringify(ouMatch?.[1] ?? "0")}`);
  if (rCodeMatch?.[1]) {
    fields.push(`rCode: ${JSON.stringify(rCodeMatch[1])}`);
  } else if (href) {
    fields.push(`href: ${JSON.stringify(href)}`);
  }
  if (item.dateStart) fields.push(`dateStart: ${JSON.stringify(item.dateStart)}`);
  if (item.dateEnd) fields.push(`dateEnd: ${JSON.stringify(item.dateEnd)}`);
  if (item.dateDue) fields.push(`dateDue: ${JSON.stringify(item.dateDue)}`);
  if (item.description) fields.push(`description: ${JSON.stringify(item.description)}`);
  return `{ ${fields.join(", ")} }`;
}

function parseMetadata(xml: string): MigrationResult["metadata"] {
  const manifestId = xml.match(/<manifest\b[^>]*\bidentifier="([^"]+)"/)?.[1] ?? "D2L_MIGRATED";
  const titleRaw =
    xml.match(/<imsmd:title>\s*<imsmd:langstring[^>]*>([\s\S]*?)<\/imsmd:langstring>/i)?.[1] ??
    "Curso Migrado";
  const keywordRaw =
    xml.match(/<imsmd:keyword>\s*<imsmd:langstring[^>]*>([\s\S]*?)<\/imsmd:langstring>/i)?.[1] ??
    "000000_0000_0000";
  const langRaw =
    xml.match(/<imsmd:language>([\s\S]*?)<\/imsmd:language>/i)?.[1] ?? "es-co";

  return {
    title: decodeXmlEntities(titleRaw.trim()),
    keyword: decodeXmlEntities(keywordRaw.trim()),
    manifestId: decodeXmlEntities(manifestId.trim()),
    language: decodeXmlEntities(langRaw.trim()),
  };
}

function parseResources(xml: string): Map<string, ParsedResource> {
  const map = new Map<string, ParsedResource>();
  const matches = xml.matchAll(/<resource\b([^>]*?)\/?>/g);
  for (const match of matches) {
    const attrs = match[1];
    const id = getAttr(attrs, "identifier");
    if (!id) continue;
    map.set(id, {
      identifier: id,
      materialType: getAttr(attrs, "d2l_2p0:material_type") ?? "",
      href: decodeXmlEntities(getAttr(attrs, "href") ?? ""),
    });
  }
  return map;
}

function parseOrganizationItems(xml: string): ParsedItem[] {
  const orgMatch = xml.match(/<organization\b[^>]*>([\s\S]*?)<\/organization>/);
  if (!orgMatch) return [];
  const body = orgMatch[1];

  const rootItems: ParsedItem[] = [];
  const stack: ParsedItem[] = [];
  const tokenRegex = /<\/?item\b[^>]*\/?>|<title>([\s\S]*?)<\/title>/g;

  for (const match of body.matchAll(tokenRegex)) {
    const token = match[0];
    if (match[1] !== undefined) {
      const current = stack[stack.length - 1];
      if (current && !current.title) {
        current.title = decodeXmlEntities(match[1].trim());
      }
      continue;
    }

    if (token.startsWith("</item")) {
      stack.pop();
      continue;
    }

    const item: ParsedItem = {
      identifier: getAttr(token, "identifier") ?? "",
      identifierref: getAttr(token, "identifierref") ?? "",
      title: "",
      description: decodeXmlEntities(getAttr(token, "description") ?? ""),
      resourceTypeKey: getAttr(token, "resource_type_key") ?? "",
      dateStart: getAttr(token, "date_start"),
      dateEnd: getAttr(token, "date_end"),
      dateDue: getAttr(token, "date_due"),
      children: [],
    };

    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(item);
    } else {
      rootItems.push(item);
    }

    if (!token.endsWith("/>")) {
      stack.push(item);
    }
  }

  return rootItems;
}

function getAttr(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`\\b${escaped}="([^"]*)"`));
  return match?.[1];
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&#xD;", "\r")
    .replaceAll("&#xA;", "\n")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function uniqueSlug(raw: string, used: Set<string>): string {
  const base =
    raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "pagina";

  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

async function walkStagingFiles(rootDir: string, currentDir = rootDir): Promise<string[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkStagingFiles(rootDir, full)));
    } else {
      results.push(path.relative(rootDir, full).split(path.sep).join("/"));
    }
  }
  return results.sort();
}

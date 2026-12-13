import { existsSync } from "node:fs";
import path from "node:path";
import type { CourseNode } from "../core/types";

export interface ValidationIssue {
  level: "error" | "warning";
  code: string;
  message: string;
}

/**
 * Verifica el árbol del curso en busca de slugs repetidos entre páginas HTML.
 */
export function validateTree(nodes: CourseNode[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seenHtmlSlugs = new Set<string>();

  const walk = (items: CourseNode[]) => {
    for (const node of items) {
      if (node.type === "wrapper") {
        walk(node.children);
      } else if (node.type === "html") {
        if (seenHtmlSlugs.has(node.slug)) {
          issues.push({
            level: "error",
            code: "DUPLICATE_SLUG",
            message: `El slug de página "${node.slug}" está duplicado en el curso.`,
          });
        }
        seenHtmlSlugs.add(node.slug);
      }
    }
  };

  walk(nodes);
  return issues;
}

/**
 * Valida un `imsmanifest.xml` generado y su directorio de salida frente a
 * las reglas de Brightspace/D2L y errores comunes.
 */
export function validatePackage(
  manifestXml: string,
  outDir?: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // 1. Verificar comas sueltas por interpolación cruda de arreglos
  if (/,\s*<(?:item|resource)\b/.test(manifestXml)) {
    issues.push({
      level: "error",
      code: "XML_STRAY_COMMA",
      message: "Se detectó una coma suelta antes de <item> o <resource> en imsmanifest.xml.",
    });
  }

  // 2. Verificar rutas /_astro/ sin reescribir
  if (manifestXml.includes("/_astro/")) {
    issues.push({
      level: "error",
      code: "UNREWRITTEN_ASTRO_PATH",
      message: "Se encontró '/_astro/' sin reescribir en imsmanifest.xml.",
    });
  }

  // 3. Recolectar <resource identifier="..."> y verificar <item identifierref="...">
  const resourceIds = new Set<string>();
  const resourceMatches = manifestXml.matchAll(/<resource\b[^>]*\bidentifier="([^"]+)"/g);
  for (const match of resourceMatches) {
    const id = match[1];
    if (resourceIds.has(id)) {
      issues.push({
        level: "error",
        code: "DUPLICATE_RESOURCE_ID",
        message: `ID de recurso duplicado: "${id}".`,
      });
    }
    resourceIds.add(id);
  }

  const refMatches = manifestXml.matchAll(/<item\b[^>]*\bidentifierref="([^"]+)"/g);
  for (const match of refMatches) {
    const ref = match[1];
    if (!resourceIds.has(ref)) {
      issues.push({
        level: "error",
        code: "ORPHAN_IDENTIFIERREF",
        message: `El <item> referencia "${ref}", pero no existe en <resources>.`,
      });
    }
  }

  // 4. Verificar d2l_2p0:id secuencial (1..N)
  const d2lIds: number[] = [];
  const d2lIdMatches = manifestXml.matchAll(/\bd2l_2p0:id="(\d+)"/g);
  for (const match of d2lIdMatches) {
    d2lIds.push(Number(match[1]));
  }
  for (let i = 0; i < d2lIds.length; i++) {
    if (d2lIds[i] !== i + 1) {
      issues.push({
        level: "error",
        code: "NON_SEQUENTIAL_D2L_ID",
        message: `Se esperaba d2l_2p0:id="${i + 1}" en posición ${i + 1}, pero se encontró "${d2lIds[i]}".`,
      });
      break;
    }
  }

  // 5. Verificar que los archivos locales referenciados existan en outDir
  if (outDir) {
    const hrefMatches = manifestXml.matchAll(/<resource\b[^>]*\bhref="([^"]*)"/g);
    for (const match of hrefMatches) {
      const href = match[1];
      if (
        !href ||
        href.startsWith("/d2l/") ||
        href.startsWith("http://") ||
        href.startsWith("https://")
      ) {
        continue;
      }
      const fullPath = path.join(outDir, href);
      if (!existsSync(fullPath)) {
        issues.push({
          level: "error",
          code: "MISSING_RESOURCE_FILE",
          message: `El recurso "${href}" declarado en imsmanifest.xml no existe en "${outDir}".`,
        });
      }
    }
  }

  return issues;
}

import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { escapeXml } from "../d2l/xml";
import { SCORM_12_DRIVER_JS } from "./driver";

export interface ScormManifestOptions {
  identifier: string;
  title: string;
  entryHref: string;
  files: string[];
}

/**
 * Construye paquetes SCORM 1.2 autocontenidos (`imsmanifest.xml` con `adlcp:scormtype="sco"`
 * y listado explícito de `<file href="..." />`).
 */
export class ScormBuilder {
  /** Genera el `imsmanifest.xml` estándar de SCORM 1.2. */
  buildManifest(options: ScormManifestOptions): string {
    const filesXml = options.files
      .map((href) => `      <file href="${escapeXml(href)}" />`)
      .join("\n");

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<manifest identifier="${escapeXml(options.identifier)}" version="1.0"`,
      '  xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"',
      '  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"',
      '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
      "  <metadata>",
      "    <schema>ADL SCORM</schema>",
      "    <schemaversion>1.2</schemaversion>",
      "  </metadata>",
      '  <organizations default="org_1">',
      '    <organization identifier="org_1">',
      `      <title>${escapeXml(options.title)}</title>`,
      '      <item identifier="item_1" identifierref="r1">',
      `        <title>${escapeXml(options.title)}</title>`,
      "      </item>",
      "    </organization>",
      "  </organizations>",
      "  <resources>",
      `    <resource identifier="r1" type="webcontent" adlcp:scormtype="sco" href="${escapeXml(options.entryHref)}">`,
      filesXml,
      "    </resource>",
      "  </resources>",
      "</manifest>",
    ]
      .filter((line) => line.length > 0)
      .join("\n");
  }

  /**
   * Empaqueta un directorio de contenido en un archivo ZIP SCORM 1.2 válido.
   * Si el directorio no incluye `imsmanifest.xml`, lo genera automáticamente junto al micro-driver JS.
   */
  async packDirectory(options: {
    sourceDir: string;
    zipPath: string;
    identifier: string;
    title: string;
    entryHref?: string;
    includeDriver?: boolean;
  }): Promise<void> {
    const entryHref = options.entryHref ?? "index.html";
    const stagingDir = path.join(
      path.dirname(options.zipPath),
      `.scorm-staging-${options.identifier}`
    );

    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true });
    await cp(options.sourceDir, stagingDir, { recursive: true });

    if (options.includeDriver !== false) {
      const driverPath = path.join(stagingDir, "scormdriver.js");
      if (!existsSync(driverPath)) {
        await Bun.write(driverPath, SCORM_12_DRIVER_JS);
      }
    }

    const manifestPath = path.join(stagingDir, "imsmanifest.xml");
    if (!existsSync(manifestPath)) {
      const files = await walkRelativeFiles(stagingDir);
      const manifestXml = this.buildManifest({
        identifier: options.identifier,
        title: options.title,
        entryHref,
        files,
      });
      await Bun.write(manifestPath, manifestXml);
    }

    await mkdir(path.dirname(options.zipPath), { recursive: true });
    await rm(options.zipPath, { force: true });

    const proc = Bun.spawn(["zip", "-r", "-q", path.resolve(options.zipPath), "."], {
      cwd: path.resolve(stagingDir),
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    await rm(stagingDir, { recursive: true, force: true });

    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(`Error al empaquetar SCORM 1.2 (${exitCode}): ${stderr}`);
    }
  }
}

async function walkRelativeFiles(rootDir: string, currentDir = rootDir): Promise<string[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkRelativeFiles(rootDir, full)));
    } else {
      results.push(path.relative(rootDir, full).split(path.sep).join("/"));
    }
  }
  return results.sort();
}

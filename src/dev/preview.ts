import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  ContentServiceNode,
  CourseMetadata,
  CourseNode,
  PackageResult,
} from "../core/types";
import { escapeXml } from "../d2l/xml";

export interface PreviewOptions {
  port?: number;
  outDir?: string;
}

export interface PreviewServer {
  url: string;
  port: number;
  stop: () => void;
}

interface ScormPreviewRoute {
  dir: string;
  entry: string;
  node: ContentServiceNode;
}

interface ModulePreviewPage {
  id: number;
  title: string;
  descriptionHtml: string;
  children: Array<{ title: string; kind: string }>;
}

/**
 * Recolecta las rutas locales de paquetes SCORM (`sourceDir`) y detecta su archivo
 * HTML de entrada desde el `imsmanifest.xml` interno o `node.entry`.
 */
function collectScormRoutes(
  nodes: CourseNode[],
  routes: Map<string, ScormPreviewRoute> = new Map()
): Map<string, ScormPreviewRoute> {
  for (const node of nodes) {
    if (node.type === "wrapper") {
      collectScormRoutes(node.children, routes);
    } else if (node.type === "contentservice" && node.sourceDir) {
      const dir = path.resolve(node.sourceDir);
      if (existsSync(dir)) {
        const entry = resolveScormEntry(dir, node.entry);
        routes.set(node.slug, { dir, entry, node });
      }
    }
  }
  return routes;
}

/**
 * Detecta el punto de entrada de un paquete SCORM 1.2 (ej. `scormdriver/indexAPI.html`
 * o `index.html`) a partir de su `imsmanifest.xml`.
 */
function resolveScormEntry(scormDir: string, fallbackEntry: string): string {
  const manifestPath = path.join(scormDir, "imsmanifest.xml");
  if (existsSync(manifestPath)) {
    const xml = readFileSync(manifestPath, "utf8");
    const resourceTags = xml.matchAll(/<resource\b([^>]*)>/g);
    let firstHref: string | undefined;

    for (const match of resourceTags) {
      const attrs = match[1];
      const href = attrs.match(/\bhref="([^"]+)"/)?.[1];
      if (!href) continue;
      if (!firstHref) firstHref = href;
      if (/adlcp:scormtype="sco"/i.test(attrs)) {
        return href.replaceAll("\\", "/").replace(/^\/+/, "");
      }
    }

    if (firstHref) {
      return firstHref.replaceAll("\\", "/").replace(/^\/+/, "");
    }
  }
  return fallbackEntry.replaceAll("\\", "/").replace(/^\/+/, "");
}

/**
 * Construye el HTML de la vista de un módulo o submódulo (título, descripción/imagen
 * y listado de contenidos hijos), replicando la vista de módulo de Brightspace.
 */
function renderModuleOverviewHtml(
  page: ModulePreviewPage,
  language: string
): string {
  const childrenList =
    page.children.length > 0
      ? `<ul class="child-list">${page.children
          .map(
            (c) =>
              `<li><span>${escapeXml(c.title)}</span><span class="tag">${escapeXml(c.kind)}</span></li>`
          )
          .join("")}</ul>`
      : '<p class="empty">Este módulo no tiene contenidos hijos.</p>';

  return `<!DOCTYPE html>
<html lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeXml(page.title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1f2937; margin: 0; padding: 32px 40px; max-width: 920px; }
    h1 { font-size: 24px; margin: 0 0 20px; color: #0f172a; }
    .desc { margin-bottom: 28px; line-height: 1.6; }
    .desc img { max-width: 100%; height: auto; border-radius: 8px; }
    h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px; }
    .child-list { list-style: none; padding: 0; margin: 12px 0 0; }
    .child-list li { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
    .tag { font-size: 10px; text-transform: uppercase; padding: 2px 6px; border-radius: 4px; background: #eef2f7; color: #6b7280; }
    .empty { color: #6b7280; font-size: 14px; }
  </style>
</head>
<body>
  <h1>${escapeXml(page.title)}</h1>
  ${page.descriptionHtml ? `<div class="desc">${page.descriptionHtml}</div>` : ""}
  <h2>Contenido del módulo</h2>
  ${childrenList}
</body>
</html>`;
}

/**
 * Genera el HTML de la interfaz de previsualización del curso.
 */
function renderPreviewShell(
  metadata: Required<CourseMetadata>,
  nodes: CourseNode[],
  manifestXml: string,
  scormRoutes: Map<string, ScormPreviewRoute>,
  modulePages: Map<number, ModulePreviewPage>,
  liveReload: boolean
): string {
  const sidebarHtml = renderSidebarNodes(nodes, scormRoutes, modulePages, {
    modId: 0,
    depth: 0,
  });
  const reloadScript = liveReload
    ? `<script>
        const evt = new EventSource('/__events');
        evt.addEventListener('reload', () => location.reload());
      </script>`
    : "";

  return `<!DOCTYPE html>
<html lang="${escapeXml(metadata.language)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Preview: ${escapeXml(metadata.title)}</title>
  <style>
    :root {
      --bg: #f5f7fa;
      --surface: #ffffff;
      --border: #d8dee6;
      --text: #1f2937;
      --muted: #6b7280;
      --primary: #006fbf;
      --primary-soft: #e6f2fb;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: var(--text);
      background: var(--bg);
      display: grid;
      grid-template-rows: 56px 1fr;
      height: 100vh;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 20px;
    }
    header .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      font-weight: 600;
    }
    header .badge {
      font-size: 12px;
      background: var(--primary-soft);
      color: var(--primary);
      padding: 3px 8px;
      border-radius: 999px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    header .actions {
      display: flex;
      gap: 8px;
    }
    button.tab {
      border: 1px solid var(--border);
      background: var(--surface);
      padding: 6px 12px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }
    button.tab.active {
      background: var(--primary);
      color: #fff;
      border-color: var(--primary);
    }
    main {
      display: grid;
      grid-template-columns: 320px 1fr;
      overflow: hidden;
    }
    aside {
      background: var(--surface);
      border-right: 1px solid var(--border);
      overflow-y: auto;
      padding: 16px;
    }
    .module-group {
      margin-top: 8px;
    }
    .module-children {
      padding-left: 12px;
      border-left: 2px solid #eef2f7;
      margin-left: 6px;
    }
    .mod-btn {
      font-weight: 600;
      font-size: 13px;
      color: var(--text);
    }
    .nav-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      text-align: left;
      padding: 8px 10px;
      margin: 2px 0;
      border: none;
      background: transparent;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
      color: var(--text);
    }
    .nav-item:hover { background: var(--bg); }
    .nav-item.active {
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    .tag {
      flex-shrink: 0;
      font-size: 10px;
      text-transform: uppercase;
      padding: 2px 6px;
      border-radius: 4px;
      background: #eef2f7;
      color: var(--muted);
    }
    .viewer {
      position: relative;
      height: 100%;
      overflow: hidden;
      background: var(--surface);
    }
    iframe {
      width: 100%;
      height: 100%;
      border: none;
    }
    pre#manifest-view {
      display: none;
      margin: 0;
      padding: 20px;
      height: 100%;
      overflow: auto;
      font-size: 12px;
      line-height: 1.5;
      background: #0f172a;
      color: #e2e8f0;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>${escapeXml(metadata.title)}</span>
      <span class="badge">${escapeXml(metadata.keyword)}</span>
    </div>
    <div class="actions">
      <button class="tab active" id="btn-content" onclick="showTab('content')">Contenido</button>
      <button class="tab" id="btn-manifest" onclick="showTab('manifest')">imsmanifest.xml</button>
    </div>
  </header>
  <main>
    <aside>
      ${sidebarHtml}
    </aside>
    <section class="viewer">
      <iframe id="frame" src="about:blank"></iframe>
      <pre id="manifest-view">${escapeXml(manifestXml)}</pre>
    </section>
  </main>
  <script>
    // Simulador local de la API SCORM 1.2 / 2004 para ejecutar SCOs dentro del preview
    let scormStore = {};
    window.API = {
      LMSInitialize: () => "true",
      LMSFinish: () => "true",
      LMSGetValue: (key) => scormStore[key] ?? "",
      LMSSetValue: (key, val) => { scormStore[key] = String(val); return "true"; },
      LMSCommit: () => "true",
      LMSGetLastError: () => "0",
      LMSGetErrorString: () => "No error",
      LMSGetDiagnostic: () => "",
    };
    window.API_1484_11 = {
      Initialize: () => "true",
      Terminate: () => "true",
      GetValue: (key) => scormStore[key] ?? "",
      SetValue: (key, val) => { scormStore[key] = String(val); return "true"; },
      Commit: () => "true",
      GetLastError: () => "0",
      GetErrorString: () => "No error",
      GetDiagnostic: () => "",
    };

    const frame = document.getElementById('frame');
    const manifestView = document.getElementById('manifest-view');
    const btnContent = document.getElementById('btn-content');
    const btnManifest = document.getElementById('btn-manifest');

    function selectItem(btn, url) {
      document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
      btn.classList.add('active');
      scormStore = {};
      showTab('content');
      frame.src = url;
    }

    function showTab(tab) {
      if (tab === 'manifest') {
        frame.style.display = 'none';
        manifestView.style.display = 'block';
        btnManifest.classList.add('active');
        btnContent.classList.remove('active');
      } else {
        manifestView.style.display = 'none';
        frame.style.display = 'block';
        btnContent.classList.add('active');
        btnManifest.classList.remove('active');
      }
    }

    const first = document.querySelector('.nav-item[data-url]');
    if (first) first.click();
  </script>
  ${reloadScript}
</body>
</html>`;
}

function renderSidebarNodes(
  nodes: CourseNode[],
  scormRoutes: Map<string, ScormPreviewRoute>,
  modulePages: Map<number, ModulePreviewPage>,
  state: { modId: number; depth: number }
): string {
  return nodes
    .map((node) => {
      if (node.type === "wrapper") {
        state.modId += 1;
        const currentModId = state.modId;
        const descHtml =
          node.descriptionHtml ??
          (node.image
            ? `<center><img src="${escapeXml(
                node.image.src.startsWith("http")
                  ? node.image.src
                  : `/${path.basename(node.image.src)}`
              )}" alt="${escapeXml(node.image.alt)}"${
                node.image.style ? ` style="${escapeXml(node.image.style)}"` : ""
              } /></center>`
            : "");

        modulePages.set(currentModId, {
          id: currentModId,
          title: node.title,
          descriptionHtml: descHtml,
          children: node.children.map((c) => ({
            title: c.title,
            kind:
              c.type === "wrapper"
                ? "Módulo"
                : c.type === "html"
                  ? "HTML"
                  : c.type === "contentservice"
                    ? "SCORM"
                    : c.linkType,
          })),
        });

        const modUrl = `/__module/${currentModId}`;
        const childrenHtml = renderSidebarNodes(
          node.children,
          scormRoutes,
          modulePages,
          { modId: state.modId, depth: state.depth + 1 }
        );
        // Sincronizar contador de módulos tras recursión
        state.modId = modulePages.size;

        return `
          <div class="module-group">
            <button class="nav-item mod-btn" data-url="${modUrl}" onclick="selectItem(this, this.dataset.url)">
              <span>${escapeXml(node.title)}</span>
              <span class="tag">${state.depth === 0 ? "Módulo" : "Tema"}</span>
            </button>
            ${childrenHtml ? `<div class="module-children">${childrenHtml}</div>` : ""}
          </div>
        `;
      }

      if (node.type === "html") {
        const url = `/${node.slug}.html`;
        return `<button class="nav-item" data-url="${escapeXml(url)}" onclick="selectItem(this, this.dataset.url)">
          <span>${escapeXml(node.title)}</span>
          <span class="tag">HTML</span>
        </button>`;
      }

      if (node.type === "quicklink") {
        const url = `data:text/html;charset=utf-8,${encodeURIComponent(
          `<div style="font-family:system-ui,sans-serif;padding:32px;max-width:720px">
            <h2>${escapeXml(node.title)}</h2>
            <p><strong>Tipo:</strong> <code>${escapeXml(node.linkType)}</code> | <strong>OrgUnit:</strong> <code>${escapeXml(node.orgUnitId)}</code></p>
            ${node.dateDue ? `<p><strong>Fecha límite:</strong> <code>${escapeXml(node.dateDue)}</code></p>` : ""}
            ${node.description ? `<hr /><div style="margin-top:16px">${node.description}</div>` : ""}
          </div>`
        )}`;
        return `<button class="nav-item" data-url="${escapeXml(url)}" onclick="selectItem(this, this.dataset.url)">
          <span>${escapeXml(node.title)}</span>
          <span class="tag">${escapeXml(node.linkType)}</span>
        </button>`;
      }

      const route = scormRoutes.get(node.slug);
      const scormUrl = route
        ? `/__scorm/${encodeURIComponent(node.slug)}/${route.entry}`
        : `data:text/html;charset=utf-8,${encodeURIComponent(
            `<div style="font-family:system-ui,sans-serif;padding:32px;max-width:680px">
              <h2>Paquete SCORM: ${escapeXml(node.title)}</h2>
              <p><strong>Content ID:</strong> <code>${escapeXml(node.contentId)}</code></p>
              <p><strong>Calificable:</strong> <code>${node.createGrade ? "Sí" : "No"}</code></p>
              <p style="color:#6b7280">No se encontró un directorio local <code>sourceDir</code> para renderizar el contenido interactivo en el preview.</p>
            </div>`
          )}`;

      return `<button class="nav-item" data-url="${escapeXml(scormUrl)}" onclick="selectItem(this, this.dataset.url)">
        <span>${escapeXml(node.title)}</span>
        <span class="tag">SCORM</span>
      </button>`;
    })
    .join("\n");
}

/**
 * Inicia un servidor HTTP con Bun para previsualizar el curso construido y retorna su URL.
 */
export async function startPreviewServer(
  metadata: Required<CourseMetadata>,
  nodes: CourseNode[],
  buildResult: PackageResult,
  options: PreviewOptions & { liveReload?: boolean } = {}
): Promise<PreviewServer & { notifyReload: () => void }> {
  const port = options.port ?? 4321;
  const manifestXml = await Bun.file(buildResult.manifestPath).text();
  const scormRoutes = collectScormRoutes(nodes);
  const modulePages = new Map<number, ModulePreviewPage>();
  const shellHtml = renderPreviewShell(
    metadata,
    nodes,
    manifestXml,
    scormRoutes,
    modulePages,
    Boolean(options.liveReload)
  );
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();

  const server = Bun.serve({
    port,
    async fetch(req) {
      const url = new URL(req.url);

      if (url.pathname === "/__events") {
        let ctrl: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            ctrl = controller;
            clients.add(controller);
          },
          cancel() {
            clients.delete(ctrl);
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          },
        });
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        return new Response(shellHtml, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      // Servir la vista de módulo o submódulo (imagen splash, descripción y contenido)
      const modMatch = url.pathname.match(/^\/__module\/(\d+)$/);
      if (modMatch) {
        const modPage = modulePages.get(Number(modMatch[1]));
        if (modPage) {
          return new Response(
            renderModuleOverviewHtml(modPage, metadata.language),
            { headers: { "Content-Type": "text/html; charset=utf-8" } }
          );
        }
        return new Response("Módulo no encontrado.", { status: 404 });
      }

      // Servir archivos descomprimidos de paquetes SCORM en /__scorm/<slug>/*
      if (url.pathname.startsWith("/__scorm/")) {
        const rest = url.pathname.slice("/__scorm/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx !== -1) {
          const slug = decodeURIComponent(rest.slice(0, slashIdx));
          const relAsset = decodeURIComponent(rest.slice(slashIdx + 1));
          const route = scormRoutes.get(slug);
          if (route) {
            const fullPath = path.resolve(route.dir, relAsset);
            if (fullPath === route.dir || fullPath.startsWith(route.dir + path.sep)) {
              const scormFile = Bun.file(fullPath);
              if (await scormFile.exists()) {
                return new Response(scormFile);
              }
            }
          }
        }
        return new Response("Archivo SCORM no encontrado.", { status: 404 });
      }

      // Resolver rutas de Brightspace `/content/enforced/<curso>/<archivo>` contra outDir
      const enforcedMatch = url.pathname.match(/^\/content\/enforced\/[^/]+\/(.+)$/i);
      if (enforcedMatch) {
        const enforcedRel = decodeURIComponent(enforcedMatch[1]);
        const enforcedCandidates = [
          path.join(buildResult.outDir, enforcedRel),
          path.join(buildResult.outDir, "shared", enforcedRel),
        ];
        for (const candidate of enforcedCandidates) {
          const file = Bun.file(candidate);
          if (await file.exists()) {
            return new Response(file);
          }
        }
      }

      const relPath = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
      const filePath = path.join(buildResult.outDir, relPath);
      const file = Bun.file(filePath);
      if (await file.exists()) {
        return new Response(file);
      }

      return new Response("Archivo no encontrado en el paquete del curso.", {
        status: 404,
      });
    },
  });

  const url = `http://localhost:${server.port}`;

  return {
    url,
    port: server.port ?? port,
    notifyReload() {
      const payload = encoder.encode("event: reload\ndata: now\n\n");
      for (const client of clients) {
        try {
          client.enqueue(payload);
        } catch {
          clients.delete(client);
        }
      }
    },
    stop() {
      server.stop(true);
    },
  };
}

import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Course, Module, validatePackage } from "../src";

const TMP_DIR = path.resolve("./dist-test");

afterAll(async () => {
  await rm(TMP_DIR, { recursive: true, force: true });
});

describe("Course & Module (patrón Elysia)", () => {
  test("compone módulos, plugins, contexto y genera imsmanifest.xml válido en preorden", () => {
    const moduloBienvenida = new Module("Presentación", {
      image: {
        src: "https://example.com/MOD_00.SPLASH.png",
        alt: 'Banner "Bienvenida"',
        style: "max-width:100%;",
      },
    })
      .page("presentacion", {
        title: "Presentación del curso",
        content: "<h1>Hola</h1>",
      })
      .quicklink("foro", {
        title: "Foro de dudas",
        type: "discussion",
        orgUnitId: "343093",
        rCode: "ABC-123",
      });

    // Plugin funcional que decora el contexto y registra un asset compartido
    const sharedAssetsPlugin = <
      TCtx extends Record<string, unknown>,
      TSlugs extends string,
    >(
      app: Course<TCtx, TSlugs>
    ) =>
      app
        .decorate("enforcedBase", `/Content/enforced/${app.metadata.keyword}`)
        .asset("shared/theme.css", { content: "body { margin: 0; }" });

    const curso = new Course({
      title: "Inteligencia Artificial",
      keyword: "037334_2610_3631",
      manifestId: "D2L_343093",
    })
      .use(sharedAssetsPlugin)
      .use(moduloBienvenida)
      .module("Módulo 1", (mod) =>
        mod.page("intro", { title: "Introducción", content: "<p>Intro</p>" })
      );

    const { xml, stats } = curso.manifest();

    // Preorden:
    // 1: Presentación (wrapper)
    // 2: presentacion (html)
    // 3: foro (quicklink)
    // 4: Módulo 1 (wrapper)
    // 5: intro (html)
    expect(stats.items).toBe(5);
    // 5 items + 1 asset compartido = 6 recursos
    expect(stats.resources).toBe(6);

    expect(xml).toContain('d2l_2p0:id="1"');
    expect(xml).toContain('d2l_2p0:id="5"');
    expect(xml).toContain('href="presentacion.html"');
    expect(xml).toContain('href="shared/theme.css"');
    expect(xml).toContain('resource_type_key="D2L.LE.Discussions.DiscussionTopic"');

    // Verificar escape correcto en description (sin comillas sin cerrar)
    expect(xml).toContain(
      '&lt;center&gt;&lt;img src=&quot;https://example.com/MOD_00.SPLASH.png&quot; alt=&quot;Banner &amp;quot;Bienvenida&amp;quot;&quot; style=&quot;max-width:100%;&quot; /&gt;&lt;/center&gt;'
    );
    expect(xml).toContain("<imsmd:language>es-co</imsmd:language>");

    const issues = validatePackage(xml);
    expect(issues).toEqual([]);
  });

  test("lanza error si falta title, keyword o manifestId", () => {
    expect(
      () => new Course({ title: "", keyword: "037334_2610_3631", manifestId: "D2L_1" })
    ).toThrow(/title/);
    expect(
      () => new Course({ title: "Curso", keyword: "   ", manifestId: "D2L_1" })
    ).toThrow(/keyword/);
    expect(
      () => new Course({ title: "Curso", keyword: "037334_2610_3631", manifestId: "" })
    ).toThrow(/manifestId/);
  });

  test("ejecuta hooks de ciclo de vida y empaqueta ZIP con imsmanifest.xml en la raíz", async () => {
    let beforeCalled = false;
    let afterCalled = false;

    const outDir = path.join(TMP_DIR, "curso-out");
    const zipPath = path.join(TMP_DIR, "037334_2610_3631.zip");

    const curso = new Course({
      title: "Curso de Prueba",
      keyword: "037334_2610_3631",
      manifestId: "D2L_343093",
    })
      .derive((meta) => ({
        enforcedUrl: `/Content/enforced/${meta.keyword}`,
      }))
      .onBeforeBuild((ctx) => {
        beforeCalled = true;
        expect(ctx.context.enforcedUrl).toBe("/Content/enforced/037334_2610_3631");
      })
      .onTransformAsset((asset, ctx) => {
        if (typeof asset.content === "string") {
          return {
            ...asset,
            content: asset.content.replaceAll("/_astro", ctx.context.enforcedUrl),
          };
        }
        return asset;
      })
      .onAfterPackage((result) => {
        afterCalled = true;
        expect(result.stats.items).toBe(2);
      })
      .asset("shared/app.js", { content: 'console.log("/_astro/chunk.js");' })
      .module("Unidad 1", (mod) =>
        mod.page("unidad-1", {
          title: "Unidad 1",
          content: "<h1>Unidad 1</h1>",
        })
      );

    const result = await curso.pack(zipPath, outDir);

    expect(beforeCalled).toBe(true);
    expect(afterCalled).toBe(true);
    expect(await Bun.file(result.manifestPath).exists()).toBe(true);
    expect(await Bun.file(result.zipPath).exists()).toBe(true);

    // Verificar reescritura de /_astro en el asset escrito
    const writtenJs = await Bun.file(path.join(outDir, "shared/app.js")).text();
    expect(writtenJs).toBe('console.log("/Content/enforced/037334_2610_3631/chunk.js");');

    // Verificar que imsmanifest.xml está en la raíz exacta del ZIP
    const proc = Bun.spawn(["unzip", "-Z1", zipPath], { stdout: "pipe" });
    const listOutput = await new Response(proc.stdout).text();
    const entries = listOutput.trim().split("\n");
    expect(entries).toContain("imsmanifest.xml");
    expect(entries).toContain("unidad-1.html");
    expect(entries).toContain("shared/app.js");
  });

  test("course.listen sirve la interfaz de previsualización, HTML y paquetes SCORM interactivos", async () => {
    const outDir = path.join(TMP_DIR, "preview-out");
    const scormSrc = path.join(TMP_DIR, "preview-scorm-src");
    await mkdir(path.join(scormSrc, "scormdriver"), { recursive: true });
    await Bun.write(
      path.join(scormSrc, "imsmanifest.xml"),
      `<manifest><resources><resource identifier="r1" adlcp:scormtype="sco" href="scormdriver/indexAPI.html" /></resources></manifest>`
    );
    await Bun.write(
      path.join(scormSrc, "scormdriver/indexAPI.html"),
      "<h1>SCORM Interactivo</h1>"
    );

    const curso = new Course({
      title: "Preview Test",
      keyword: "037334_2610_9999",
      manifestId: "D2L_9999",
    })
      .asset("foto.jpg", new Uint8Array([255, 216, 255]))
      .module("Módulo 1", (mod) =>
        mod
          .page("hola", { title: "Hola", content: "<h1>Hola Preview</h1>" })
          .scorm("normalizacion", {
            title: "Normalización",
            sourceDir: scormSrc,
          })
      );

    const server = await curso.listen(0, { outDir });
    if (!("url" in server)) {
      throw new Error("Se esperaba un servidor de preview activo.");
    }
    try {
      const shellRes = await fetch(server.url);
      expect(shellRes.status).toBe(200);
      const shellHtml = await shellRes.text();
      expect(shellHtml).toContain("Preview Test");
      expect(shellHtml).toContain("/hola.html");
      expect(shellHtml).toContain("/__scorm/normalizacion/scormdriver/indexAPI.html");
      expect(shellHtml).toContain("window.API =");

      const pageRes = await fetch(`${server.url}/hola.html`);
      expect(pageRes.status).toBe(200);
      expect(await pageRes.text()).toContain("Hola Preview");

      const scormRes = await fetch(
        `${server.url}/__scorm/normalizacion/scormdriver/indexAPI.html`
      );
      expect(scormRes.status).toBe(200);
      expect(await scormRes.text()).toContain("SCORM Interactivo");

      const enforcedRes = await fetch(
        `${server.url}/content/enforced/263311-037326_2510_2418/foto.jpg`
      );
      expect(enforcedRes.status).toBe(200);

      const modRes = await fetch(`${server.url}/__module/1`);
      expect(modRes.status).toBe(200);
      expect(await modRes.text()).toContain("Módulo 1");
    } finally {
      server.stop();
    }
  });
});

describe("validatePackage", () => {
  test("detecta comas sueltas, identifierref huérfano, /_astro y d2l_2p0:id no secuencial", () => {
    const brokenXml = `<?xml version="1.0" encoding="UTF-8"?>
<manifest>
  <organizations>
    <organization>
      ,<item identifier="1" identifierref="RES_MISSING" d2l_2p0:id="2"><title>X</title></item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES_1" href="/_astro/main.js" />
  </resources>
</manifest>`;

    const issues = validatePackage(brokenXml);
    const codes = issues.map((i) => i.code);

    expect(codes).toContain("XML_STRAY_COMMA");
    expect(codes).toContain("UNREWRITTEN_ASTRO_PATH");
    expect(codes).toContain("ORPHAN_IDENTIFIERREF");
    expect(codes).toContain("NON_SEQUENTIAL_D2L_ID");
  });
});

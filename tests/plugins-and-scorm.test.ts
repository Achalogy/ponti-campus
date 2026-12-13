import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  Course,
  SCORM_12_DRIVER_JS,
  ScormBuilder,
  assetsPlugin,
  astroPlugin,
} from "../src";

const TMP = path.resolve("./dist-test-plugins");

afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

describe("Plugins y SCORM 1.2", () => {
  test("d2lConfig registra XMLs opcionales de D2L en <resources>", async () => {
    const outDir = path.join(TMP, "d2l-configs");
    const curso = new Course({
      title: "Curso Config",
      keyword: "037334_2610_1001",
      manifestId: "D2L_1001",
    })
      .d2lConfig("d2lsyllabus", { content: "<syllabus />" })
      .d2lConfig("d2lgrades", { content: "<grades />" })
      .module("Módulo 1", (mod) =>
        mod.page("inicio", { title: "Inicio", content: "<p>Hola</p>" })
      );

    const result = await curso.build(outDir);
    const manifest = await Bun.file(result.manifestPath).text();

    expect(manifest).toContain('d2l_2p0:material_type="d2lsyllabus"');
    expect(manifest).toContain('href="syllabus_d2l.xml"');
    expect(manifest).toContain('d2l_2p0:material_type="d2lgrades"');
    expect(manifest).toContain('href="grades_d2l.xml"');
    expect(await Bun.file(path.join(outDir, "syllabus_d2l.xml")).exists()).toBe(true);
    expect(await Bun.file(path.join(outDir, "grades_d2l.xml")).exists()).toBe(true);
  });

  test("astroPlugin recolecta dist/_astro, mapea páginas y reescribe /_astro", async () => {
    const astroProject = path.join(TMP, "astro-proj");
    const outDir = path.join(TMP, "astro-out");

    await mkdir(path.join(astroProject, "dist/_astro"), { recursive: true });
    await mkdir(path.join(astroProject, "dist/content/intro"), { recursive: true });
    await Bun.write(
      path.join(astroProject, "dist/_astro/app.css"),
      "body { background: url('/_astro/bg.png'); }"
    );
    await Bun.write(
      path.join(astroProject, "dist/content/intro/index.html"),
      '<link rel="stylesheet" href="/_astro/app.css" /><h1>Astro</h1>'
    );

    const curso = new Course({
      title: "Curso Astro",
      keyword: "037334_2610_2002",
      manifestId: "D2L_2002",
    })
      .use(astroPlugin({ projectDir: astroProject, runBuild: false }))
      .module("Unidad 1", (mod) => mod.page("intro", { title: "Intro" }));

    await curso.build(outDir);

    const html = await Bun.file(path.join(outDir, "intro.html")).text();
    const css = await Bun.file(path.join(outDir, "shared/app.css")).text();
    expect(html).toContain("/Content/enforced/037334_2610_2002/app.css");
    expect(html).not.toContain("/_astro/");
    expect(css).toContain("/Content/enforced/037334_2610_2002/bg.png");
  });

  test("astroPlugin compila archivos .astro pasados directamente en .page({ source })", async () => {
    const astroPage = path.join(TMP, "hola.astro");
    const outDir = path.join(TMP, "astro-direct-out");
    await mkdir(TMP, { recursive: true });
    await Bun.write(
      astroPage,
      `---
const titulo = "Hola desde Astro literal";
---
<html>
  <body>
    <h1>{titulo}</h1>
  </body>
</html>
<style>
  h1 { color: #006fbf; }
</style>
`
    );

    const curso = new Course({
      title: "Curso Astro Directo",
      keyword: "037334_2610_5005",
      manifestId: "D2L_5005",
    })
      .use(astroPlugin())
      .module("Unidad 1", (mod) =>
        mod.page("hola", { title: "Hola Astro", source: astroPage })
      );

    const result = await curso.build(outDir);
    const html = await Bun.file(path.join(outDir, "hola.html")).text();
    const manifest = await Bun.file(result.manifestPath).text();

    expect(html).toContain("Hola desde Astro literal");
    expect(html).toContain("#006fbf");
    expect(html).not.toContain("/_astro/");
    expect(manifest).toContain('href="hola.html"');
  });

  test("astroPlugin compila Tailwind CSS v4 en páginas .astro", async () => {
    const astroPage = path.join(TMP, "tailwind.astro");
    const outDir = path.join(TMP, "astro-tailwind-out");
    await mkdir(TMP, { recursive: true });
    await Bun.write(
      astroPage,
      `<html>
  <body class="bg-slate-50 p-6">
    <h1 class="text-2xl font-bold text-sky-700">Tailwind en Astro</h1>
  </body>
</html>
<style is:global>
  @import "tailwindcss";
</style>
`
    );

    const curso = new Course({
      title: "Curso Tailwind",
      keyword: "037334_2610_6006",
      manifestId: "D2L_6006",
    })
      .use(astroPlugin())
      .module("Unidad 1", (mod) =>
        mod.page("tailwind", { title: "Tailwind", source: astroPage })
      );

    await curso.build(outDir);
    const html = await Bun.file(path.join(outDir, "tailwind.html")).text();

    expect(html).toContain("Tailwind en Astro");
    expect(html).toContain(".bg-slate-50");
    expect(html).toContain(".text-sky-700");
  });

  test("assetsPlugin y astroPlugin procesan assets remotos y archivos .md con Astro", async () => {
    const mdPath = path.join(TMP, "guia.md");
    const outDir = path.join(TMP, "md-assets-out");
    await mkdir(TMP, { recursive: true });
    await Bun.write(mdPath, "# Guía Rápida\n\nTexto en **negrita** y `código`.\n\n- Punto 1\n");

    const curso = new Course({
      title: "Curso MD",
      keyword: "037334_2610_3003",
      manifestId: "D2L_3003",
    })
      .use(astroPlugin())
      .use(
        assetsPlugin({
          remoteResolver: async () => ({
            filename: "MOD_01.SPLASH.png",
            data: new Uint8Array([137, 80, 78, 71]),
          }),
        })
      )
      .module(
        "Módulo 1",
        (mod) => mod.page("guia", { title: "Guía Rápida", source: mdPath }),
        {
          image: {
            src: "https://sharepoint.example.com/MOD_01.SPLASH.png",
            alt: "Splash",
          },
        }
      );

    const result = await curso.build(outDir);
    const html = await Bun.file(path.join(outDir, "guia.html")).text();
    const manifest = await Bun.file(result.manifestPath).text();

    expect(html).toContain("Guía Rápida");
    expect(html).toContain("<strong>negrita</strong>");
    expect(html).toContain("<li>Punto 1</li>");
    expect(await Bun.file(path.join(outDir, "MOD_01.SPLASH.png")).exists()).toBe(true);
    expect(manifest).toContain("MOD_01.SPLASH.png");
  });

  test("ScormBuilder y Course.scorm generan cs_topic y ZIP SCORM 1.2 válido", async () => {
    const scormSrc = path.join(TMP, "scorm-src");
    const outDir = path.join(TMP, "scorm-out");
    await mkdir(scormSrc, { recursive: true });
    await Bun.write(
      path.join(scormSrc, "index.html"),
      '<script src="scormdriver.js"></script><h1>Actividad</h1>'
    );

    const curso = new Course({
      title: "Curso SCORM",
      keyword: "037334_2610_4004",
      manifestId: "D2L_4004",
    }).module("Módulo SCORM", (mod) =>
      mod.scorm("taller-1", {
        title: "Taller 1",
        contentId: "uuid-taller-1",
        sourceDir: scormSrc,
        createGrade: true,
      })
    );

    await curso.build(outDir);

    const csTopic = await Bun.file(path.join(outDir, "cs_topic_2.xml")).text();
    expect(csTopic).toContain("<content-id>uuid-taller-1</content-id>");
    expect(csTopic).toContain("<create-grade>True</create-grade>");

    const scormZip = path.join(outDir, "contentservice_objects/uuid-taller-1_latest.zip");
    expect(await Bun.file(scormZip).exists()).toBe(true);

    const proc = Bun.spawn(["unzip", "-Z1", scormZip], { stdout: "pipe" });
    const entries = (await new Response(proc.stdout).text()).trim().split("\n");
    expect(entries).toContain("imsmanifest.xml");
    expect(entries).toContain("index.html");
    expect(entries).toContain("scormdriver.js");

    const scormXml = new ScormBuilder().buildManifest({
      identifier: "uuid-taller-1",
      title: "Taller 1",
      entryHref: "index.html",
      files: ["index.html", "scormdriver.js"],
    });
    expect(scormXml).toContain("<schemaversion>1.2</schemaversion>");
    expect(scormXml).toContain('adlcp:scormtype="sco"');
    expect(SCORM_12_DRIVER_JS).toContain("LMSInitialize");
  });

  test("astroPlugin compila .scorm({ source: '...astro' }) con Tailwind y scormdriver.js", async () => {
    const astroScorm = path.join(TMP, "actividad-scorm.astro");
    const outDir = path.join(TMP, "astro-scorm-out");
    await mkdir(TMP, { recursive: true });
    await Bun.write(
      astroScorm,
      `<html>
  <head><meta charset="UTF-8" /></head>
  <body class="p-6 bg-slate-50">
    <h1 class="text-xl font-bold">Actividad SCORM en Astro</h1>
  </body>
</html>
<style is:global>
  @import "tailwindcss";
</style>
`
    );

    const curso = new Course({
      title: "Curso SCORM Astro",
      keyword: "037334_2610_7007",
      manifestId: "D2L_7007",
    })
      .use(astroPlugin())
      .module("Módulo 1", (mod) =>
        mod.scorm("taller-astro", {
          title: "Taller Astro SCORM",
          contentId: "uuid-astro-scorm-1",
          source: astroScorm,
          createGrade: true,
        })
      );

    await curso.build(outDir);

    const scormZip = path.join(
      outDir,
      "contentservice_objects/uuid-astro-scorm-1_latest.zip"
    );
    expect(await Bun.file(scormZip).exists()).toBe(true);

    const proc = Bun.spawn(["unzip", "-Z1", scormZip], { stdout: "pipe" });
    const entries = (await new Response(proc.stdout).text()).trim().split("\n");
    expect(entries).toContain("imsmanifest.xml");
    expect(entries).toContain("index.html");
    expect(entries).toContain("scormdriver.js");

    const htmlProc = Bun.spawn(["unzip", "-p", scormZip, "index.html"], {
      stdout: "pipe",
    });
    const html = await new Response(htmlProc.stdout).text();
    expect(html).toContain("Actividad SCORM en Astro");
    expect(html).toContain("./scormdriver.js");
    expect(html).toContain(".bg-slate-50");
  });
});

import {
  Course,
  Module,
  assetsPlugin,
  astroPlugin,
} from "../src";

// Submódulo reutilizable (se compone con `.use()`)
const moduloBienvenida = new Module("Presentación")
  .page("presentacion", {
    title: "Presentación del curso",
    source: "./examples/pages/presentacion.astro",
  })
  .quicklink("foro-dudas", {
    title: "Foro de dudas",
    type: "discussion",
    orgUnitId: "343093",
    rCode: "DEMO-FORO-001",
  });

// Configuración, composición y ejecución del curso en un único flujo encadenado
await new Course({
  title: "Inteligencia Artificial Aplicada (Demo)",
  keyword: "037334_2610_3631",
  manifestId: "D2L_343093",
  language: "es-co",
})
  .use(astroPlugin({ runBuild: false }))
  .use(assetsPlugin())
  .derive((meta) => ({
    enforcedBase: `/Content/enforced/${meta.keyword}`,
  }))
  .d2lConfig("d2lsyllabus", {
    content: "<syllabus><title>Programa del curso</title></syllabus>",
  })
  .asset("shared/tema.css", {
    content: `body { font-family: system-ui, sans-serif; max-width: 780px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #1f2937; }
.hero { background: #eff6ff; border-left: 4px solid #006fbf; padding: 20px; border-radius: 8px; }
code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; }`,
  })
  .use(moduloBienvenida)
  .module("Módulo 1: Fundamentos", (mod) =>
    mod
      .page("m1-intro", {
        title: "1.1 Introducción",
        content: `<!DOCTYPE html>
<html lang="es-co">
<head>
  <meta charset="UTF-8" />
  <title>1.1 Introducción</title>
  <link rel="stylesheet" href="/_astro/tema.css" />
</head>
<body>
  <h1>Módulo 1: Fundamentos</h1>
  <p>Edita <code>examples/demo-curso.ts</code> y guarda para reconstruir automáticamente con <code>bun --watch</code>.</p>
</body>
</html>`,
      })
      .scorm("m1-taller", {
        title: "1.2 Taller interactivo (SCORM 1.2)",
        contentId: "demo-scorm-taller-1",
        createGrade: false,
      })
  )
  .onAfterPackage((result, ctx) => {
    console.log(
      `[build] ${result.stats.items} ítems, ${result.stats.resources} recursos (${ctx.context.enforcedBase})`
    );
  })
  .listen(4321);

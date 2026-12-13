# @achadev/ponti-campus

Librería en **Bun + TypeScript** para construir, previsualizar y empaquetar cursos compatibles con **Brightspace (D2L)** y **SCORM 1.2** mediante una API fluida y composable.

## Instalación

```bash
bun add @achadev/ponti-campus
```

Si vas a compilar páginas `.astro` / `.md` con Tailwind CSS:

```bash
bun add -d astro tailwindcss @tailwindcss/vite
```

## Uso rápido

```ts
import { Course, Module } from "@achadev/ponti-campus";
import { astroPlugin } from "@achadev/ponti-campus/astro";

const moduloBienvenida = new Module("Presentación")
  .page("presentacion", {
    title: "Presentación del curso",
    source: "./pages/presentacion.astro",
  })
  .quicklink("foro-dudas", {
    title: "Foro de dudas",
    type: "discussion",
    orgUnitId: "343093",
    rCode: "UUID-FORO",
  });

await new Course({
  title: "Inteligencia Artificial Aplicada",
  keyword: "037334_2610_3631",
  manifestId: "D2L_343093",
  language: "es-co",
})
  .use(astroPlugin())
  .use(moduloBienvenida)
  .module("Módulo 1", (mod) =>
    mod.scorm("taller-1", {
      title: "Taller interactivo",
      sourceDir: "./scorm/taller-1",
    })
  )
  .listen(4321);
```

## Comandos de ejecución

Sobre tu archivo del curso (por ejemplo `curso.ts`):

- `bun --watch curso.ts`: levanta el servidor local de previsualización e imprime la URL.
- `bun curso.ts --build`: construye los archivos del curso en `./dist/<keyword>`.
- `bun curso.ts --pack`: genera el archivo `./dist/<keyword>.zip` listo para importar en Brightspace.

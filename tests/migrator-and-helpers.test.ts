import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { Course, fromD2LZip, validateTree } from "../src";

const TMP = path.resolve("./dist-test-migrator");

afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

describe("Helpers D2L (.quiz, .discussion, .dropbox, .topic), deduplicación y migrador", () => {
  test("soporta .quiz, .discussion, .dropbox y .topic con fechas y separador", () => {
    const curso = new Course({
      title: "Preparación de Datos",
      keyword: "037326_2610_3588",
      manifestId: "D2L_343090",
    }).module("Módulo 1", (mod) =>
      mod
        .discussion("foro-m1", {
          title: "Foro de preguntas",
          orgUnitId: "343090",
          rCode: "FORO-1",
        })
        .topic(
          "1.1. Extracción",
          {
            intro: "Material del primer tema.",
            separator: {
              src: "https://example.com/SEPARADOR.png",
              alt: "Separador",
            },
          },
          (t) =>
            t
              .page("practiquemos", { title: "Practiquemos", content: "<p>Ok</p>" })
              .quiz("autoeval-1", {
                title: "Autoevaluación 1.1",
                orgUnitId: "343090",
                rCode: "QUIZ-1",
                dateStart: "2026-03-06T05:01:00",
                dateDue: "2026-03-14T04:59:59",
              })
        )
        .dropbox("taller-1", {
          title: "Evaluación sumativa",
          orgUnitId: "343090",
          rCode: "DROP-1",
          description: "<p>Entregar .zip</p>",
        })
    );

    const { xml } = curso.manifest();
    expect(xml).toContain('resource_type_key="D2L.LE.Discussions.DiscussionTopic"');
    expect(xml).toContain('resource_type_key="D2L.LE.Quizzing.Quiz"');
    expect(xml).toContain('resource_type_key="D2L.LE.Dropbox.Dropbox"');
    expect(xml).toContain('date_start="2026-03-06T05:01:00"');
    expect(xml).toContain('date_due="2026-03-14T04:59:59"');
    expect(xml).toContain("Material del primer tema.");
    expect(xml).toContain("SEPARADOR.png");
    expect(xml).toContain("Entregar .zip");
  });

  test("detecta slugs duplicados y deduplica assets idénticos por hash SHA-256", async () => {
    const dupCourse = new Course({
      title: "Dup",
      keyword: "000000_0000_0001",
      manifestId: "D2L_1",
    })
      .module("M1", (m) => m.page("intro", { title: "A", content: "1" }))
      .module("M2", (m) => m.page("intro", { title: "B", content: "2" }));

    await expect(dupCourse.build(path.join(TMP, "dup-out"))).rejects.toThrow(/DUPLICATE_SLUG/);

    const sameBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const dedupDir = path.join(TMP, "dedup-out");
    const dedupCourse = new Course({
      title: "Dedup",
      keyword: "000000_0000_0002",
      manifestId: "D2L_2",
    })
      .asset("img/uno.png", sameBytes)
      .asset("img/dos.png", sameBytes)
      .module("M1", (m) =>
        m.page("p1", { title: "P1", content: '<img src="img/dos.png" />' })
      );

    const result = await dedupCourse.build(dedupDir);
    const manifest = await Bun.file(result.manifestPath).text();
    const pageHtml = await Bun.file(path.join(dedupDir, "p1.html")).text();

    expect(manifest).toContain('href="img/uno.png"');
    expect(manifest).not.toContain('href="img/dos.png"');
    expect(pageHtml).toContain('src="img/uno.png"');
    expect(await Bun.file(path.join(dedupDir, "img/dos.png")).exists()).toBe(false);
    expect(validateTree([])).toEqual([]);
  });

  test("fromD2LZip migra el curso real 037326_2610_3588-migrated.zip a curso.ts y pages/", async () => {
    const realZip = path.resolve("./037326_2610_3588-migrated.zip");
    const migratedDir = path.join(TMP, "migrated-course");

    const res = await fromD2LZip(realZip, migratedDir);

    expect(res.metadata.title).toBe("Preparación de Datos");
    expect(res.metadata.keyword).toBe("037326_2610_3588");
    expect(res.metadata.manifestId).toBe("D2L_343090");
    expect(res.stats.modules).toBeGreaterThan(5);
    expect(res.stats.pages).toBeGreaterThan(10);
    expect(res.stats.quizzes).toBeGreaterThan(0);
    expect(res.stats.dropboxes).toBeGreaterThan(0);
    expect(res.stats.scorm).toBeGreaterThan(0);
    expect(res.stats.assets).toBeGreaterThan(0);

    const script = await Bun.file(res.entryFile).text();
    expect(script).toContain('import { Course } from "@achadev/ponti-campus";');
    expect(script).toContain(".asset(");
    expect(script).toContain("20230302_104550.jpg");

    const presHtml = await Bun.file(
      path.join(migratedDir, "pages/presentacion-de-la-asignatura.html")
    ).text();
    expect(presHtml).toContain('src="20230302_104550.jpg"');
    expect(script).toContain(".quiz(");
    expect(script).toContain(".dropbox(");
    expect(script).toContain(".scorm(");
    expect(script).toContain(".listen(4321);");
  });
});

import path from "node:path";
import { ManifestBuilder } from "../d2l/ManifestBuilder";
import { buildAndPackage } from "../d2l/packager";
import {
  startPreviewServer,
  type PreviewOptions,
  type PreviewServer,
} from "../dev/preview";
import { Module } from "./Module";
import type {
  AfterPackageHook,
  AssetSource,
  BeforeBuildHook,
  BuildContext,
  ContentServiceNode,
  CourseHooks,
  CourseMetadata,
  CourseNode,
  D2LConfigType,
  DeriveFn,
  ManifestReadyHook,
  ModuleOptions,
  PackageResult,
  PageOptions,
  QuickLinkOptions,
  ScormOptions,
  StaticAsset,
  TransformAssetHook,
} from "./types";

/**
 * Constructor fluido de cursos compatibles con Brightspace (D2L) y SCORM 1.2.
 * Permite componer módulos, páginas, recursos estáticos, plugins y contexto tipado mediante encadenamiento.
 */
export class Course<
  TContext extends Record<string, unknown> = Record<string, unknown>,
  TSlugs extends string = never,
> {
  readonly metadata: Required<CourseMetadata>;
  private readonly nodes: CourseNode[] = [];
  private readonly assets: StaticAsset[] = [];
  private context: TContext = {} as TContext;
  private readonly deriveFns: Array<DeriveFn<Record<string, unknown>, Record<string, unknown>>> = [];
  private readonly hooks: CourseHooks<TContext> = {
    beforeBuild: [],
    transformAsset: [],
    manifestReady: [],
    afterPackage: [],
  };

  constructor(metadata: CourseMetadata) {
    if (!metadata.title?.trim()) {
      throw new Error("Falta 'title' en la configuración del curso.");
    }
    if (!metadata.keyword?.trim()) {
      throw new Error("Falta 'keyword' (<asignatura>_<semestre>_<curso>) en la configuración del curso.");
    }
    if (!metadata.manifestId?.trim()) {
      throw new Error("Falta 'manifestId' (ej. 'D2L_<orgUnitId>') en la configuración del curso.");
    }

    this.metadata = {
      title: metadata.title.trim(),
      keyword: metadata.keyword.trim(),
      manifestId: metadata.manifestId.trim(),
      language: metadata.language?.trim() || "es-co",
    };
  }

  /**
   * Compone un `Module` encapsulado o un plugin funcional sobre la instancia del curso.
   */
  use<TModSlugs extends string>(
    module: Module<TModSlugs>
  ): Course<TContext, TSlugs | TModSlugs>;
  use<TReturn extends Course<Record<string, unknown>, string>>(
    plugin: (app: Course<TContext, TSlugs>) => TReturn
  ): TReturn;
  use(
    plugin: (app: Course<TContext, TSlugs>) => void
  ): Course<TContext, TSlugs>;
  use(
    pluginOrModule:
      | Module<string>
      | ((app: Course<TContext, TSlugs>) => unknown)
  ): unknown {
    if (pluginOrModule instanceof Module) {
      this.nodes.push(pluginOrModule.toNode());
      this.assets.push(...pluginOrModule.getAssets());
      return this;
    }

    const result = pluginOrModule(this);
    return result instanceof Course ? result : this;
  }

  /**
   * Define y monta un módulo directamente en el curso mediante una función constructora.
   */
  module<TModSlugs extends string = never>(
    title: string,
    builder: (mod: Module) => Module<TModSlugs>,
    options: ModuleOptions = {}
  ): Course<TContext, TSlugs | TModSlugs> {
    const mod = builder(new Module(title, options));
    this.nodes.push(mod.toNode());
    this.assets.push(...mod.getAssets());
    return this as unknown as Course<TContext, TSlugs | TModSlugs>;
  }

  /** Agrega una página HTML en la raíz de la organización del curso. */
  page<TSlug extends string>(
    slug: TSlug,
    options: PageOptions
  ): Course<TContext, TSlugs | TSlug> {
    this.nodes.push({
      type: "html",
      slug,
      title: options.title,
      content: options.content,
      sourcePath: options.source,
    });
    return this as unknown as Course<TContext, TSlugs | TSlug>;
  }

  /** Agrega un enlace rápido interno de D2L (Buzón, Foro, Quiz o personalizado) en la raíz. */
  quicklink<TSlug extends string>(
    slug: TSlug,
    options: QuickLinkOptions
  ): Course<TContext, TSlugs | TSlug> {
    this.nodes.push({
      type: "quicklink",
      slug,
      title: options.title,
      linkType: options.type,
      orgUnitId: options.orgUnitId,
      rCode: options.rCode,
      href: options.href,
      dateStart: options.dateStart,
      dateEnd: options.dateEnd,
      dateDue: options.dateDue,
      description: options.description,
    });
    return this as unknown as Course<TContext, TSlugs | TSlug>;
  }

  /** Agrega un cuestionario o autoevaluación de D2L (`D2L.LE.Quizzing.Quiz`) en la raíz. */
  quiz<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Course<TContext, TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "quiz" });
  }

  /** Agrega un foro de discusión de D2L (`D2L.LE.Discussions.DiscussionTopic`) en la raíz. */
  discussion<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Course<TContext, TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "discussion" });
  }

  /** Agrega un buzón de entrega de D2L (`D2L.LE.Dropbox.Dropbox`) en la raíz. */
  dropbox<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Course<TContext, TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "dropbox" });
  }

  /** Agrega una actividad SCORM 1.2 / D2L Content Service en la raíz. */
  scorm<TSlug extends string>(
    slug: TSlug,
    options: ScormOptions
  ): Course<TContext, TSlugs | TSlug> {
    const node: ContentServiceNode = {
      type: "contentservice",
      slug,
      title: options.title,
      contentId: options.contentId ?? crypto.randomUUID(),
      sourceDir: options.sourceDir,
      sourcePath: options.source,
      entry: options.entry ?? "index.html",
      createGrade: options.createGrade ?? false,
      recommendedPlayer: options.recommendedPlayer ?? 1,
      showNavBar: options.showNavBar ?? false,
      reviewRetake: options.reviewRetake ?? false,
      gradeCalculationMethod: options.gradeCalculationMethod ?? "Highest",
    };
    this.nodes.push(node);
    return this as unknown as Course<TContext, TSlugs | TSlug>;
  }

  /**
   * Registra un asset estático global (JS, CSS, imagen) en el paquete del curso.
   * Exige `{ source: ruta }` o `{ content: contenido }` para evitar ambigüedades.
   */
  asset(targetPath: string, asset: AssetSource, materialType = "content"): this {
    if (asset instanceof Uint8Array) {
      this.assets.push({ targetPath, materialType, content: asset });
    } else if ("source" in asset) {
      this.assets.push({ targetPath, materialType, sourcePath: asset.source });
    } else {
      this.assets.push({ targetPath, materialType, content: asset.content });
    }
    return this;
  }

  /**
   * Adjunta un archivo XML de configuración opcional de D2L
   * (ej. `syllabus_d2l.xml`, `dropbox_d2l.xml`, `grades_d2l.xml`, `courseimage_d2l.xml`).
   */
  d2lConfig(
    type: D2LConfigType,
    asset: { source: string } | { content: string },
    targetPath?: string
  ): this {
    const defaultTargets: Record<D2LConfigType, string> = {
      d2lsyllabus: "syllabus_d2l.xml",
      d2ldropbox: "dropbox_d2l.xml",
      d2lgrades: "grades_d2l.xml",
      d2lgroups: "groups_d2l.xml",
      d2ldiscussion: "discussion_d2l_1.xml",
      d2lcourseimage: "courseimage_d2l.xml",
      d2lorgunitconfig: "orgunitconfig/orgunitconfig.xml",
    };
    return this.asset(targetPath ?? defaultTargets[type], asset, type);
  }

  /** Inyecta una propiedad o helper tipado en el contexto del curso. */
  decorate<TKey extends string, TValue>(
    key: TKey,
    value: TValue
  ): Course<TContext & Record<TKey, TValue>, TSlugs> {
    (this.context as Record<string, unknown>)[key] = value;
    return this as unknown as Course<TContext & Record<TKey, TValue>, TSlugs>;
  }

  /** Calcula propiedades derivadas del contexto antes de ejecutar el build. */
  derive<TDerived extends Record<string, unknown>>(
    fn: DeriveFn<TContext, TDerived>
  ): Course<TContext & TDerived, TSlugs> {
    this.deriveFns.push(
      fn as unknown as DeriveFn<Record<string, unknown>, Record<string, unknown>>
    );
    return this as unknown as Course<TContext & TDerived, TSlugs>;
  }

  /** Registra un hook que se ejecuta antes de materializar los archivos. */
  onBeforeBuild(hook: BeforeBuildHook<TContext>): this {
    this.hooks.beforeBuild.push(hook);
    return this;
  }

  /** Registra un hook para transformar cada asset estático (ej. reescritura de rutas). */
  onTransformAsset(hook: TransformAssetHook<TContext>): this {
    this.hooks.transformAsset.push(hook);
    return this;
  }

  /** Registra un hook que recibe el `imsmanifest.xml` generado antes de escribirlo. */
  onManifestReady(hook: ManifestReadyHook<TContext>): this {
    this.hooks.manifestReady.push(hook);
    return this;
  }

  /** Registra un hook que se ejecuta al finalizar el empaquetado. */
  onAfterPackage(hook: AfterPackageHook<TContext>): this {
    this.hooks.afterPackage.push(hook);
    return this;
  }

  /** Genera la vista previa en memoria de `imsmanifest.xml` sin escribir en disco. */
  manifest(): { xml: string; stats: { items: number; resources: number } } {
    return new ManifestBuilder().build(this.metadata, this.nodes, this.assets);
  }

  /** Construye la carpeta del curso lista para inspección o empaquetado. */
  async build(outDir?: string): Promise<PackageResult> {
    const resolvedOutDir = path.resolve(outDir ?? `./dist/${this.metadata.keyword}`);
    const ctx = this.createBuildContext(resolvedOutDir);
    return buildAndPackage(ctx, this.hooks);
  }

  /** Construye y empaqueta el curso en un archivo `.zip` importable en Brightspace. */
  async pack(zipPath?: string, outDir?: string): Promise<PackageResult> {
    const resolvedOutDir = path.resolve(outDir ?? `./dist/${this.metadata.keyword}`);
    const resolvedZipPath = path.resolve(
      zipPath ?? `./dist/${this.metadata.keyword}.zip`
    );
    const ctx = this.createBuildContext(resolvedOutDir);
    return buildAndPackage(ctx, this.hooks, resolvedZipPath);
  }

  /**
   * Punto de entrada principal para ejecutar, previsualizar o empaquetar el curso (`new Course(...).module(...).listen(4321)`).
   * - Por defecto inicia el servidor local de previsualización en `port`.
   * - Si se pasa `--build` en `process.argv` (o `PONTI_MODE=build`), ejecuta `.build()` y finaliza.
   * - Si se pasa `--pack` en `process.argv` (o `PONTI_MODE=pack`), ejecuta `.pack()` y finaliza.
   */
  async listen(
    port = 4321,
    options: Omit<PreviewOptions, "port"> = {}
  ): Promise<(PreviewServer & { notifyReload: () => void }) | PackageResult> {
    const args = process.argv.slice(2);
    const mode = process.env.PONTI_MODE;

    if (args.includes("--pack") || mode === "pack") {
      const result = await this.pack(undefined, options.outDir);
      console.log(`Paquete ZIP generado en ${result.zipPath}`);
      return result;
    }

    if (args.includes("--build") || mode === "build") {
      const result = await this.build(options.outDir);
      console.log(`Curso construido en ${result.outDir}`);
      return result;
    }

    const result = await this.build(options.outDir);
    const server = await startPreviewServer(this.metadata, this.nodes, result, {
      ...options,
      port,
    });
    console.log(`Preview de "${this.metadata.title}" en ${server.url}`);
    return server;
  }

  private createBuildContext(outDir: string): BuildContext<TContext> {
    let resolvedContext: Record<string, unknown> = { ...this.context };
    for (const fn of this.deriveFns) {
      resolvedContext = {
        ...resolvedContext,
        ...fn(this.metadata, resolvedContext),
      };
    }

    return {
      metadata: this.metadata,
      nodes: [...this.nodes],
      assets: [...this.assets],
      context: resolvedContext as TContext,
      outDir,
    };
  }
}

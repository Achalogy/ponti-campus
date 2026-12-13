import path from "node:path";
import type {
  AssetSource,
  ContentServiceNode,
  CourseNode,
  ModuleOptions,
  PageOptions,
  QuickLinkOptions,
  ScormOptions,
  StaticAsset,
  TopicOptions,
  WrapperNode,
} from "./types";

/**
 * Encapsula un módulo de Brightspace (WrapperItem) y sus ítems hijos,
 * diseñado para componerse en un Course mediante `.use(module)`.
 */
export class Module<TSlugs extends string = never> {
  private readonly wrapper: WrapperNode;
  private readonly assets: StaticAsset[] = [];
  private readonly slugs = new Set<string>();

  constructor(title: string, options: ModuleOptions = {}) {
    this.wrapper = {
      type: "wrapper",
      title,
      image: options.image,
      descriptionHtml: options.descriptionHtml,
      children: [],
    };

    if (options.image?.src && !isRemoteUrl(options.image.src)) {
      const filename = path.basename(options.image.src);
      this.assets.push({
        targetPath: filename,
        sourcePath: options.image.src,
      });
    }
  }

  /** Agrega una página de contenido HTML a este módulo. */
  page<TSlug extends string>(
    slug: TSlug,
    options: PageOptions
  ): Module<TSlugs | TSlug> {
    this.slugs.add(slug);
    this.wrapper.children.push({
      type: "html",
      slug,
      title: options.title,
      content: options.content,
      sourcePath: options.source,
    });
    return this as unknown as Module<TSlugs | TSlug>;
  }

  /** Agrega un QuickLink interno de D2L (Buzón, Foro, Quiz o personalizado). */
  quicklink<TSlug extends string>(
    slug: TSlug,
    options: QuickLinkOptions
  ): Module<TSlugs | TSlug> {
    this.slugs.add(slug);
    this.wrapper.children.push({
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
    return this as unknown as Module<TSlugs | TSlug>;
  }

  /** Agrega un cuestionario o autoevaluación de D2L (`D2L.LE.Quizzing.Quiz`). */
  quiz<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Module<TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "quiz" });
  }

  /** Agrega un foro de discusión de D2L (`D2L.LE.Discussions.DiscussionTopic`). */
  discussion<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Module<TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "discussion" });
  }

  /** Agrega un buzón de entrega de D2L (`D2L.LE.Dropbox.Dropbox`). */
  dropbox<TSlug extends string>(
    slug: TSlug,
    options: Omit<QuickLinkOptions, "type">
  ): Module<TSlugs | TSlug> {
    return this.quicklink(slug, { ...options, type: "dropbox" });
  }

  /** Agrega una actividad SCORM 1.2 / D2L Content Service a este módulo. */
  scorm<TSlug extends string>(
    slug: TSlug,
    options: ScormOptions
  ): Module<TSlugs | TSlug> {
    this.slugs.add(slug);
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
    this.wrapper.children.push(node);
    return this as unknown as Module<TSlugs | TSlug>;
  }

  /** Anida un submódulo dentro de este módulo. */
  module<TChildSlugs extends string = never>(
    title: string,
    builder: (mod: Module) => Module<TChildSlugs>,
    options: ModuleOptions = {}
  ): Module<TSlugs | TChildSlugs> {
    const child = builder(new Module(title, options));
    this.wrapper.children.push(child.toNode());
    this.assets.push(...child.getAssets());
    return this as unknown as Module<TSlugs | TChildSlugs>;
  }

  /**
   * Crea un submódulo de tema con texto introductorio e imagen separadora opcional.
   */
  topic<TChildSlugs extends string = never>(
    title: string,
    options: TopicOptions,
    builder: (mod: Module) => Module<TChildSlugs>
  ): Module<TSlugs | TChildSlugs> {
    const parts: string[] = [];
    if (options.intro) {
      parts.push(`<p>${options.intro}</p>`);
    }
    if (options.separator) {
      const src = isRemoteUrl(options.separator.src)
        ? options.separator.src
        : path.basename(options.separator.src);
      const style = options.separator.style ?? "max-width: 100%; margin-top: 10px; margin-bottom: 10px;";
      parts.push(`<center><img src="${src}" alt="${options.separator.alt}" style="${style}" /></center>`);
    }

    const child = builder(
      new Module(title, {
        descriptionHtml: parts.join("\n"),
      })
    );

    if (options.separator && !isRemoteUrl(options.separator.src)) {
      this.assets.push({
        targetPath: path.basename(options.separator.src),
        sourcePath: options.separator.src,
      });
    }

    this.wrapper.children.push(child.toNode());
    this.assets.push(...child.getAssets());
    return this as unknown as Module<TSlugs | TChildSlugs>;
  }

  /**
   * Registra un asset estático adicional asociado a este módulo.
   * Exige `{ source: ruta }` o `{ content: contenido }`.
   */
  asset(targetPath: string, asset: AssetSource): this {
    if (asset instanceof Uint8Array) {
      this.assets.push({ targetPath, content: asset });
    } else if ("source" in asset) {
      this.assets.push({ targetPath, sourcePath: asset.source });
    } else {
      this.assets.push({ targetPath, content: asset.content });
    }
    return this;
  }

  /** Retorna el árbol interno WrapperNode. */
  toNode(): WrapperNode {
    return this.wrapper;
  }

  /** Retorna los assets estáticos registrados por este módulo. */
  getAssets(): StaticAsset[] {
    return [...this.assets];
  }
}

function isRemoteUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

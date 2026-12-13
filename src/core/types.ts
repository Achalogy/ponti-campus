export interface CourseMetadata {
  title: string;
  keyword: string;
  manifestId: string;
  language?: string;
}

export interface ModuleImage {
  src: string;
  alt: string;
  style?: string;
}

export interface ModuleOptions {
  image?: ModuleImage;
  descriptionHtml?: string;
}

export interface PageOptions {
  title: string;
  /** Contenido HTML en línea para la página. */
  content?: string;
  /** Ruta a un archivo local HTML/MD/MDX. */
  source?: string;
}

export interface QuickLinkOptions {
  title: string;
  type: "dropbox" | "discussion" | "quiz" | "custom";
  orgUnitId: string;
  rCode?: string;
  href?: string;
  dateStart?: string;
  dateEnd?: string;
  dateDue?: string;
  description?: string;
}

export interface TopicOptions {
  /** Texto o HTML introductorio que aparece en la descripción del tema. */
  intro?: string;
  /** Imagen separadora al final de la descripción del tema. */
  separator?: ModuleImage;
}

export interface ScormOptions {
  title: string;
  /** Directorio que contiene el contenido SCORM o el HTML de entrada. */
  sourceDir?: string;
  /** Ruta a un archivo `.astro` o `.md` para compilarlo como paquete SCORM 1.2 con `astroPlugin`. */
  source?: string;
  /** Archivo HTML de entrada relativo a sourceDir (por defecto: index.html). */
  entry?: string;
  contentId?: string;
  createGrade?: boolean;
  recommendedPlayer?: number;
  showNavBar?: boolean;
  reviewRetake?: boolean;
  gradeCalculationMethod?: "Highest" | "Lowest" | "Average" | "First" | "Last";
}

export interface WrapperNode {
  type: "wrapper";
  title: string;
  image?: ModuleImage;
  descriptionHtml?: string;
  children: CourseNode[];
}

export interface HtmlNode {
  type: "html";
  slug: string;
  title: string;
  content?: string;
  sourcePath?: string;
}

export interface QuickLinkNode {
  type: "quicklink";
  slug: string;
  title: string;
  linkType: "dropbox" | "discussion" | "quiz" | "custom";
  orgUnitId: string;
  rCode?: string;
  href?: string;
  dateStart?: string;
  dateEnd?: string;
  dateDue?: string;
  description?: string;
}

export interface ContentServiceNode {
  type: "contentservice";
  slug: string;
  title: string;
  contentId: string;
  sourceDir?: string;
  sourcePath?: string;
  entry: string;
  createGrade: boolean;
  recommendedPlayer: number;
  showNavBar: boolean;
  reviewRetake: boolean;
  gradeCalculationMethod: "Highest" | "Lowest" | "Average" | "First" | "Last";
}

export type CourseNode =
  | WrapperNode
  | HtmlNode
  | QuickLinkNode
  | ContentServiceNode;

export type D2LConfigType =
  | "d2lsyllabus"
  | "d2ldropbox"
  | "d2lgrades"
  | "d2lgroups"
  | "d2ldiscussion"
  | "d2lcourseimage"
  | "d2lorgunitconfig";

export type AssetSource =
  | Uint8Array
  | { source: string }
  | { content: string | Uint8Array };

export interface StaticAsset {
  /** Ruta relativa a la raíz del paquete ZIP D2L generado. */
  targetPath: string;
  /** Ruta en el sistema de archivos local si se copia desde disco. */
  sourcePath?: string;
  /** Contenido en memoria si es generado o transformado. */
  content?: string | Uint8Array;
  /** Tipo de material D2L en <resources> (por defecto: "content"). */
  materialType?: string;
}

export interface BuildContext<TContext extends Record<string, unknown> = Record<string, unknown>> {
  metadata: Required<CourseMetadata>;
  nodes: CourseNode[];
  assets: StaticAsset[];
  context: TContext;
  outDir: string;
}

export interface PackageResult {
  outDir: string;
  zipPath: string;
  manifestPath: string;
  stats: {
    items: number;
    resources: number;
    assets: number;
  };
}

export type BeforeBuildHook<TContext extends Record<string, unknown> = Record<string, unknown>> = (
  ctx: BuildContext<TContext>
) => void | Promise<void>;

export type TransformAssetHook<TContext extends Record<string, unknown> = Record<string, unknown>> = (
  asset: StaticAsset,
  ctx: BuildContext<TContext>
) => StaticAsset | void | Promise<StaticAsset | void>;

export type ManifestReadyHook<TContext extends Record<string, unknown> = Record<string, unknown>> = (
  manifestXml: string,
  ctx: BuildContext<TContext>
) => string | void | Promise<string | void>;

export type AfterPackageHook<TContext extends Record<string, unknown> = Record<string, unknown>> = (
  result: PackageResult,
  ctx: BuildContext<TContext>
) => void | Promise<void>;

export interface CourseHooks<TContext extends Record<string, unknown> = Record<string, unknown>> {
  beforeBuild: BeforeBuildHook<TContext>[];
  transformAsset: TransformAssetHook<TContext>[];
  manifestReady: ManifestReadyHook<TContext>[];
  afterPackage: AfterPackageHook<TContext>[];
}

export type DeriveFn<
  TContext extends Record<string, unknown>,
  TDerived extends Record<string, unknown>
> = (metadata: Required<CourseMetadata>, current: TContext) => TDerived;

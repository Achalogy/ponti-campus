export { Course } from "./core/Course";
export { Module } from "./core/Module";
export { IdentifierProvider } from "./d2l/IdentifierProvider";
export { ManifestBuilder } from "./d2l/ManifestBuilder";
export { fromD2LZip, type MigrationResult } from "./d2l/migrator";
export { validatePackage, validateTree, type ValidationIssue } from "./d2l/validator";
export { encodeDescriptionHtml, escapeXml } from "./d2l/xml";
export { assetsPlugin, type AssetsPluginOptions } from "./plugins/assets";
export { astroPlugin, rewriteAstroPaths, type AstroPluginOptions } from "./plugins/astro";
export { ScormBuilder, type ScormManifestOptions } from "./scorm/ScormBuilder";
export { SCORM_12_DRIVER_JS } from "./scorm/driver";
export type {
  AfterPackageHook,
  AssetSource,
  BeforeBuildHook,
  BuildContext,
  ContentServiceNode,
  CourseMetadata,
  CourseNode,
  D2LConfigType,
  HtmlNode,
  ManifestReadyHook,
  ModuleImage,
  ModuleOptions,
  PackageResult,
  PageOptions,
  QuickLinkNode,
  QuickLinkOptions,
  ScormOptions,
  StaticAsset,
  TransformAssetHook,
  WrapperNode,
} from "./core/types";

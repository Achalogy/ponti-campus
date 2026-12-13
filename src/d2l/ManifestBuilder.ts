import path from "node:path";
import type {
  ContentServiceNode,
  CourseMetadata,
  CourseNode,
  HtmlNode,
  QuickLinkNode,
  StaticAsset,
  WrapperNode,
} from "../core/types";
import { IdentifierProvider } from "./IdentifierProvider";
import { encodeDescriptionHtml, escapeXml } from "./xml";

export interface ManifestBuildResult {
  xml: string;
  stats: {
    items: number;
    resources: number;
  };
}

interface ResourceEntry {
  identifier: string;
  materialType: string;
  href: string;
}

/**
 * Serializa un árbol de curso y sus assets estáticos en un `imsmanifest.xml`
 * compatible con Brightspace (IMSCP v1.1 + D2L v2.0).
 */
export class ManifestBuilder {
  build(
    metadata: Required<CourseMetadata>,
    nodes: CourseNode[],
    assets: StaticAsset[]
  ): ManifestBuildResult {
    const ids = new IdentifierProvider();
    const resources: ResourceEntry[] = [];

    // El recorrido en preorden garantiza `d2l_2p0:id` secuencial (1..N)
    const itemsXml = nodes
      .map((node) => this.renderNode(node, ids, resources, 3))
      .join("\n");

    // Registrar assets estáticos compartidos en <resources> sin <item> visible
    for (const asset of assets) {
      const resourceId = ids.nextResourceId();
      resources.push({
        identifier: resourceId,
        materialType: asset.materialType ?? "content",
        href: asset.targetPath,
      });
    }

    const resourcesXml = resources
      .map(
        (res) =>
          `    <resource identifier="${escapeXml(res.identifier)}" type="webcontent" d2l_2p0:material_type="${res.materialType}" d2l_2p0:link_target="" href="${escapeXml(res.href)}" title="" />`
      )
      .join("\n");

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<manifest identifier="${escapeXml(metadata.manifestId)}"`,
      '  xmlns:d2l_2p0="http://desire2learn.com/xsd/d2lcp_v2p0"',
      '  xmlns:scorm_1p2="http://www.adlnet.org/xsd/adlcp_rootv1p2"',
      '  xmlns:imsmd="http://www.imsglobal.org/xsd/imsmd_rootv1p2p1"',
      '  xmlns="http://www.imsglobal.org/xsd/imscp_v1p1">',
      "  <metadata>",
      "    <imsmd:lom>",
      "      <imsmd:general>",
      "        <imsmd:title>",
      `          <imsmd:langstring xml:lang="${escapeXml(metadata.language)}">${escapeXml(metadata.title)}</imsmd:langstring>`,
      "        </imsmd:title>",
      "        <imsmd:keyword>",
      `          <imsmd:langstring xml:lang="${escapeXml(metadata.language)}">${escapeXml(metadata.keyword)}</imsmd:langstring>`,
      "        </imsmd:keyword>",
      `        <imsmd:language>${escapeXml(metadata.language)}</imsmd:language>`,
      "      </imsmd:general>",
      "    </imsmd:lom>",
      "  </metadata>",
      '  <organizations default="d2l_orgs">',
      '    <organization identifier="d2l_org">',
      itemsXml,
      "    </organization>",
      "  </organizations>",
      "  <resources>",
      resourcesXml,
      "  </resources>",
      "</manifest>",
    ]
      .filter((line) => line.length > 0)
      .join("\n");

    return {
      xml,
      stats: {
        items: ids.totalItems,
        resources: ids.totalResources,
      },
    };
  }

  private renderNode(
    node: CourseNode,
    ids: IdentifierProvider,
    resources: ResourceEntry[],
    indentLevel: number
  ): string {
    switch (node.type) {
      case "wrapper":
        return this.renderWrapper(node, ids, resources, indentLevel);
      case "html":
        return this.renderHtml(node, ids, resources, indentLevel);
      case "quicklink":
        return this.renderQuickLink(node, ids, resources, indentLevel);
      case "contentservice":
        return this.renderContentService(node, ids, resources, indentLevel);
    }
  }

  private renderWrapper(
    node: WrapperNode,
    ids: IdentifierProvider,
    resources: ResourceEntry[],
    indentLevel: number
  ): string {
    const pad = "  ".repeat(indentLevel);
    const { identifier, d2lId } = ids.nextItemIds();
    const resourceId = ids.nextResourceId();

    resources.push({
      identifier: resourceId,
      materialType: "contentmodule",
      href: "",
    });

    const description = this.buildWrapperDescription(node);
    const childrenXml = node.children
      .map((child) => this.renderNode(child, ids, resources, indentLevel + 1))
      .join("\n");

    const lines = [
      `${pad}<item identifier="${identifier}" identifierref="${resourceId}" completion_type="2" d2l_2p0:ai_human_origin="0" d2l_2p0:id="${d2lId}" description="${description}">`,
      `${pad}  <title>${escapeXml(node.title)}</title>`,
    ];
    if (childrenXml.length > 0) {
      lines.push(childrenXml);
    }
    lines.push(`${pad}</item>`);
    return lines.join("\n");
  }

  private renderHtml(
    node: HtmlNode,
    ids: IdentifierProvider,
    resources: ResourceEntry[],
    indentLevel: number
  ): string {
    const pad = "  ".repeat(indentLevel);
    const { identifier, d2lId } = ids.nextItemIds();
    const resourceId = ids.nextResourceId();

    resources.push({
      identifier: resourceId,
      materialType: "content",
      href: `${node.slug}.html`,
    });

    return [
      `${pad}<item identifier="${identifier}" identifierref="${resourceId}" d2l_2p0:id="${d2lId}" description="">`,
      `${pad}  <title>${escapeXml(node.title)}</title>`,
      `${pad}</item>`,
    ].join("\n");
  }

  private renderQuickLink(
    node: QuickLinkNode,
    ids: IdentifierProvider,
    resources: ResourceEntry[],
    indentLevel: number
  ): string {
    const pad = "  ".repeat(indentLevel);
    const { identifier, d2lId } = ids.nextItemIds();
    const resourceId = ids.nextResourceId();

    const href =
      node.href ??
      `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${node.orgUnitId}&type=${node.linkType}&rCode=${node.rCode ?? ""}`;

    resources.push({
      identifier: resourceId,
      materialType: "contentlink",
      href,
    });

    const resourceTypeKeyMap: Record<QuickLinkNode["linkType"], string> = {
      dropbox: ' resource_type_key="D2L.LE.Dropbox.Dropbox"',
      discussion: ' resource_type_key="D2L.LE.Discussions.DiscussionTopic"',
      quiz: ' resource_type_key="D2L.LE.Quizzing.Quiz"',
      custom: "",
    };
    const resourceTypeKey = resourceTypeKeyMap[node.linkType];

    const dateAttrs = [
      node.dateStart ? ` date_start="${escapeXml(node.dateStart)}"` : "",
      node.dateEnd ? ` date_end="${escapeXml(node.dateEnd)}"` : "",
      node.dateDue ? ` date_due="${escapeXml(node.dateDue)}"` : "",
    ].join("");

    const description = node.description
      ? encodeDescriptionHtml(node.description)
      : "";

    return [
      `${pad}<item identifier="${identifier}" identifierref="${resourceId}"${resourceTypeKey}${dateAttrs} d2l_2p0:id="${d2lId}" description="${description}">`,
      `${pad}  <title>${escapeXml(node.title)}</title>`,
      `${pad}</item>`,
    ].join("\n");
  }

  private renderContentService(
    node: ContentServiceNode,
    ids: IdentifierProvider,
    resources: ResourceEntry[],
    indentLevel: number
  ): string {
    const pad = "  ".repeat(indentLevel);
    const { identifier, d2lId } = ids.nextItemIds();
    const resourceId = ids.nextResourceId();

    resources.push({
      identifier: resourceId,
      materialType: "contentservice",
      href: `cs_topic_${identifier}.xml`,
    });

    return [
      `${pad}<item identifier="${identifier}" identifierref="${resourceId}" resource_type_key="D2L.ContentService" d2l_2p0:id="${d2lId}" description="">`,
      `${pad}  <title>${escapeXml(node.title)}</title>`,
      `${pad}</item>`,
    ].join("\n");
  }

  private buildWrapperDescription(node: WrapperNode): string {
    if (node.descriptionHtml) {
      return encodeDescriptionHtml(node.descriptionHtml);
    }
    if (!node.image) {
      return "";
    }
    const src = isRemoteUrl(node.image.src)
      ? node.image.src
      : path.basename(node.image.src);
    const styleAttr = node.image.style
      ? ` style="${escapeXml(node.image.style)}"`
      : "";
    const html = `<center><img src="${escapeXml(src)}" alt="${escapeXml(node.image.alt)}"${styleAttr} /></center>`;
    return encodeDescriptionHtml(html);
  }
}

function isRemoteUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

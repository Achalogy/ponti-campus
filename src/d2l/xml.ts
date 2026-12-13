/** Escapa texto para incluirlo de forma segura en nodos y atributos XML. */
export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Escapa un fragmento HTML para incrustarlo dentro del atributo XML `description` de D2L.
 * Equivalente a `he.encode(...)` para seguridad en atributos XML.
 */
export function encodeDescriptionHtml(html: string): string {
  return escapeXml(html);
}

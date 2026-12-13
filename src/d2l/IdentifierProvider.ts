/**
 * Genera identificadores únicos de ítems/recursos y valores `d2l_2p0:id` secuenciales
 * para el recorrido en preorden del árbol del curso.
 */
export class IdentifierProvider {
  private itemCounter = 0;
  private resourceCounter = 0;

  /** Retorna el siguiente par secuencial de item y d2l_2p0:id (`1..N`). */
  nextItemIds(): { identifier: string; d2lId: string } {
    this.itemCounter += 1;
    const id = String(this.itemCounter);
    return { identifier: id, d2lId: id };
  }

  /** Retorna el siguiente identificador único de recurso (`RES_CONTENT_00001..`). */
  nextResourceId(): string {
    this.resourceCounter += 1;
    return `RES_CONTENT_${String(this.resourceCounter).padStart(5, "0")}`;
  }

  get totalItems(): number {
    return this.itemCounter;
  }

  get totalResources(): number {
    return this.resourceCounter;
  }
}

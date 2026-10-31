/** Returns the same vector for every query; counts calls. */
export class StaticEmbeddingProvider {
  readonly id: string;
  calls = 0;

  constructor(
    private readonly vector: number[],
    id = "static",
  ) {
    this.id = id;
  }

  get dimensions() {
    return this.vector.length;
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.calls++;
    return texts.map(() => [...this.vector]);
  }
}

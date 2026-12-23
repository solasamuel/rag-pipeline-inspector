/** Plain-language definitions of the inspector's terms (WCAG 3.1.3, 3.1.4, 3.3.5). */
export const GLOSSARY: { term: string; definition: string }[] = [
  {
    term: "RAG",
    definition:
      "Retrieval-augmented generation: find passages that match a question, then give them to the model with the question.",
  },
  {
    term: "Chunk",
    definition: "A short passage from your documents, stored in the vector store with its source.",
  },
  {
    term: "Score",
    definition:
      "How closely a chunk matches the query, from 0 (unrelated) to 1 (the same meaning).",
  },
  {
    term: "Top K",
    definition: "How many of the best-scoring chunks to retrieve for one query.",
  },
  {
    term: "Threshold",
    definition: "The minimum score a chunk needs to be sent to the model.",
  },
  {
    term: "Token",
    definition:
      "A piece of text the model counts, about four characters of English. Prompts have a token limit.",
  },
  {
    term: "Attribution",
    definition: "Which chunk each sentence of the answer came from.",
  },
  {
    term: "Model knowledge",
    definition:
      "A sentence that no retrieved chunk supports: the model wrote it from what it already knew.",
  },
  {
    term: "Grounding",
    definition: "How much of the answer is supported by the retrieved chunks.",
  },
  {
    term: "Drift",
    definition:
      "Your settings changed after the last run, so the preview no longer matches the answer shown.",
  },
  {
    term: "Hybrid retrieval",
    definition:
      "Finding chunks with two methods at once, keyword matching and vector similarity, then merging the two lists into one ranking.",
  },
  {
    term: "BM25",
    definition:
      "Best Matching 25: a keyword relevance score. SQLite FTS5 gives it as a negative number where lower is better; the inspector shows it as returned.",
  },
  {
    term: "RRF",
    definition:
      "Reciprocal rank fusion: merges ranked lists by adding 1 / (k + rank) from each list a chunk appears in, so chunks found by both lists rise.",
  },
  {
    term: "Link boost",
    definition: "A small amount added to a chunk's fused score when a top candidate links to it.",
  },
  {
    term: "Relative fused score",
    definition:
      "The final fused score rescaled within one run so the best candidate is 1 and the last is 0. Not a similarity, and not comparable between runs.",
  },
  {
    term: "Budget",
    definition:
      "How many tokens the remote pipeline may fill with chunks; it packs them in fused rank order until the next one does not fit.",
  },
  {
    term: "Packed",
    definition: "Chunks the pipeline fitted into the budget: they are what the model is given.",
  },
  {
    term: "Dropped",
    definition:
      "Candidates the pipeline left out, with the reason: over the budget, a duplicate, filtered, or another reason it gives.",
  },
  {
    term: "Generation provider",
    definition:
      "The model server that writes the answer: Claude, or an OpenAI-compatible server such as a local llama-server, chosen by an id like openai-chat:qwen3.5-4b.",
  },
  {
    term: "Local-only mode",
    definition:
      "A server setting that refuses every public endpoint, so no query, chunk, prompt or answer leaves your own machine or network.",
  },
  {
    term: "Chat-template boundary",
    definition:
      "Where the inspector's view stops: it sends the messages as JSON, and the server applies its own chat template to turn them into tokens the inspector never sees.",
  },
  {
    term: "JSON",
    definition: "JavaScript Object Notation: the text file format used to export and import a run.",
  },
];

export function Glossary() {
  return (
    <section className="glossary" aria-labelledby="glossary-title">
      <h2 id="glossary-title">Glossary</h2>
      <dl>
        {GLOSSARY.map(({ term, definition }) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{definition}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The glossary definition of a term, as a hidden description an input can point at. */
export function TermHelp({ id, term }: { id: string; term: string }) {
  return (
    <span id={id} hidden>
      {GLOSSARY.find((g) => g.term === term)!.definition}
    </span>
  );
}

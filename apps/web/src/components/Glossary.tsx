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

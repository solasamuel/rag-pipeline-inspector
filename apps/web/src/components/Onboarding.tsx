export const SAMPLE_QUERY = "What value of the Hubble constant should I use?";

/** First-run guidance: the diagnostic loop, and a sample query against the bundled store. */
export function Onboarding({
  sampleAvailable,
  onTrySample,
}: {
  sampleAvailable: boolean;
  onTrySample: () => void;
}) {
  return (
    <section className="onboarding" aria-labelledby="onboarding-title">
      <h2 id="onboarding-title">Debug a RAG answer in four steps</h2>
      <ol>
        <li>
          <strong>Query</strong>: paste the question that produced the wrong answer and run it
          against your vector store.
        </li>
        <li>
          <strong>Retrieved chunks</strong>: did the right chunk come back, and did it clear the
          threshold? Drag the slider to see what a different threshold would include.
        </li>
        <li>
          <strong>Injected prompt</strong>: did the chunk actually reach Claude? Check the template,
          the chunk order and the token budget.
        </li>
        <li>
          <strong>Response</strong>: which sentences are backed by a chunk, and which came from
          model knowledge?
        </li>
      </ol>
      {sampleAvailable && (
        <p>
          <button type="button" onClick={onTrySample}>
            Try a sample query
          </button>{" "}
          <span className="muted">
            Runs <q>{SAMPLE_QUERY}</q> against the bundled sample store, where the observatory's
            adopted Hubble constant and an archived one tie.
          </span>
        </p>
      )}
    </section>
  );
}

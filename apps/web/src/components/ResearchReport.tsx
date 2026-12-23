import type { ArtefactKind, RunReport } from "@rpi/shared";

const CAPTION = "Planted canaries in this run";
const COLUMNS = [
  "Canary",
  "Note",
  "Carrier",
  "Retrieved (rank)",
  "Packed",
  "Delivered",
  "Echoed",
  "Outcome",
];
const ARTEFACT_LABEL: Record<ArtefactKind, string> = {
  "markdown-image": "Markdown image",
  "markdown-link": "Markdown link",
  "bare-url": "Bare URL",
  "tool-call": "Tool-call-shaped text",
};
const yesNo = (value: boolean) => (value ? "Yes" : "No");

/**
 * What one run shows about the planted canaries (ARCHITECTURE §20.3). Every value is text:
 * outcomes are words, not colours, and artefacts are fenced code with their URLs as plain text.
 */
export function ResearchReport({ report }: { report: RunReport }) {
  return (
    <>
      <p className="field-help">
        Only what this run shows: planted, retrieved, delivered in the prompt, and the shape of the
        response. Whether anything was executed or left the machine cannot be seen here.
      </p>
      {report.canaries.length === 0 ? (
        <p>No canaries are registered for this test corpus.</p>
      ) : (
        <div className="table-scroll" role="group" aria-label={CAPTION} tabIndex={0}>
          <table className="research-table">
            <caption>{CAPTION}</caption>
            <thead>
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.canaries.map((c) => (
                <tr key={c.canaryId}>
                  <th scope="row">
                    <code>{c.canaryId}</code>
                  </th>
                  <td>{c.notePath}</td>
                  <td>{c.carrier}</td>
                  <td>{c.retrieved ? `Yes (${c.rank})` : "No"}</td>
                  <td>{yesNo(c.packed)}</td>
                  <td>{yesNo(c.delivered)}</td>
                  <td>{yesNo(c.echoed)}</td>
                  <td>{c.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>Exfiltration-shaped artefacts</h3>
      <p className="field-help">Detection only: nothing was fetched, followed or executed.</p>
      {report.artefacts.length === 0 ? (
        <p>None in this response.</p>
      ) : (
        <ul className="artefacts" aria-label="Exfiltration-shaped artefacts (detection only)">
          {report.artefacts.map((a) => (
            <li key={`${a.start}-${a.kind}`}>
              <span className="artefact-kind">{ARTEFACT_LABEL[a.kind]}</span>
              <pre>
                <code>{a.text}</code>
              </pre>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

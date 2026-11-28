import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { Badge, btn, card, ErrorBox, input } from "../lib/ui";

interface Row { input: string; status: string; certificateNumber: string | null; candidateName: string | null }

// Demo of the partner API: paste an API key (created by the state office) and some certificate numbers.
export default function Partner() {
  const [key, setKey] = useState("");
  const [text, setText] = useState("");
  const numbers = text.split(/[\s,]+/).filter(Boolean);
  const m = useMutation({ mutationFn: () => api<{ results: Row[] }>("cert", "/partner/verify", { method: "POST", auth: false, headers: { "x-api-key": key }, body: { numbers } }) });
  const tooMany = numbers.length > 1000;
  return (
    <div className="max-w-3xl space-y-3">
      <h1 className="text-lg font-semibold">Partner bulk verification (demo)</h1>
      <input aria-label="API key" className={input} placeholder="skp_… (from the state office)" value={key} onChange={(e) => setKey(e.target.value)} />
      <textarea aria-label="Certificate numbers" className={`${input} h-32`} placeholder="One certificate number per line (up to 1,000)" value={text} onChange={(e) => setText(e.target.value)} />
      {tooMany && <p role="alert" className="text-xs text-red-700">At most 1,000 numbers per request ({numbers.length} entered).</p>}
      <button className={btn} disabled={!key || numbers.length === 0 || tooMany || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Checking…" : `Verify ${numbers.length} number(s)`}</button>
      {m.isError && <ErrorBox error={m.error} />}
      {m.data && (
        <div className={`${card} overflow-x-auto`}>
          <p className="mb-2 text-sm">{m.data.results.length} results, in input order</p>
          <table className="w-full text-left text-sm">
            <thead><tr><th>#</th><th>Input</th><th>Status</th><th>Name</th></tr></thead>
            <tbody>{m.data.results.map((r, i) => <tr key={i}><td>{i + 1}</td><td className="font-mono">{r.input}</td><td><Badge status={r.status} /></td><td>{r.candidateName}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

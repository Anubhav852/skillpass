import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { Async, Badge, btn, card, input } from "../lib/ui";

interface Result { status: string; certificateNumber: string | null; candidateName: string | null; courseName: string | null; issuedAt: string | null; statusChangedAt: string | null; replacedBy: string | null }

export default function PublicVerify() {
  const { code } = useParams();
  const nav = useNavigate();
  const [text, setText] = useState(code ?? "");
  const q = useQuery({
    queryKey: ["verify", code],
    enabled: Boolean(code),
    retry: false,
    queryFn: () => api<Result>("cert", `/verify/${encodeURIComponent(code!)}`, { auth: false, okStatuses: [404] }),
  });
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-lg font-semibold">Verify a certificate</h1>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) nav(`/verify/${encodeURIComponent(text.trim())}`); }} className="flex gap-2">
        <input aria-label="Certificate number or QR code" className={input} placeholder="NSM-XXXX-XXXX-XXXX or QR id" value={text} onChange={(e) => setText(e.target.value)} />
        <button className={btn}>Check</button>
      </form>
      {code && (
        <Async q={q}>
          {(r) => (
            <div className={`${card} space-y-1 text-sm`} aria-live="polite">
              <Badge status={r.status} />
              {r.status === "NOT_FOUND" ? <p>No certificate matches this code.</p> : (
                <>
                  <p><b>{r.certificateNumber}</b></p>
                  <p>{r.candidateName} · {r.courseName}</p>
                  <p>Issued {r.issuedAt ? new Date(r.issuedAt).toLocaleDateString() : ""}</p>
                  {r.status !== "VALID" && r.statusChangedAt && <p>Status changed {new Date(r.statusChangedAt).toLocaleString()}</p>}
                  {r.replacedBy && <p>Replaced by <Link className="underline" to={`/verify/${r.replacedBy}`}>{r.replacedBy}</Link></p>}
                </>
              )}
            </div>
          )}
        </Async>
      )}
    </div>
  );
}

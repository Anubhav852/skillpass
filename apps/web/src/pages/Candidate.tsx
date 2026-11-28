import CertQr from "../lib/CertQr";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { Async, Badge, btn, btn2, card, ErrorBox, input, Success } from "../lib/ui";

interface Cert { id: string; certificateNumber: string; courseName: string; status: string; issuedAt: string; generation: number }
interface Corr { id: string; certificateId: string; newName: string; status: string; decisionReason: string | null; createdAt: string }

const schema = z.object({ newName: z.string().trim().min(2, "Enter the corrected name").max(120), reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(500) });

function CorrectionForm({ certId }: { certId: string }) {
  const qc = useQueryClient();
  const f = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const m = useMutation({
    mutationFn: (v: z.infer<typeof schema>) => api("cert", `/candidate/certificates/${certId}/corrections`, { method: "POST", body: v }),
    onSuccess: () => { f.reset(); void qc.invalidateQueries({ queryKey: ["corrections"] }); },
  });
  return (
    <form onSubmit={f.handleSubmit((v) => m.mutate(v))} className="mt-2 space-y-2 border-t pt-2">
      <p className="text-sm font-medium">Request a name correction</p>
      <input aria-label="Corrected name" placeholder="Corrected name" className={input} {...f.register("newName")} />
      {f.formState.errors.newName && <p role="alert" className="text-xs text-red-700">{f.formState.errors.newName.message}</p>}
      <input aria-label="Reason" placeholder="Reason" className={input} {...f.register("reason")} />
      {f.formState.errors.reason && <p role="alert" className="text-xs text-red-700">{f.formState.errors.reason.message}</p>}
      {m.isError && <ErrorBox error={m.error} />}
      {m.isSuccess && <Success>Request sent. The state office will decide.</Success>}
      <button className={btn2} disabled={m.isPending}>Send request</button>
    </form>
  );
}

export default function Candidate() {
  const live = useLive();
  const certs = useQuery({ queryKey: ["my-certs"], queryFn: () => api<{ items: Cert[] }>("cert", "/candidate/certificates") });
  const corrs = useQuery({ queryKey: ["corrections"], queryFn: () => api<{ items: Corr[] }>("cert", "/candidate/corrections") });
  const [dlError, setDlError] = useState<unknown>(null);

  async function download(c: Cert) {
    setDlError(null);
    try {
      const blob = await api<Blob>("cert", `/candidate/certificates/${c.id}/download`, { raw: true });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${c.certificateNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { setDlError(e); }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">My certificates</h1>
        <span className="text-xs text-slate-600">{live.connected ? "● live" : "○ reconnecting…"}</span>
      </div>
      {dlError !== null && <ErrorBox error={dlError} />}
      <Async q={certs} isEmpty={(d) => d.items.length === 0} empty="No certificates yet.">
        {(d) => d.items.map((c) => (
          <div key={c.id} className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><p className="font-medium">{c.courseName}</p><p className="font-mono text-sm">{c.certificateNumber}</p>{c.status === "VALID" && <CertQr number={c.certificateNumber} />}</div>
              <Badge status={c.status} />
              <button className={btn} disabled={c.status !== "VALID"} onClick={() => void download(c)}>Download PDF</button>
            </div>
            {c.status === "VALID" && <CorrectionForm certId={c.id} />}
          </div>
        ))}
      </Async>
      <h2 className="font-semibold">My correction requests</h2>
      <Async q={corrs} isEmpty={(d) => d.items.length === 0} empty="No requests.">
        {(d) => d.items.map((c) => (
          <div key={c.id} className={`${card} text-sm`}>
            <Badge status={c.status} /> → “{c.newName}” {c.decisionReason && <span className="text-slate-600">({c.decisionReason})</span>}
          </div>
        ))}
      </Async>
    </div>
  );
}

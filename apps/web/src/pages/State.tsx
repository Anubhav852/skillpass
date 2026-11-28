import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { Async, Badge, btn, btn2, card, ErrorBox, input, ReasonForm, Success } from "../lib/ui";

const useRefresh = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries(); };

// ---------- certificates ----------
interface Detail { certificate: { certificateNumber: string; candidateName: string; courseName: string; status: string; statusReason: string | null }; history: { seq: string | number; type: string; createdAt: string }[] }

function Certificates() {
  const [number, setNumber] = useState("");
  const [asked, setAsked] = useState("");
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["cert-detail", asked], enabled: Boolean(asked), retry: false, queryFn: () => api<Detail>("cert", `/state/certificates/${encodeURIComponent(asked)}`) });
  const cancel = useMutation({ mutationFn: (reason: string) => api("cert", `/state/certificates/${asked}/cancel`, { method: "POST", body: { reason } }), onSuccess: refresh });
  return (
    <div className="space-y-3">
      <form onSubmit={(e) => { e.preventDefault(); setAsked(number.trim().toUpperCase()); }} className="flex max-w-xl gap-2">
        <input aria-label="Certificate number" className={input} placeholder="NSM-XXXX-XXXX-XXXX" value={number} onChange={(e) => setNumber(e.target.value)} />
        <button className={btn}>Look up</button>
      </form>
      {asked && (
        <Async q={q}>
          {(d) => (
            <div className={`${card} space-y-2 text-sm`}>
              <p><b>{d.certificate.certificateNumber}</b> · {d.certificate.candidateName} · {d.certificate.courseName} <Badge status={d.certificate.status} /></p>
              {d.certificate.statusReason && <p>Reason: {d.certificate.statusReason}</p>}
              <p className="font-medium">History</p>
              <ul className="list-disc pl-5">{d.history.map((h) => <li key={String(h.seq)}>{h.type} · {new Date(h.createdAt).toLocaleString()}</li>)}</ul>
              {d.certificate.status === "VALID" && (
                <>
                  <ReasonForm label="Cancel certificate" danger pending={cancel.isPending} onSubmit={(r) => cancel.mutate(r)} />
                  {cancel.isError && <ErrorBox error={cancel.error} />}
                </>
              )}
              {cancel.isSuccess && <Success>Cancelled. The next public or partner check will say CANCELLED.</Success>}
            </div>
          )}
        </Async>
      )}
    </div>
  );
}

// ---------- corrections ----------
interface Corr { id: string; certificateId: string; newName: string; reason: string; createdAt: string }

function Corrections() {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["state-corrections"], queryFn: () => api<{ items: Corr[] }>("cert", "/state/corrections?status=PENDING") });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: "APPROVE" | "REJECT"; reason: string }) => api<{ newCertificateNumber: string | null }>("cert", `/state/corrections/${v.id}/decision`, { method: "POST", body: { decision: v.decision, reason: v.reason } }),
    onSuccess: refresh,
  });
  return (
    <div className="space-y-3">
      {decide.isError && <ErrorBox error={decide.error} />}
      {decide.isSuccess && <Success>Decision saved{decide.data.newCertificateNumber ? `. New certificate ${decide.data.newCertificateNumber}` : ""}.</Success>}
      <Async q={q} isEmpty={(d) => d.items.length === 0} empty="No pending correction requests.">
        {(d) => d.items.map((c) => (
          <div key={c.id} className={`${card} space-y-2 text-sm`}>
            <p>New name: <b>{c.newName}</b></p>
            <p>Reason given: {c.reason}</p>
            <ReasonForm label="Approve" pending={decide.isPending} onSubmit={(reason) => decide.mutate({ id: c.id, decision: "APPROVE", reason })} />
            <ReasonForm label="Reject" danger pending={decide.isPending} onSubmit={(reason) => decide.mutate({ id: c.id, decision: "REJECT", reason })} />
          </div>
        ))}
      </Async>
    </div>
  );
}

// ---------- partners and webhooks ----------
interface Partner { id: string; partnerName: string; keyPrefix: string; rateLimitPerMinute: number; status: string }
const hookSchema = z.object({ url: z.string().url("Enter a full http(s) URL") });

function HookForm({ partnerId }: { partnerId: string }) {
  const f = useForm<z.infer<typeof hookSchema>>({ resolver: zodResolver(hookSchema) });
  const m = useMutation({ mutationFn: (v: z.infer<typeof hookSchema>) => api<{ secret: string }>("delivery", `/operator/subscriptions/${partnerId}`, { method: "PUT", body: v }) });
  return (
    <form onSubmit={f.handleSubmit((v) => m.mutate(v))} className="space-y-1">
      <div className="flex gap-2"><input aria-label="Webhook URL" className={input} placeholder="Webhook URL" {...f.register("url")} /><button className={btn2} disabled={m.isPending}>Save</button></div>
      {f.formState.errors.url && <p role="alert" className="text-xs text-red-700">{f.formState.errors.url.message}</p>}
      {m.isError && <ErrorBox error={m.error} />}
      {m.data && <Success>Signing secret (copy it now): <code>{m.data.secret}</code></Success>}
    </form>
  );
}

function Partners() {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["partners"], queryFn: () => api<{ items: Partner[] }>("cert", "/state/partners") });
  const [name, setName] = useState("");
  const create = useMutation({ mutationFn: () => api<{ apiKey: string }>("cert", "/state/partners", { method: "POST", body: { name } }), onSuccess: () => { setName(""); refresh(); } });
  const rotate = useMutation({ mutationFn: (id: string) => api<{ apiKey: string }>("cert", `/state/partners/${id}/rotate`, { method: "POST" }), onSuccess: refresh });
  const revoke = useMutation({ mutationFn: (id: string) => api("cert", `/state/partners/${id}/revoke`, { method: "POST" }), onSuccess: refresh });
  const shown = create.data?.apiKey ?? rotate.data?.apiKey;
  return (
    <div className="space-y-3">
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} className="flex max-w-xl gap-2">
        <input aria-label="Partner name" className={input} placeholder="New partner name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className={btn} disabled={name.trim().length < 2 || create.isPending}>Create key</button>
      </form>
      {[create, rotate, revoke].map((m, i) => m.isError && <ErrorBox key={i} error={m.error} />)}
      {shown && <Success>API key (shown once): <code>{shown}</code></Success>}
      <Async q={q} isEmpty={(d) => d.items.length === 0} empty="No partners yet.">
        {(d) => d.items.map((p) => (
          <div key={p.id} className={`${card} space-y-2 text-sm`}>
            <p><b>{p.partnerName}</b> · {p.keyPrefix}… · {p.rateLimitPerMinute}/min · <Badge status={p.status === "ACTIVE" ? "VALID" : "CANCELLED"} /> <span className="text-xs text-slate-500">{p.id}</span></p>
            <div className="flex gap-2"><button className={btn2} onClick={() => rotate.mutate(p.id)}>Rotate key</button><button className={btn2} onClick={() => revoke.mutate(p.id)}>Revoke</button></div>
            <HookForm partnerId={p.id} />
          </div>
        ))}
      </Async>
    </div>
  );
}

// ---------- delivery (operators) ----------
interface Summary {
  notifications: Record<string, number>; webhooks: Record<string, number>;
  failedNotifications: { id: string; certificateNumber: string; lastError: string | null }[];
  deadWebhooks: { id: string; partnerId: string; eventType: string; attempts: number; lastError: string | null }[];
}

function Delivery() {
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ["delivery-summary"], refetchInterval: 5000, queryFn: () => api<Summary>("delivery", "/operator/summary") });
  const retryN = useMutation({ mutationFn: (id: string) => api("delivery", `/operator/notifications/${id}/retry`, { method: "POST" }), onSuccess: refresh });
  const retryW = useMutation({ mutationFn: (id: string) => api("delivery", `/operator/webhooks/${id}/retry`, { method: "POST" }), onSuccess: refresh });
  const counts = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none";
  return (
    <Async q={q}>
      {(d) => (
        <div className="space-y-3 text-sm">
          <p>Messages — {counts(d.notifications)}</p>
          <p>Partner webhooks — {counts(d.webhooks)}</p>
          {(retryN.isError || retryW.isError) && <ErrorBox error={retryN.error ?? retryW.error} />}
          <h3 className="font-semibold">Messages that could not be delivered</h3>
          {d.failedNotifications.length === 0 ? <p className="text-slate-600">None.</p> : d.failedNotifications.map((n) => (
            <div key={n.id} className={`${card} flex items-center justify-between`}><span>{n.certificateNumber} · {n.lastError}</span><button className={btn2} onClick={() => retryN.mutate(n.id)}>Retry</button></div>
          ))}
          <h3 className="font-semibold">Webhooks that ran out of retries</h3>
          {d.deadWebhooks.length === 0 ? <p className="text-slate-600">None.</p> : d.deadWebhooks.map((w) => (
            <div key={w.id} className={`${card} flex items-center justify-between`}><span>{w.eventType} · partner {w.partnerId.slice(0, 8)} · {w.attempts} tries · {w.lastError}</span><button className={btn2} onClick={() => retryW.mutate(w.id)}>Retry</button></div>
          ))}
        </div>
      )}
    </Async>
  );
}

// ---------- live feed ----------
function Feed() {
  const live = useLive();
  return (
    <div className="space-y-2 text-sm">
      <p>{live.connected ? "● connected" : "○ reconnecting…"} (changes appear here and the other tabs refresh themselves)</p>
      {live.events.length === 0 ? <p className="text-slate-600">No changes since you opened this page.</p> : live.events.map((e, i) => (
        <div key={i} className={card}>{e.at} · {e.type} · {e.certificates.map((c) => `${c.certificateNumber} (${c.status})`).join(", ")}</div>
      ))}
    </div>
  );
}

const TABS = { Certificates, Corrections, Partners, Delivery, "Live feed": Feed } as const;

export default function State() {
  const [tab, setTab] = useState<keyof typeof TABS>("Certificates");
  const Tab = TABS[tab];
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">State office</h1>
      <div role="tablist" className="flex flex-wrap gap-2">
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? btn : btn2} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <Tab />
    </div>
  );
}

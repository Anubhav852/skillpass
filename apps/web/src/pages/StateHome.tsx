import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { Async, Badge, btn, btn2, card, ErrorBox, input, Success } from "../lib/ui";
import State from "./State";
import { StateApprovals } from "./Workflow";

interface SimEntry { mode: string; calls: number; failuresLeft: number; messages: number; received: number }
type SimState = Record<"whatsapp" | "sms" | "webhook", SimEntry>;
interface Received { partnerId: string; eventId: string; valid: boolean; duplicate: boolean; type: string }

const PROVIDERS = [
  { name: "whatsapp", label: "WhatsApp", modes: ["ok", "offline", "transient", "fail", "timeout", "late_callback"] },
  { name: "sms", label: "SMS", modes: ["ok", "offline", "fail"] },
  { name: "webhook", label: "Partner portal (webhooks)", modes: ["ok", "offline", "fail", "timeout"] },
] as const;
const LABEL: Record<string, string> = {
  ok: "Working", offline: "Offline", transient: "Fails 3 times, then works", fail: "Always failing", timeout: "Times out", late_callback: "Late delivery report",
};

function PartnerHook() {
  const partners = useQuery({ queryKey: ["partners"], queryFn: () => api<{ items: { id: string; partnerName: string }[] }>("cert", "/state/partners") });
  const [pid, setPid] = useState("");
  const reg = useMutation({
    mutationFn: async (id: string) => {
      const r = await api<{ secret: string }>("delivery", `/operator/subscriptions/${id}`, { method: "PUT", body: { url: `http://simulators:4010/webhook/${id}` } });
      await api("sim", "/admin/webhook-secret", { method: "POST", auth: false, body: { partnerId: id, secret: r.secret } });
    },
  });
  return (
    <div className={`${card} space-y-2 text-sm`}>
      <h3 className="font-semibold">Connect a partner to the simulated partner portal</h3>
      <p className="text-slate-700">Create a partner in “Office tools → Partners” first, let it check a certificate on the Partner page, then connect it here. Cancelling that certificate will send it a signed notification.</p>
      <Async q={partners} isEmpty={(d) => d.items.length === 0} empty="No partners yet.">
        {(d) => (
          <div className="flex flex-wrap gap-2">
            <select aria-label="Partner" className="rounded border border-slate-400 px-2 py-1.5" value={pid} onChange={(e) => setPid(e.target.value)}>
              <option value="">Choose a partner…</option>
              {d.items.map((p) => <option key={p.id} value={p.id}>{p.partnerName}</option>)}
            </select>
            <button className={btn} disabled={!pid || reg.isPending} onClick={() => reg.mutate(pid)}>Connect webhook</button>
          </div>
        )}
      </Async>
      {reg.isError && <ErrorBox error={reg.error} />}
      {reg.isSuccess && <Success>Connected. The partner portal will now verify the signature on every notification.</Success>}
    </div>
  );
}

function DemoControls() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["sim-state"], refetchInterval: 3000, queryFn: () => api<SimState>("sim", "/admin/state", { auth: false }) });
  const got = useQuery({ queryKey: ["sim-received"], refetchInterval: 3000, queryFn: () => api<{ items: Received[] }>("sim", "/webhook/received", { auth: false }) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["sim-state"] });
  const set = useMutation({
    mutationFn: (v: { name: string; mode: string }) => api("sim", `/admin/${v.name}/mode`, { method: "POST", auth: false, body: { mode: v.mode, failures: v.mode === "transient" ? 3 : 0 } }),
    onSuccess: refresh,
  });
  const reset = useMutation({ mutationFn: () => api("sim", "/admin/reset", { method: "POST", auth: false, body: {} }), onSuccess: () => { refresh(); void qc.invalidateQueries({ queryKey: ["sim-received"] }); } });
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-700">These switches control the pretend WhatsApp, SMS and partner portal. Break one, approve a batch, and watch the Delivery tab: WhatsApp is tried 3 times, then SMS, then the message is marked failed for operators.</p>
      {set.isError && <ErrorBox error={set.error} />}
      <Async q={state}>
        {(s) => PROVIDERS.map((p) => (
          <div key={p.name} className={`${card} space-y-2 text-sm`}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">{p.label}</h3>
              <span className="text-xs text-slate-600">now: <b>{LABEL[s[p.name].mode] ?? s[p.name].mode}</b> · requests received: {s[p.name].calls}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {p.modes.map((m) => (
                <button key={m} disabled={set.isPending} onClick={() => set.mutate({ name: p.name, mode: m })} className={s[p.name].mode === m ? btn : btn2}>{LABEL[m]}</button>
              ))}
            </div>
          </div>
        ))}
      </Async>
      <PartnerHook />
      <div className={`${card} space-y-2 text-sm`}>
        <h3 className="font-semibold">Notifications the partner portal received</h3>
        <Async q={got} isEmpty={(d) => d.items.length === 0} empty="None yet.">
          {(d) => (
            <table className="w-full text-left">
              <thead><tr><th>Event</th><th>Signature</th><th>Repeat</th><th>Partner</th></tr></thead>
              <tbody>
                {d.items.slice(-10).reverse().map((r, i) => (
                  <tr key={i}><td>{r.type}</td><td><Badge status={r.valid ? "VALID" : "REJECTED"} /></td><td>{r.duplicate ? "duplicate, ignored" : "new"}</td><td>{r.partnerId.slice(0, 8)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Async>
      </div>
      <button className={btn2} disabled={reset.isPending} onClick={() => reset.mutate()}>Reset all simulators to “working”</button>
    </div>
  );
}

const TABS = ["Batch approvals", "Office tools", "Demo controls"] as const;

export default function StateHome() {
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  return (
    <div className="space-y-4">
      <div role="tablist" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? btn : btn2} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <p className="text-xs text-slate-600">
        {tab === "Batch approvals" && "Final approval of batches. Approving here issues the certificates."}
        {tab === "Office tools" && "Look up or cancel certificates, decide name corrections, manage partners, watch message delivery and the live feed."}
        {tab === "Demo controls" && "Break and repair the pretend providers to show retries and fallback."}
      </p>
      {tab === "Batch approvals" && <StateApprovals />}
      {tab === "Office tools" && <State />}
      {tab === "Demo controls" && <DemoControls />}
    </div>
  );
}

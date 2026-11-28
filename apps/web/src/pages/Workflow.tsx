import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { api, wfSession } from "../lib/api";
import { Async, Badge, btn, btn2, card, ErrorBox, input, Success } from "../lib/ui";

interface Progress { approve: number; reject: number; return: number; iDecided: boolean; needsResolution: boolean }
interface Item {
  id: string; status: string; course: { code: string; name: string }; centreCode: string;
  candidateCount: number; qualifyingCount: number; sourceFilename?: string; progress?: Progress;
}
interface Cand { id?: string; row: number; name: string; qualifies: boolean; reasons: string[]; overridden?: boolean; overrideReason?: string | null; attendance?: number; marks?: number }
interface Detail {
  id: string; status: string; candidates: Cand[]; progress?: Progress;
  history?: { stage: string; round: number; decision: string; reason: string | null }[];
  decisions?: { decision: string; reason: string | null; mine: boolean }[];
}
interface Course { id: string; code?: string; name?: string }

const useRefresh = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries(); };

// ---------- shared: candidate table ----------
function Candidates({ list, children }: { list: Cand[]; children?: (c: Cand) => React.ReactNode }) {
  return (
    <div className="overflow-x-auto text-sm">
      <table className="w-full text-left">
        <thead><tr><th>Row</th><th>Name</th><th>Qualifies</th><th>Why not</th>{children && <th></th>}</tr></thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.row} className="align-top">
              <td>{c.row}</td><td>{c.name}</td>
              <td>{c.qualifies ? "Yes" : c.overridden ? "Override" : "No"}</td>
              <td>{c.reasons.join("; ")}{c.overrideReason ? ` (override: ${c.overrideReason})` : ""}</td>
              {children && <td>{children(c)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- shared: decision panel ----------
interface Choice { value: string; label: string; needsReason: boolean; danger?: boolean }

function DecisionPanel({ id, base, choices }: { id: string; base: string; choices: Choice[] }) {
  const refresh = useRefresh();
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState("");
  const m = useMutation({
    mutationFn: (decision: string) => api<{ batchStatus: string; advanced?: boolean; needsResolution?: boolean }>("workflow", `${base}/${id}/decision`, { method: "POST", body: { decision, reason: reason || undefined } }),
    onSuccess: () => { setReason(""); refresh(); },
  });
  function go(c: Choice) {
    if (c.needsReason && reason.trim().length < 5) return setLocalError("Give a reason of at least 5 characters.");
    setLocalError("");
    m.mutate(c.value);
  }
  return (
    <div className="space-y-2 border-t pt-2">
      <input aria-label="Reason" className={input} placeholder="Reason (required for return / reject)" value={reason} onChange={(e) => setReason(e.target.value)} />
      {localError && <p role="alert" className="text-xs text-red-700">{localError}</p>}
      {m.isError && <ErrorBox error={m.error} />}
      {m.isSuccess && <Success>Saved. Batch is now {m.data.batchStatus}{m.data.needsResolution ? " (officers disagree: needs resolution)" : ""}.</Success>}
      <div className="flex flex-wrap gap-2">
        {choices.map((c) => (
          <button key={c.value} disabled={m.isPending} onClick={() => go(c)} className={c.danger ? "rounded bg-red-700 px-3 py-1.5 text-sm text-white disabled:opacity-50" : btn}>{c.label}</button>
        ))}
      </div>
    </div>
  );
}

// ---------- shared: one review screen for district, quality and state ----------
function OverrideRow({ batchId, candidateId }: { batchId: string; candidateId: string }) {
  const refresh = useRefresh();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api("workflow", `/state/batches/${batchId}/overrides`, { method: "POST", body: { candidateId, reason } }),
    onSuccess: () => { setReason(""); refresh(); },
  });
  return (
    <div className="flex flex-wrap items-center gap-1">
      <input aria-label="Override reason" className="w-48 rounded border border-slate-400 px-2 py-1 text-xs" placeholder="Override reason (10+ chars)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className={btn2} disabled={reason.trim().length < 10 || m.isPending} onClick={() => m.mutate()}>Override</button>
      {m.isError && <span className="text-xs text-red-700">{(m.error as Error).message}</span>}
    </div>
  );
}

function BatchDetail({ item, detailBase, decisionBase, choices, activeStatus, withOverrides }: {
  item: Item; detailBase: string; decisionBase: string; choices: Choice[]; activeStatus: string; withOverrides?: boolean;
}) {
  const q = useQuery({ queryKey: ["wf-detail", detailBase, item.id], queryFn: () => api<{ batch: Detail }>("workflow", `${detailBase}/${item.id}`) });
  return (
    <Async q={q}>
      {({ batch }) => (
        <div className="space-y-2">
          {batch.progress && <p className="text-sm">Officer decisions this round: approve {batch.progress.approve}, return {batch.progress.return}, reject {batch.progress.reject}{batch.progress.needsResolution ? " — the officers disagree" : ""}</p>}
          <Candidates list={batch.candidates}>
            {withOverrides && batch.status === "STATE_REVIEW"
              ? (c) => (!c.qualifies && !c.overridden && c.id ? <OverrideRow batchId={batch.id} candidateId={c.id} /> : null)
              : undefined}
          </Candidates>
          {batch.history && batch.history.length > 0 && (
            <p className="text-xs text-slate-600">History: {batch.history.map((h) => `${h.stage} ${h.decision}`).join(" → ")}</p>
          )}
          {batch.status === activeStatus && !batch.progress?.iDecided && <DecisionPanel id={batch.id} base={decisionBase} choices={choices} />}
          {batch.progress?.iDecided && <p className="text-sm text-slate-600">You have already decided on this batch.</p>}
        </div>
      )}
    </Async>
  );
}

function ReviewScreen(p: { queuePath: string; detailBase: string; decisionBase: string; choices: Choice[]; activeStatus: string; withOverrides?: boolean; empty: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["wf-queue", p.queuePath], queryFn: () => api<{ items: Item[] }>("workflow", p.queuePath) });
  return (
    <Async q={q} isEmpty={(d) => d.items.length === 0} empty={p.empty}>
      {(d) => d.items.map((b) => (
        <div key={b.id} className={`${card} space-y-2 text-sm`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{b.course.name} · centre {b.centreCode} · {b.qualifyingCount}/{b.candidateCount} qualify</span>
            <Badge status={b.status} />
            <button className={btn2} onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? "Hide" : "Review"}</button>
          </div>
          {open === b.id && <BatchDetail item={b} detailBase={p.detailBase} decisionBase={p.decisionBase} choices={p.choices} activeStatus={p.activeStatus} withOverrides={p.withOverrides} />}
        </div>
      ))}
    </Async>
  );
}

const DISTRICT: Choice[] = [
  { value: "APPROVE", label: "Approve", needsReason: false },
  { value: "RETURN", label: "Return to centre", needsReason: true },
  { value: "REJECT", label: "Reject", needsReason: true, danger: true },
];
const QUALITY: Choice[] = [
  { value: "PASS", label: "Pass", needsReason: false },
  { value: "RETURN", label: "Return", needsReason: true, danger: true },
];
const STATE: Choice[] = [
  { value: "APPROVE", label: "Approve and issue certificates", needsReason: false },
  { value: "RETURN", label: "Return", needsReason: true },
  { value: "REJECT", label: "Reject", needsReason: true, danger: true },
];

function State() {
  const [status, setStatus] = useState("STATE_REVIEW");
  return (
    <div className="space-y-3">
      <label className="block max-w-xs text-sm">Show batches in status
        <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
          {["STATE_REVIEW", "APPROVED", "QUALITY_REVIEW", "DISTRICT_REVIEW", "DRAFT"].map((s) => <option key={s}>{s}</option>)}
        </select>
      </label>
      <ReviewScreen key={status} queuePath={`/state/batches?status=${status}`} detailBase="/state/batches" decisionBase="/state/batches"
        choices={STATE} activeStatus="STATE_REVIEW" withOverrides empty="No batches in this status." />
    </div>
  );
}

// ---------- centre ----------
function Centre() {
  const refresh = useRefresh();
  const batches = useQuery({ queryKey: ["wf-batches"], queryFn: () => api<{ items: Item[] }>("workflow", "/centre/batches") });
  const courses = useQuery({ queryKey: ["wf-courses"], retry: false, queryFn: () => api<{ items?: Course[]; courses?: Course[] }>("workflow", "/courses") });
  const [courseId, setCourseId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const list = courses.data?.items ?? courses.data?.courses ?? [];
  const upload = useMutation({
    mutationFn: () => {
      const f = new FormData();
      f.append("courseId", courseId);
      f.append("file", file!);
      return api<{ summary: { total: number; qualifying: number } }>("workflow", "/centre/batches", { method: "POST", body: f });
    },
    onSuccess: () => { setFile(null); refresh(); },
  });
  const submit = useMutation({ mutationFn: (id: string) => api("workflow", `/centre/batches/${id}/submit`, { method: "POST" }), onSuccess: refresh });
  const detail = useQuery({ queryKey: ["wf-centre-detail", open], enabled: Boolean(open), queryFn: () => api<{ batch: Detail }>("workflow", `/centre/batches/${open}`) });
  return (
    <div className="space-y-4">
      <div className={`${card} space-y-2`}>
        <h2 className="font-semibold">Upload a batch (CSV or XLSX)</h2>
        <p className="text-xs text-slate-600">Columns: name, phone, attendance_percent, marks, practical_marks</p>
        {list.length > 0 ? (
          <select aria-label="Course" className={input} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">Choose a course…</option>
            {list.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
          </select>
        ) : (
          <input aria-label="Course id" className={input} placeholder="Course id (UUID)" value={courseId} onChange={(e) => setCourseId(e.target.value)} />
        )}
        <input aria-label="File" type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {upload.isError && <ErrorBox error={upload.error} />}
        {upload.isSuccess && <Success>Saved: {upload.data.summary.total} candidates, {upload.data.summary.qualifying} qualify.</Success>}
        <button className={btn} disabled={!courseId || !file || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? "Uploading…" : "Upload"}</button>
      </div>
      <h2 className="font-semibold">My batches</h2>
      {submit.isError && <ErrorBox error={submit.error} />}
      <Async q={batches} isEmpty={(d) => d.items.length === 0} empty="No batches yet.">
        {(d) => d.items.map((b) => (
          <div key={b.id} className={`${card} space-y-2 text-sm`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{b.course.name} · {b.sourceFilename} · {b.qualifyingCount}/{b.candidateCount} qualify</span>
              <Badge status={b.status} />
              <span className="flex gap-2">
                <button className={btn2} onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? "Hide" : "Candidates"}</button>
                {b.status === "DRAFT" && <button className={btn} disabled={submit.isPending} onClick={() => submit.mutate(b.id)}>Submit for review</button>}
              </span>
            </div>
            {open === b.id && <Async q={detail}>{(x) => <Candidates list={x.batch.candidates} />}</Async>}
          </div>
        ))}
      </Async>
    </div>
  );
}

// ---------- page ----------
export default function Workflow() {
  const nav = useNavigate();
  const me = wfSession.get();
  if (!me) return <Navigate to="/workflow/login" replace />;
  const role = me.user.role;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">{me.user.name} <span className="text-sm font-normal text-slate-600">({role})</span></h1>
        <button className={btn2} onClick={() => { wfSession.clear(); nav("/workflow/login"); }}>Sign out</button>
      </div>
      {role === "CENTRE" && <Centre />}
      {role === "DISTRICT_OFFICER" && (
        <ReviewScreen queuePath="/district/queue" detailBase="/district/batches" decisionBase="/district/batches" choices={DISTRICT} activeStatus="DISTRICT_REVIEW" empty="No batches waiting for your review." />
      )}
      {role === "QUALITY" && (
        <ReviewScreen queuePath="/quality/queue" detailBase="/quality/batches" decisionBase="/quality/batches" choices={QUALITY} activeStatus="QUALITY_REVIEW" empty="No batches in quality review." />
      )}
      {role === "STATE" && <State />}
      {role === "CANDIDATE" && <p className={`${card} text-sm`}>Candidates use the certificate pages (Sign in at the top right).</p>}
    </div>
  );
}

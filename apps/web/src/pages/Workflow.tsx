import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { api, wfSession } from "../lib/api";
import { DISTRICTS, downloadDemoCsv, nextStep } from "../lib/demo";
import { Async, Badge, btn, btn2, card, ErrorBox, input, Success } from "../lib/ui";

interface Progress { approve: number; reject: number; return: number; iDecided: boolean; needsResolution: boolean }
interface Item {
  id: string; status: string; course: { code: string; name: string }; centreCode: string;
  candidateCount: number; qualifyingCount: number; sourceFilename?: string; progress?: Progress;
}
interface Cand { id?: string; row: number; name: string; qualifies: boolean; reasons: string[]; overridden?: boolean; overrideReason?: string | null }
interface Detail {
  id: string; status: string; candidates: Cand[]; progress?: Progress;
  history?: { stage: string; round: number; decision: string; reason: string | null }[];
}
interface Course { id: string; code?: string; name?: string }
interface Outcome { batchStatus: string; advanced?: boolean; needsResolution?: boolean }
interface Choice { value: string; label: string; needsReason: boolean; danger?: boolean }

const useRefresh = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries(); };

// Centre and state office see everyone.
const Summary = ({ b }: { b: { candidateCount: number; qualifyingCount: number } }) => (
  <span>{b.candidateCount} candidates · <b>{b.qualifyingCount} qualify</b> · {b.candidateCount - b.qualifyingCount} do not</span>
);

// Officers only see the people who passed the centre's check.
const PassedSummary = ({ b }: { b: { qualifyingCount: number } }) => (
  <span><b>{b.qualifyingCount} candidates</b> passed by the centre</span>
);

function Candidates({ list, children }: { list: Cand[]; children?: (c: Cand) => ReactNode }) {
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

function outcomeText(r: Outcome, district: string | null): string {
  if (r.needsResolution) return "The two officers disagree, so this batch now needs resolution.";
  if (r.advanced === false) return `Your decision is recorded. The second officer of ${DISTRICTS[district ?? ""] ?? "your district"} still has to decide: sign out and sign in as the other officer.`;
  return nextStep(r.batchStatus, district);
}

function DecisionPanel({ id, base, choices, onDone }: { id: string; base: string; choices: Choice[]; onDone: (msg: string) => void }) {
  const refresh = useRefresh();
  const district = wfSession.get()?.user.districtCode ?? null;
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState("");
  const m = useMutation({
    mutationFn: (decision: string) => api<Outcome>("workflow", `${base}/${id}/decision`, { method: "POST", body: { decision, reason: reason || undefined } }),
    onSuccess: (r) => { setReason(""); onDone(outcomeText(r, district)); refresh(); },
  });
  function go(c: Choice) {
    if (c.needsReason && reason.trim().length < 5) return setLocalError("Give a reason of at least 5 characters.");
    setLocalError("");
    m.mutate(c.value);
  }
  return (
    <div className="space-y-2 border-t pt-2">
      <input aria-label="Reason" className={input} placeholder="Reason (needed to return or reject)" value={reason} onChange={(e) => setReason(e.target.value)} />
      {localError && <p role="alert" className="text-xs text-red-700">{localError}</p>}
      {m.isError && <ErrorBox error={m.error} />}
      <div className="flex flex-wrap gap-2">
        {choices.map((c) => (
          <button key={c.value} disabled={m.isPending} onClick={() => go(c)} className={c.danger ? "rounded bg-red-700 px-3 py-1.5 text-sm text-white disabled:opacity-50" : btn}>{c.label}</button>
        ))}
      </div>
    </div>
  );
}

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

function BatchDetail({ item, detailBase, decisionBase, choices, activeStatus, withOverrides, onDone }: {
  item: Item; detailBase: string; decisionBase: string; choices: Choice[]; activeStatus: string; withOverrides?: boolean; onDone: (m: string) => void;
}) {
  const q = useQuery({ queryKey: ["wf-detail", detailBase, item.id], queryFn: () => api<{ batch: Detail }>("workflow", `${detailBase}/${item.id}`) });
  return (
    <Async q={q}>
      {({ batch }) => {
        // State office sees everyone (it handles overrides). Officers and quality see only passed candidates.
        const shown = withOverrides ? batch.candidates : batch.candidates.filter((c) => c.qualifies || c.overridden);
        return (
          <div className="space-y-2">
            <Candidates list={shown}>
              {withOverrides && batch.status === "STATE_REVIEW"
                ? (c) => (!c.qualifies && !c.overridden && c.id ? <OverrideRow batchId={batch.id} candidateId={c.id} /> : null)
                : undefined}
            </Candidates>
            {batch.history && batch.history.length > 0 && (
              <p className="text-xs text-slate-600">History: {batch.history.map((h) => `${h.stage} ${h.decision}`).join(" → ")}</p>
            )}
            {batch.progress?.iDecided && <p className="rounded bg-slate-100 p-2 text-sm">You have already decided on this batch. Waiting for the other officer.</p>}
            {batch.status === activeStatus && !batch.progress?.iDecided && <DecisionPanel id={batch.id} base={decisionBase} choices={choices} onDone={onDone} />}
          </div>
        );
      }}
    </Async>
  );
}

// One inbox screen for district officers, the quality reviewer and the state office.
function ReviewScreen(p: { queuePath: string; detailBase: string; decisionBase: string; choices: Choice[]; activeStatus: string; withOverrides?: boolean; empty: string }) {
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const q = useQuery({ queryKey: ["wf-queue", p.queuePath], refetchInterval: 4000, queryFn: () => api<{ items: Item[] }>("workflow", p.queuePath) });
  return (
    <div className="space-y-3">
      {notice && <Success>{notice}</Success>}
      <p className="text-xs text-slate-600">Your inbox. New work appears here by itself when the previous person is done.</p>
      <Async q={q} isEmpty={(d) => d.items.length === 0} empty={p.empty}>
        {(d) => d.items.map((b, i) => {
          const isOpen = open === undefined ? i === 0 : open === b.id;
          return (
            <div key={b.id} className={`${card} space-y-2 text-sm`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium">{b.course.name} · centre {b.centreCode}</p>
                  <p className="text-slate-700">{p.withOverrides ? <Summary b={b} /> : <PassedSummary b={b} />}</p>
                  {b.progress && <p className="text-xs text-slate-600">Officer decisions so far: approve {b.progress.approve}, return {b.progress.return}, reject {b.progress.reject}</p>}
                </div>
                <Badge status={b.status} />
                <button className={btn2} onClick={() => setOpen(isOpen ? null : b.id)}>{isOpen ? "Hide candidates" : "Show candidates"}</button>
              </div>
              {isOpen && <BatchDetail item={b} detailBase={p.detailBase} decisionBase={p.decisionBase} choices={p.choices} activeStatus={p.activeStatus} withOverrides={p.withOverrides} onDone={setNotice} />}
            </div>
          );
        })}
      </Async>
    </div>
  );
}

const EMPTY = "Nothing waiting for you. Work arrives here when the previous step is finished.";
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

export function StateApprovals() {
  const [status, setStatus] = useState("STATE_REVIEW");
  return (
    <div className="space-y-3">
      <label className="block max-w-xs text-sm">Show batches in status
        <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
          {["STATE_REVIEW", "APPROVED", "QUALITY_REVIEW", "DISTRICT_REVIEW", "DRAFT"].map((s) => <option key={s}>{s}</option>)}
        </select>
      </label>
      <ReviewScreen key={status} queuePath={`/state/batches?status=${status}`} detailBase="/state/batches" decisionBase="/state/batches"
        choices={STATE} activeStatus="STATE_REVIEW" withOverrides empty={status === "STATE_REVIEW" ? EMPTY : "No batches in this status."} />
    </div>
  );
}

function Centre() {
  const refresh = useRefresh();
  const district = wfSession.get()?.user.districtCode ?? null;
  const batches = useQuery({ queryKey: ["wf-batches"], refetchInterval: 4000, queryFn: () => api<{ items: Item[] }>("workflow", "/centre/batches") });
  const courses = useQuery({ queryKey: ["wf-courses"], retry: false, queryFn: () => api<{ items?: Course[]; courses?: Course[] }>("workflow", "/courses") });
  const [courseId, setCourseId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Hide leftover automated-test courses (code starts with RMX).
  const list = (courses.data?.items ?? courses.data?.courses ?? []).filter((c) => !/^RMX/.test(c.code ?? ""));
  const chosen = courseId || list[0]?.id || "";
  const upload = useMutation({
    mutationFn: () => {
      const f = new FormData();
      f.append("courseId", chosen);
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
        <h2 className="font-semibold">Step 1: upload your batch</h2>
        <p className="text-sm text-slate-700">
          <button className="underline" onClick={downloadDemoCsv}>Download the demo CSV</button> (5 candidates, one will not qualify), choose it below, then upload.
        </p>
        {list.length > 0 ? (
          <select aria-label="Course" className={input} value={chosen} onChange={(e) => setCourseId(e.target.value)}>
            {list.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
          </select>
        ) : (
          <input aria-label="Course id" className={input} placeholder="Course id (UUID)" value={courseId} onChange={(e) => setCourseId(e.target.value)} />
        )}
        <input aria-label="File" type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {upload.isError && <ErrorBox error={upload.error} />}
        {upload.isSuccess && <Success>Saved: {upload.data.summary.total} candidates, {upload.data.summary.qualifying} qualify. Now press “Submit for review” on the batch below.</Success>}
        <button className={btn} disabled={!chosen || !file || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? "Uploading…" : "Upload"}</button>
      </div>
      <h2 className="font-semibold">Step 2: your batches</h2>
      {submit.isError && <ErrorBox error={submit.error} />}
      {submit.isSuccess && <Success>{nextStep("DISTRICT_REVIEW", district)}</Success>}
      <Async q={batches} isEmpty={(d) => d.items.length === 0} empty="No batches yet. Upload one above.">
        {(d) => d.items.map((b) => (
          <div key={b.id} className={`${card} space-y-2 text-sm`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">{b.course.name} · {b.sourceFilename}</p>
                <p><Summary b={b} /></p>
                <p className="text-xs text-slate-600">{b.status === "DRAFT" ? "Not submitted yet (or returned to you)." : nextStep(b.status, district)}</p>
              </div>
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

export function RoleScreen() {
  const me = wfSession.get();
  if (!me) return <Navigate to="/login" replace />;
  const role = me.user.role;
  return (
    <div className="space-y-3">
      <h1 className="text-lg font-semibold">{me.user.name}</h1>
      {role === "CENTRE" && <Centre />}
      {role === "DISTRICT_OFFICER" && <ReviewScreen queuePath="/district/queue" detailBase="/district/batches" decisionBase="/district/batches" choices={DISTRICT} activeStatus="DISTRICT_REVIEW" empty={EMPTY} />}
      {role === "QUALITY" && <ReviewScreen queuePath="/quality/queue" detailBase="/quality/batches" decisionBase="/quality/batches" choices={QUALITY} activeStatus="QUALITY_REVIEW" empty={EMPTY} />}
    </div>
  );
}
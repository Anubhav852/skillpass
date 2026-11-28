import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { api, wfSession, type Session, type WfSession, type WfUser } from "../lib/api";
import { useAuth } from "../lib/auth";
import { DEMO_CANDIDATES, DISTRICTS } from "../lib/demo";
import { Async, btn, card, ErrorBox } from "../lib/ui";

const STEPS = [
  { role: "CENTRE", title: "1 · Training centre", note: "Uploads the candidates' CSV and submits the batch. Each centre belongs to one district." },
  { role: "DISTRICT_OFFICER", title: "2 · District officer", note: "First review. Two different officers of the centre's own district must agree." },
  { role: "QUALITY", title: "3 · Quality reviewer", note: "Second review, only for batches of 50 or more candidates. Smaller batches skip it." },
  { role: "STATE", title: "4 · State office", note: "Final approval (this issues the certificates), overrides, partners, delivery and demo controls." },
];

export default function Login() {
  const nav = useNavigate();
  const { me, login, logout } = useAuth();
  const [phone, setPhone] = useState(DEMO_CANDIDATES[0].phone);
  const users = useQuery({ queryKey: ["wf-users"], queryFn: () => api<{ users: WfUser[] }>("workflow", "/auth/demo-users", { auth: false }) });

  const staff = useMutation({
    mutationFn: async (u: WfUser) => {
      const s = await api<WfSession>("workflow", "/auth/demo-login", { method: "POST", auth: false, body: { userId: u.id } });
      const cert = u.role === "STATE" ? await api<Session>("cert", "/auth/demo-login", { method: "POST", auth: false, body: { role: "STATE" } }) : null;
      return { s, cert };
    },
    onSuccess: ({ s, cert }) => {
      logout();
      wfSession.set(s);
      if (cert) login(cert);
      nav("/app");
    },
  });
  const cand = useMutation({
    mutationFn: () => api<Session>("cert", "/auth/demo-login", { method: "POST", auth: false, body: { role: "CANDIDATE", phone } }),
    onSuccess: (s) => { logout(); wfSession.clear(); login(s); nav("/app"); },
  });

  if (me || wfSession.get()) return <Navigate to="/app" replace />;

  const userBtn = "block w-full rounded border border-slate-400 bg-white px-3 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-50";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">SkillPass — choose who to sign in as</h1>
        <p className="text-sm text-slate-600">
          A batch moves from step 1 to 4, then the candidate gets a certificate. Demo path: use the <b>Ernakulam</b> users
          (Centre EKM-01 → District Officer 1 → District Officer 2 → State Office Admin 1 → Candidate). Thrissur users are another district.
        </p>
      </div>
      {staff.isError && <ErrorBox error={staff.error} />}
      <Async q={users}>
        {(d) => (
          <div className="grid gap-3 md:grid-cols-2">
            {STEPS.map((s) => (
              <div key={s.role} className={`${card} space-y-2`}>
                <h2 className="font-semibold">{s.title}</h2>
                <p className="text-xs text-slate-600">{s.note}</p>
                {d.users.filter((u) => u.role === s.role).map((u) => {
                  const other = u.districtCode && u.districtCode !== "EKM";
                  return (
                    <button key={u.id} className={`${userBtn} ${other ? "opacity-60" : ""}`} disabled={staff.isPending} onClick={() => staff.mutate(u)}>
                      <span className="font-medium">{u.name}</span>
                      {u.districtCode && <span className="block text-xs text-slate-600">District {DISTRICTS[u.districtCode] ?? u.districtCode}{u.centreCode ? ` · centre ${u.centreCode}` : ""}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            <div className={`${card} space-y-2`}>
              <h2 className="font-semibold">5 · Candidate</h2>
              <p className="text-xs text-slate-600">Sees only their own certificates, downloads the PDF and can ask for a name correction. Pick one of the demo candidates from the demo CSV.</p>
              <select aria-label="Candidate" className="w-full rounded border border-slate-400 px-2 py-1.5 text-sm" value={phone} onChange={(e) => setPhone(e.target.value)}>
                {DEMO_CANDIDATES.map((c) => <option key={c.phone} value={c.phone}>{c.name} · {c.phone}{c.qualifies ? "" : " (does not qualify, no certificate)"}</option>)}
              </select>
              {cand.isError && <ErrorBox error={cand.error} />}
              <button className={btn} disabled={cand.isPending} onClick={() => cand.mutate()}>{cand.isPending ? "Signing in…" : "Sign in as candidate"}</button>
            </div>
          </div>
        )}
      </Async>
      <div className="grid gap-3 md:grid-cols-2">
        <div className={`${card} space-y-2`}>
          <h2 className="font-semibold">6 · Employer / public verifier</h2>
          <p className="text-xs text-slate-600">No password. Scans a certificate's QR code and sees only the status.</p>
          <Link className={`${btn} inline-block`} to="/verify">Open verifier</Link>
        </div>
        <div className={`${card} space-y-2`}>
          <h2 className="font-semibold">7 · Partner job portal</h2>
          <p className="text-xs text-slate-600">Uses an API key, not a password. Checks many certificates at once.</p>
          <Link className={`${btn} inline-block`} to="/partner">Open partner portal</Link>
        </div>
      </div>
    </div>
  );
}

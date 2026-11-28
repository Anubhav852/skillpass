import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, wfSession, type WfSession, type WfUser } from "../lib/api";
import { Async, btn, card, ErrorBox, input } from "../lib/ui";

export default function WorkflowLogin() {
  const nav = useNavigate();
  const [userId, setUserId] = useState("");
  const users = useQuery({ queryKey: ["wf-users"], queryFn: () => api<{ users: WfUser[] }>("workflow", "/auth/demo-users", { auth: false }) });
  const login = useMutation({
    mutationFn: () => api<WfSession>("workflow", "/auth/demo-login", { method: "POST", auth: false, body: { userId } }),
    onSuccess: (s) => { wfSession.set(s); nav("/workflow"); },
  });
  return (
    <div className={`${card} max-w-md space-y-3`}>
      <h1 className="text-lg font-semibold">Workflow sign-in (demo)</h1>
      <Async q={users}>
        {(d) => (
          <>
            <label className="block text-sm">User
              <select className={input} value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Choose a user…</option>
                {d.users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} — {u.role}</option>
                ))}
              </select>
            </label>
            {login.isError && <ErrorBox error={login.error} />}
            <button className={btn} disabled={!userId || login.isPending} onClick={() => login.mutate()}>{login.isPending ? "Signing in…" : "Sign in"}</button>
          </>
        )}
      </Async>
      <p className="text-xs text-slate-500">Demo identity only. The server still checks the password and issues a real JWT.</p>
    </div>
  );
}

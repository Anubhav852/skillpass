import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, describeError } from "../api";
import { useAuth } from "../auth";
import { ErrorBox, Loading } from "../components/Notice";
import { roleConfig, type Role } from "../roles";

interface DemoUser {
  id: string;
  name: string;
  role: Role;
  districtCode?: string | null;
  centreCode?: string | null;
}

const PUBLIC = "special:public";
const PARTNER = "special:partner";

export function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const users = useQuery({
    queryKey: ["demo-users"],
    queryFn: () => api.get<{ users: DemoUser[] }>("/auth/demo-users"),
  });

  async function onContinue() {
    setError("");
    if (selected === PUBLIC) return navigate("/verify");
    if (selected === PARTNER) return navigate("/partner");
    setBusy(true);
    try {
      const user = await login(selected);
      navigate(roleConfig[user.role].path);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const grouped = (Object.keys(roleConfig) as Role[]).map((role) => ({
    role,
    users: (users.data?.users ?? []).filter((u) => u.role === role),
  }));

  return (
    <div className="mx-auto mt-16 max-w-md rounded border border-slate-200 bg-white p-6">
      <h1 className="text-xl font-semibold">SkillPass</h1>
      <p className="mt-1 text-sm text-slate-600">
        Demo sign-in. Choose who to sign in as. All accounts are fictional seed data.
      </p>

      <label htmlFor="actor" className="mt-5 block text-sm font-medium">
        Sign in as
      </label>

      {users.isLoading && <Loading text="Loading demo accounts..." />}
      {users.isError && (
        <div className="mt-2">
          <ErrorBox>{describeError(users.error)}</ErrorBox>
        </div>
      )}

      {users.isSuccess && (
        <select
          id="actor"
          className="mt-1 w-full rounded border border-slate-300 bg-white p-2"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">Select an actor...</option>
          {grouped.map(({ role, users }) => (
            <optgroup key={role} label={roleConfig[role].label}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                  {u.centreCode ? ` - centre ${u.centreCode}` : ""}
                  {!u.centreCode && u.districtCode ? ` - district ${u.districtCode}` : ""}
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="No login needed">
            <option value={PUBLIC}>Employer or public verifier</option>
            <option value={PARTNER}>Partner job portal (API key)</option>
          </optgroup>
        </select>
      )}

      {error && (
        <div className="mt-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
      )}

      <button
        className="mt-4 w-full rounded bg-slate-900 p-2 text-white disabled:opacity-40"
        disabled={!selected || busy}
        onClick={onContinue}
      >
        {busy ? "Signing in..." : "Continue"}
      </button>
    </div>
  );
}

import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { wfSession } from "./lib/api";
import { useAuth } from "./lib/auth";
import Candidate from "./pages/Candidate";
import Login from "./pages/Login";
import Partner from "./pages/Partner";
import PublicVerify from "./pages/PublicVerify";
import StateHome from "./pages/StateHome";
import { RoleScreen } from "./pages/Workflow";

function Home() {
  const { me } = useAuth();
  const wf = wfSession.get();
  if (wf) return wf.user.role === "STATE" ? <StateHome /> : <RoleScreen />;
  if (me?.user.role === "CANDIDATE") return <Candidate />;
  return <Navigate to="/login" replace />;
}

export default function App() {
  const { me, logout } = useAuth();
  const nav = useNavigate();
  useLocation(); // re-render on every page change so the header stays current
  const wf = wfSession.get();
  const who = wf ? `${wf.user.name}` : me ? `Candidate ${me.user.phone ?? ""}` : null;
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <nav className="flex flex-wrap items-center gap-4 border-b pb-2 text-sm">
        <b>SkillPass</b>
        <span className="ml-auto">
          {who ? (
            <>
              {who} · <button className="underline" onClick={() => { logout(); wfSession.clear(); nav("/login"); }}>Sign out</button>
            </>
          ) : (
            <Link to="/login">Sign in</Link>
          )}
        </span>
      </nav>
      <Routes>
        <Route path="/" element={<Login />} />
        <Route path="/login" element={<Login />} />
        <Route path="/app" element={<Home />} />
        <Route path="/verify/:code?" element={<PublicVerify />} />
        <Route path="/partner" element={<Partner />} />
        <Route path="*" element={<p>Page not found.</p>} />
      </Routes>
    </div>
  );
}

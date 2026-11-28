import { Link, Navigate, Route, Routes } from "react-router-dom";
import { RequireRole, useAuth } from "./lib/auth";
import Candidate from "./pages/Candidate";
import Login from "./pages/Login";
import Partner from "./pages/Partner";
import PublicVerify from "./pages/PublicVerify";
import State from "./pages/State";
import Workflow from "./pages/Workflow";
import WorkflowLogin from "./pages/WorkflowLogin";

export default function App() {
  const { me, logout } = useAuth();
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <nav className="flex flex-wrap items-center gap-4 border-b pb-2 text-sm">
        <b>SkillPass</b>
        <Link to="/verify">Verify</Link>
        <Link to="/partner">Partner demo</Link>
        <Link to="/workflow">Workflow</Link>
        {me?.user.role === "CANDIDATE" && <Link to="/candidate">My certificates</Link>}
        {me?.user.role === "STATE" && <Link to="/state">State office</Link>}
        <span className="ml-auto">{me ? <>{me.user.role.toLowerCase()} · <button className="underline" onClick={logout}>Sign out</button></> : <Link to="/login">Sign in</Link>}</span>
      </nav>
      <Routes>
        <Route path="/" element={<Navigate to="/verify" replace />} />
        <Route path="/login" element={<Login />} />
        <Route path="/verify/:code?" element={<PublicVerify />} />
        <Route path="/partner" element={<Partner />} />
        <Route path="/workflow/login" element={<WorkflowLogin />} />
        <Route path="/workflow" element={<Workflow />} />
        <Route path="/candidate" element={<RequireRole role="CANDIDATE"><Candidate /></RequireRole>} />
        <Route path="/state" element={<RequireRole role="STATE"><State /></RequireRole>} />
        <Route path="*" element={<p>Page not found.</p>} />
      </Routes>
    </div>
  );
}

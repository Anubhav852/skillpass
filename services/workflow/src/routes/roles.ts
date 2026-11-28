import { Router } from "express";
import type { Role } from "../generated/client";
import { requireAuth, requireRole } from "../auth";

// Placeholder endpoints, one per role. They prove that backend authorization works.
// Real data is added in Part 3. Each returns the caller's own scope only.
export const rolesRouter = Router();

const stubs: { path: string; role: Role }[] = [
  { path: "/centre/batches", role: "CENTRE" },
  { path: "/district/queue", role: "DISTRICT_OFFICER" },
  { path: "/quality/queue", role: "QUALITY" },
  { path: "/state/overview", role: "STATE" },
  { path: "/candidate/certificates", role: "CANDIDATE" },
];

for (const stub of stubs) {
  rolesRouter.get(stub.path, requireAuth, requireRole(stub.role), (req, res) => {
    res.json({
      items: [],
      scope: {
        role: req.user!.role,
        districtCode: req.user!.districtCode ?? null,
        centreCode: req.user!.centreCode ?? null,
      },
    });
  });
}

import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { requireAuth, signToken } from "../auth";
import { config } from "../config";
import { prisma } from "../db";
import { HttpError } from "../errors";

export const authRouter = Router();

// Public list for the login dropdown. Never includes password hashes.
authRouter.get("/auth/demo-users", async (_req, res, next) => {
  try {
    if (!config.demoLoginEnabled) throw new HttpError(404, "NOT_FOUND", "Demo login is disabled");
    const users = await prisma.user.findMany({
      where: { active: true },
      select: { id: true, name: true, role: true, districtCode: true, centreCode: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    });
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

// Demo login: pick a seeded user, the server still checks the password hash and issues a real JWT.
const loginBody = z.object({ userId: z.string().uuid() });

authRouter.post("/auth/demo-login", async (req, res, next) => {
  try {
    if (!config.demoLoginEnabled) throw new HttpError(404, "NOT_FOUND", "Demo login is disabled");
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", "userId must be a UUID");

    const user = await prisma.user.findUnique({ where: { id: parsed.data.userId } });
    const ok = user?.active && (await bcrypt.compare(config.demoPassword, user.passwordHash));
    if (!user || !ok) throw new HttpError(401, "UNAUTHENTICATED", "Unknown or inactive user");

    const authUser = {
      id: user.id,
      name: user.name,
      role: user.role,
      districtCode: user.districtCode ?? undefined,
      centreCode: user.centreCode ?? undefined,
    };
    res.json({ token: signToken(authUser), user: authUser });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

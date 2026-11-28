import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "./config";
import { HttpError } from "./errors";
import type { Role } from "./generated/client";

export interface AuthUser {
  id: string;
  name: string;
  role: Role;
  districtCode?: string;
  centreCode?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign(
    {
      name: user.name,
      role: user.role,
      districtCode: user.districtCode,
      centreCode: user.centreCode,
    },
    config.jwtSecret,
    { subject: user.id, expiresIn: config.jwtExpiresIn as jwt.SignOptions["expiresIn"] },
  );
}

// Authentication: who is this?
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    return next(new HttpError(401, "UNAUTHENTICATED", "Please sign in"));
  }
  try {
    const payload = jwt.verify(header.slice(7), config.jwtSecret) as jwt.JwtPayload;
    req.user = {
      id: String(payload.sub),
      name: payload.name,
      role: payload.role,
      districtCode: payload.districtCode ?? undefined,
      centreCode: payload.centreCode ?? undefined,
    };
    next();
  } catch {
    next(new HttpError(401, "UNAUTHENTICATED", "Session expired or invalid"));
  }
}

// Authorization: may they do this?
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new HttpError(403, "FORBIDDEN", "You are not allowed to do this"));
    }
    next();
  };
}

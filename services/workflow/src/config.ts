import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.WORKFLOW_PORT ?? 4001),
  jwtSecret: required("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "1h",
  demoLoginEnabled: process.env.DEMO_LOGIN_ENABLED === "true",
  demoPassword: process.env.DEMO_PASSWORD ?? "demo-password",
};

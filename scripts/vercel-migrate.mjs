#!/usr/bin/env node
// `prisma migrate deploy` may run only for a Vercel production deployment. Preview deployments do
// not receive the database credentials, and a branch or pull request must never migrate the
// production database. VERCEL_ENV is "production" only for the production environment; it is
// "preview" or "development" otherwise and unset when this runs locally, so this is a no-op there
// (use `npm run db:deploy` when a local database needs the migrations).
import { spawnSync } from "node:child_process";

if (process.env.VERCEL_ENV !== "production") {
  console.log(
    `Skipping prisma migrate deploy: VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"} (production only).`,
  );
  process.exit(0);
}

console.log("VERCEL_ENV=production: applying database migrations.");
const result = spawnSync("prisma", ["migrate", "deploy"], {
  stdio: "inherit",
  // npm puts node_modules/.bin on PATH; Windows needs a shell to run the prisma.cmd shim.
  shell: process.platform === "win32",
});
if (result.error) {
  console.error(`Could not run prisma migrate deploy: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);

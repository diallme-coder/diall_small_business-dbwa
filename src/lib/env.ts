import "server-only";
import { z } from "zod";

// Read lazily so pages that don't need a given service still build without its keys.
const schemas = {
  stripe: z.object({
    STRIPE_SECRET_KEY: z.string().startsWith("sk_"),
    STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_"),
  }),
};

export function env<K extends keyof typeof schemas>(group: K): z.infer<(typeof schemas)[K]> {
  const parsed = schemas[group].safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Missing or invalid environment variables for ${group}: ${missing}`);
  }
  return parsed.data as z.infer<(typeof schemas)[K]>;
}

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

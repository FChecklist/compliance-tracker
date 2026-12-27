// Project: CMPL. 28 Dec 2026. Purpose: one check for the shared scheduler secret used by the /run routes.
// Both sides are hashed first, so the comparison takes the same time whatever was sent. No secret configured = refuse.
import { createHash, timingSafeEqual } from "node:crypto"

export function isCronAuthorized(request: { headers: { get(name: string): string | null } }, secret = process.env.CRON_SECRET): boolean {
  if (!secret) return false
  const digest = (s: string) => createHash("sha256").update(s).digest()
  return timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))
}

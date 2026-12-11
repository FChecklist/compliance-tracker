// S-C2 (11 Dec 2026): value checks on the edge, ported from the PROJEXA PR 507 Next routes, so the production edge path refuses
// the same wrong-type, blank and out-of-range values the Next route does. Source: projexa src/lib/schedule/schedule-task-patch-body.ts
// and src/lib/milestones/milestone-patch-body.ts on branch fix/507-composer-tests. Keep these in step with the Next routes.
// Plain TypeScript, no imports, so the Deno function and the parity test share it.

export const SCHEDULE_PRIORITIES = ["no_priority", "low", "medium", "high", "urgent"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED = ["title", "description", "priority", "statusId", "startDate", "dueDate", "completionPercentage", "milestoneId", "isArchived"] as const;

export type SchedulePatchResult = { ok: true; body: Record<string, unknown> } | { ok: false; error: string };

function realDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function checkSchedulePatchBody(raw: unknown): SchedulePatchResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "Request body must be a JSON object" };
  const body = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    if (!(ALLOWED as readonly string[]).includes(key)) return { ok: false, error: `Unsupported field: ${key}` };
  }
  for (const key of Object.keys(body)) {
    const v = body[key];
    switch (key) {
      case "title": {
        if (typeof v !== "string" || v.trim() === "") return { ok: false, error: "title is required" };
        if (v.trim().length > 200) return { ok: false, error: "title must be 200 characters or fewer" };
        out.title = v.trim(); break;
      }
      case "description": {
        // An empty description is sent as null (the task form clears it that way). Null clears it: it is allowed.
        if (v === null) { out.description = null; break; }
        if (typeof v !== "string") return { ok: false, error: "description must be text" };
        if (v.length > 5000) return { ok: false, error: "description must be 5000 characters or fewer" };
        out.description = v; break;
      }
      case "priority": {
        if (typeof v !== "string" || !(SCHEDULE_PRIORITIES as readonly string[]).includes(v)) return { ok: false, error: "priority is not a known priority" };
        out.priority = v; break;
      }
      case "statusId": case "milestoneId": {
        if (v === null && key === "milestoneId") { out[key] = null; break; }
        if (typeof v !== "string" || v.trim() === "" || v.length > 100) return { ok: false, error: `${key} must be an id` };
        out[key] = v; break;
      }
      case "startDate": case "dueDate": {
        if (v === null || v === "") { out[key] = null; break; }
        if (typeof v !== "string" || !realDate(v)) return { ok: false, error: `${key} must be YYYY-MM-DD` };
        out[key] = v; break;
      }
      case "completionPercentage": {
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100) return { ok: false, error: "completionPercentage must be a whole number from 0 to 100" };
        out.completionPercentage = v; break;
      }
      case "isArchived": {
        if (typeof v !== "boolean") return { ok: false, error: "isArchived must be true or false" };
        out.isArchived = v; break;
      }
    }
  }
  return { ok: true, body: out };
}

export const MILESTONE_STATUSES = ["planned", "in_progress", "completed", "cancelled"] as const;
export const MILESTONE_NAME_MAX = 120;

export type MilestonePatchResult =
  | { ok: true; body: Record<string, string> }
  | { ok: false; error: string };

const MILESTONE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function checkMilestonePatchBody(raw: unknown): MilestonePatchResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "Request body must be a JSON object" };
  const body = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of Object.keys(body)) {
    if (key !== "name" && key !== "targetDate" && key !== "status") return { ok: false, error: `Unsupported field: ${key}` };
  }
  if (body.name !== undefined) {
    if (typeof body.name !== "string") return { ok: false, error: "name must be text" };
    const name = body.name.trim();
    if (name === "") return { ok: false, error: "name is required" };
    if (name.length > MILESTONE_NAME_MAX) return { ok: false, error: `name must be ${MILESTONE_NAME_MAX} characters or fewer` };
    out.name = name;
  }
  if (body.targetDate !== undefined) {
    if (typeof body.targetDate !== "string" || !MILESTONE_DATE_RE.test(body.targetDate)) return { ok: false, error: "targetDate must be YYYY-MM-DD" };
    const d = new Date(`${body.targetDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== body.targetDate) return { ok: false, error: "targetDate is not a real date" };
    out.targetDate = body.targetDate;
  }
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !(MILESTONE_STATUSES as readonly string[]).includes(body.status)) return { ok: false, error: "status is not a known milestone status" };
    out.status = body.status;
  }
  return { ok: true, body: out };
}

export type BodyValueResult = { ok: true; body: unknown } | { ok: false; error: string };

/** The value check for a route and method, or null when the route has none. Only the two PATCH routes that carry a field allowlist. */
export function bodyValueCheckFor(method: string, route: string): ((body: unknown) => BodyValueResult) | null {
  if (method === "PATCH" && route === "/api/schedule/tasks/:id") return checkSchedulePatchBody
  if (method === "PATCH" && route === "/api/milestones/:id") return checkMilestonePatchBody
  return null
}

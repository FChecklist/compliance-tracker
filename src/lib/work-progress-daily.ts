// R-48: pure helpers behind the Work Progress page's "Daily view" card, which
// calls GET /api/construction/progress/daily (route returns
// { projectId, date, entries, photos }). Kept free of React so the rows and
// the request URL are unit-testable.
export type DailyEntry = {
  id: string
  activityId: string
  quantityDone: string | number
  percentComplete: string | number
  remarks: string | null
}
export type DailyActivity = { id: string; name: string; unit: string | null }
export type DailyRow = { id: string; activity: string; quantity: string; percent: string; remarks: string }

export function dailyReportUrl(projectId: string, date: string): string {
  return `/api/construction/progress/daily?projectId=${encodeURIComponent(projectId)}&date=${encodeURIComponent(date)}`
}

export function buildDailyRows(entries: DailyEntry[] | undefined | null, activities: DailyActivity[]): DailyRow[] {
  const byId = new Map(activities.map((a) => [a.id, a]))
  return (entries ?? []).map((e) => {
    const activity = byId.get(e.activityId)
    const qty = String(e.quantityDone)
    return {
      id: e.id,
      activity: activity?.name ?? e.activityId,
      quantity: activity?.unit ? `${qty} ${activity.unit}` : qty,
      percent: `${e.percentComplete}%`,
      remarks: e.remarks ?? "",
    }
  })
}

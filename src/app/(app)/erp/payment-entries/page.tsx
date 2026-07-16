"use client";

export const dynamic = "force-dynamic";

// Review Framework Wave B (2026-07-16): first real UI on top of the Wave 49
// erp_payment_entries schema scaffold -- payment-entry create/submit plus
// an approval inbox, wired to the shared Wave 51 approval-workflow engine
// on submit (see erp-payment-entries-service.ts), mirroring the journal
// entries page's own create/submit pattern
// (src/app/(app)/erp/journal-entries/page.tsx). Deliberately does NOT
// include anything gateway/payment-processing related -- Owner's explicit
// directive is recording + internal approval routing only.
import { useEffect, useState, useCallback } from "react";
import { toast } from "sonner";
import { Loader2, Plus, CheckCircle2, XCircle, RotateCcw, Ban } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type PaymentEntry = {
  id: string;
  paymentType: "receive" | "pay";
  partyType: "customer" | "supplier";
  partyId: string;
  paidAmount: string;
  receivedAmount: string;
  bankAccountId: string | null;
  referenceNo: string | null;
  referenceDate: string | null;
  postingDate: string;
  status: "draft" | "submitted" | "approved" | "rejected" | "cancelled";
  rejectionReason: string | null;
  createdAt: string;
};

type Party = { id: string; customerName?: string; supplierName?: string };
type BankAccount = { id: string; accountName: string; bankName: string | null };

type PendingApprovalStep = {
  id: string;
  workflowInstanceId: string;
  approverRole: string;
  requiredApprovals: number;
  approvalsReceived: number;
  status: string;
  instance: { id: string; entityType: string; entityId: string; createdById: string | null };
};

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-ct-cloud text-ct-muted",
  submitted: "bg-amber-100 text-amber-700",
  approved: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
  cancelled: "bg-gray-200 text-gray-600",
};

export default function ErpPaymentEntriesPage() {
  const [entries, setEntries] = useState<PaymentEntry[]>([]);
  const [customers, setCustomers] = useState<Party[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("__all__");

  const [pending, setPending] = useState<PendingApprovalStep[]>([]);
  const [pendingEntries, setPendingEntries] = useState<Record<string, PaymentEntry>>({});
  const [pendingLoading, setPendingLoading] = useState(true);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const [peOpen, setPeOpen] = useState(false);
  const [paymentType, setPaymentType] = useState<"receive" | "pay">("receive");
  const [partyType, setPartyType] = useState<"customer" | "supplier">("customer");
  const [partyId, setPartyId] = useState("");
  const [amount, setAmount] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [referenceDate, setReferenceDate] = useState("");
  const [postingDate, setPostingDate] = useState(new Date().toISOString().slice(0, 10));
  const [creating, setCreating] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    const qs = statusFilter !== "__all__" ? `?status=${statusFilter}` : "";
    Promise.all([
      fetch(`/api/erp/payment-entries${qs}`),
      fetch("/api/erp/selling/customers"),
      fetch("/api/erp/buying/suppliers"),
      fetch("/api/erp/bank-accounts"),
    ])
      .then(([peRes, custRes, supRes, bankRes]) => Promise.all([peRes.json(), custRes.json(), supRes.json(), bankRes.json()]))
      .then(([peData, custData, supData, bankData]) => {
        setEntries(peData.entries ?? []);
        setCustomers(custData.customers ?? []);
        setSuppliers(supData.suppliers ?? []);
        setBankAccounts(bankData.bankAccounts ?? []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [statusFilter]);

  const loadPending = useCallback(() => {
    setPendingLoading(true);
    fetch("/api/approval-workflows/pending")
      .then((r) => r.json())
      .then(async (d) => {
        const steps: PendingApprovalStep[] = (d.pending ?? []).filter((s: PendingApprovalStep) => s.instance?.entityType === "erp_payment_entry");
        setPending(steps);
        const details = await Promise.all(
          steps.map((s) => fetch(`/api/erp/payment-entries/${s.instance.entityId}`).then((r) => (r.ok ? r.json() : null)).catch(() => null))
        );
        const map: Record<string, PaymentEntry> = {};
        details.forEach((entry, i) => { if (entry) map[steps[i].instance.entityId] = entry; });
        setPendingEntries(map);
        setPendingLoading(false);
      })
      .catch(() => setPendingLoading(false));
  }, []);

  useEffect(load, [load]);
  useEffect(loadPending, [loadPending]);

  const parties = partyType === "customer" ? customers : suppliers;

  const createEntry = async () => {
    setCreating(true);
    const res = await fetch("/api/erp/payment-entries", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentType, partyType, partyId,
        paidAmount: paymentType === "pay" ? Number(amount) || 0 : undefined,
        receivedAmount: paymentType === "receive" ? Number(amount) || 0 : undefined,
        bankAccountId: bankAccountId || undefined,
        referenceNo: referenceNo || undefined,
        referenceDate: referenceDate || undefined,
        postingDate,
      }),
    });
    setCreating(false);
    if (!res.ok) { const d = await res.json().catch(() => ({})); toast.error(d.error ?? "Failed to create payment entry"); return; }
    setPeOpen(false); setPartyId(""); setAmount(""); setBankAccountId(""); setReferenceNo(""); setReferenceDate("");
    toast.success("Payment entry created as draft");
    load();
  };

  const submitEntry = async (id: string) => {
    setActingId(id);
    const res = await fetch(`/api/erp/payment-entries/${id}/submit`, { method: "POST" });
    setActingId(null);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(d.error ?? "Failed to submit"); return; }
    toast.success(d.pendingApproval ? "Sent for approval" : "Confirmed -- no approval workflow configured for this org");
    load();
  };

  const resubmitEntry = async (id: string) => {
    setActingId(id);
    const res = await fetch(`/api/erp/payment-entries/${id}/resubmit`, { method: "POST" });
    setActingId(null);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(d.error ?? "Failed to resubmit"); return; }
    toast.success(d.pendingApproval ? "Resubmitted for approval" : "Confirmed -- no approval workflow configured for this org");
    load();
  };

  const cancelEntry = async (id: string) => {
    setActingId(id);
    const res = await fetch(`/api/erp/payment-entries/${id}/cancel`, { method: "POST" });
    setActingId(null);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(d.error ?? "Failed to cancel"); return; }
    toast.success("Payment entry cancelled");
    load();
  };

  const decide = async (stepId: string, decision: "approved" | "rejected", comment?: string) => {
    setDecidingId(stepId);
    const res = await fetch(`/api/approval-workflows/steps/${stepId}/decide`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, comment }),
    });
    setDecidingId(null);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(d.error ?? "Failed to record decision"); return; }
    toast.success(decision === "approved" ? "Approved" : "Rejected");
    setRejectOpen(null); setRejectReason("");
    loadPending(); load();
  };

  const partyName = (entry: PaymentEntry) => {
    const list = entry.partyType === "customer" ? customers : suppliers;
    const p = list.find((x) => x.id === entry.partyId);
    return p?.customerName ?? p?.supplierName ?? entry.partyId;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-heading text-2xl md:text-3xl text-ct-navy">Payment Entries</h1>
          <p className="text-sm text-ct-muted mt-1">Record receipts &amp; payments and route them through internal approval — VERI ERP AI</p>
        </div>
      </div>

      <Tabs defaultValue="entries">
        <TabsList>
          <TabsTrigger value="entries">Payment Entries</TabsTrigger>
          <TabsTrigger value="approvals">Approval Queue{pending.length > 0 ? ` (${pending.length})` : ""}</TabsTrigger>
        </TabsList>

        <TabsContent value="entries" className="space-y-3">
          <div className="flex items-center justify-between">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All statuses</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="submitted">Submitted (pending approval)</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="rejected">Rejected</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>

            <Dialog open={peOpen} onOpenChange={setPeOpen}>
              <DialogTrigger asChild><Button className="bg-ct-teal hover:bg-ct-teal-hover text-white"><Plus className="w-4 h-4 mr-1" />New Payment Entry</Button></DialogTrigger>
              <DialogContent className="max-w-lg">
                <DialogHeader><DialogTitle>New Payment Entry</DialogTitle><DialogDescription>Recorded as a draft. Submit it to route through your org&apos;s approval workflow (if one is configured) before it&apos;s confirmed. No payment gateway is involved -- this does not move real money.</DialogDescription></DialogHeader>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Type</Label>
                      <Select value={paymentType} onValueChange={(v) => setPaymentType(v as "receive" | "pay")}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="receive">Receive</SelectItem><SelectItem value="pay">Pay</SelectItem></SelectContent>
                      </Select>
                    </div>
                    <div><Label>Party Type</Label>
                      <Select value={partyType} onValueChange={(v) => { setPartyType(v as "customer" | "supplier"); setPartyId(""); }}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="customer">Customer</SelectItem><SelectItem value="supplier">Supplier</SelectItem></SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div><Label>Party</Label>
                    <Select value={partyId} onValueChange={setPartyId}>
                      <SelectTrigger><SelectValue placeholder={`Select ${partyType}`} /></SelectTrigger>
                      <SelectContent>{parties.map((p) => <SelectItem key={p.id} value={p.id}>{p.customerName ?? p.supplierName}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Amount</Label><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
                    <div><Label>Posting Date</Label><Input type="date" value={postingDate} onChange={(e) => setPostingDate(e.target.value)} /></div>
                  </div>
                  <div><Label>Bank Account (optional)</Label>
                    <Select value={bankAccountId || "__none__"} onValueChange={(v) => setBankAccountId(v === "__none__" ? "" : v)}>
                      <SelectTrigger><SelectValue placeholder="No bank account" /></SelectTrigger>
                      <SelectContent><SelectItem value="__none__">No bank account</SelectItem>{bankAccounts.map((b) => <SelectItem key={b.id} value={b.id}>{b.accountName}{b.bankName ? ` — ${b.bankName}` : ""}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Reference No (optional)</Label><Input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} /></div>
                    <div><Label>Reference Date (optional)</Label><Input type="date" value={referenceDate} onChange={(e) => setReferenceDate(e.target.value)} /></div>
                  </div>
                </div>
                <DialogFooter><Button onClick={createEntry} disabled={creating || !partyId || !amount} className="bg-ct-teal hover:bg-ct-teal-hover text-white">{creating && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Save as Draft</Button></DialogFooter>
              </DialogContent>
            </Dialog>
          </div>

          <Card className="rounded-xl shadow-card bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-ct-muted border-b border-ct-border">
                  <th className="p-3 font-medium">Date</th><th className="p-3 font-medium">Type</th><th className="p-3 font-medium">Party</th><th className="p-3 font-medium">Amount</th><th className="p-3 font-medium">Reference</th><th className="p-3 font-medium">Status</th><th className="p-3 font-medium"></th>
                </tr></thead>
                <tbody className="divide-y divide-ct-border">
                  {loading ? <tr><td colSpan={7} className="p-6 text-center text-ct-muted">Loading…</td></tr>
                    : entries.length === 0 ? <tr><td colSpan={7} className="p-6 text-center text-ct-muted">No payment entries yet.</td></tr>
                    : entries.map((e) => (
                      <tr key={e.id} className="hover:bg-ct-row-hover">
                        <td className="p-3">{e.postingDate}</td>
                        <td className="p-3 capitalize">{e.paymentType}</td>
                        <td className="p-3">{partyName(e)}</td>
                        <td className="p-3">{Number(e.paymentType === "pay" ? e.paidAmount : e.receivedAmount).toFixed(2)}</td>
                        <td className="p-3">{e.referenceNo ?? "—"}</td>
                        <td className="p-3">
                          <Badge className={STATUS_COLORS[e.status] ?? ""}>{e.status}</Badge>
                          {e.status === "rejected" && e.rejectionReason && <div className="text-[11px] text-red-600 mt-1 max-w-[200px]">{e.rejectionReason}</div>}
                        </td>
                        <td className="p-3">
                          <div className="flex gap-1">
                            {e.status === "draft" && (
                              <Button size="sm" className="h-7 text-xs bg-ct-teal hover:bg-ct-teal-hover text-white" onClick={() => submitEntry(e.id)} disabled={actingId === e.id}>{actingId === e.id && <Loader2 className="w-3 h-3 mr-1 animate-spin" />}Submit</Button>
                            )}
                            {e.status === "rejected" && (
                              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => resubmitEntry(e.id)} disabled={actingId === e.id}>{actingId === e.id ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <RotateCcw className="w-3 h-3 mr-1" />}Resubmit</Button>
                            )}
                            {(e.status === "draft" || e.status === "rejected") && (
                              <Button size="sm" variant="ghost" className="h-7 text-xs text-ct-muted" onClick={() => cancelEntry(e.id)} disabled={actingId === e.id}><Ban className="w-3 h-3 mr-1" />Cancel</Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="approvals" className="space-y-3">
          <p className="text-sm text-ct-muted">Payment entries currently waiting on your decision as an approver. Approving or rejecting requires a role at or above the workflow step&apos;s configured approver role, and you can never decide on an entry you submitted yourself.</p>
          <Card className="rounded-xl shadow-card bg-white">
            <CardContent className="p-0">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-ct-muted border-b border-ct-border">
                  <th className="p-3 font-medium">Date</th><th className="p-3 font-medium">Type</th><th className="p-3 font-medium">Party</th><th className="p-3 font-medium">Amount</th><th className="p-3 font-medium">Step</th><th className="p-3 font-medium"></th>
                </tr></thead>
                <tbody className="divide-y divide-ct-border">
                  {pendingLoading ? <tr><td colSpan={6} className="p-6 text-center text-ct-muted">Loading…</td></tr>
                    : pending.length === 0 ? <tr><td colSpan={6} className="p-6 text-center text-ct-muted">Nothing waiting on your approval right now.</td></tr>
                    : pending.map((s) => {
                      const entry = pendingEntries[s.instance.entityId];
                      return (
                        <tr key={s.id} className="hover:bg-ct-row-hover">
                          <td className="p-3">{entry?.postingDate ?? "—"}</td>
                          <td className="p-3 capitalize">{entry?.paymentType ?? "—"}</td>
                          <td className="p-3">{entry ? partyName(entry) : "—"}</td>
                          <td className="p-3">{entry ? Number(entry.paymentType === "pay" ? entry.paidAmount : entry.receivedAmount).toFixed(2) : "—"}</td>
                          <td className="p-3">{s.approvalsReceived}/{s.requiredApprovals} · requires {s.approverRole}+</td>
                          <td className="p-3">
                            <div className="flex gap-1">
                              <Button size="sm" className="h-7 text-xs bg-ct-teal hover:bg-ct-teal-hover text-white" onClick={() => decide(s.id, "approved")} disabled={decidingId === s.id}>
                                {decidingId === s.id ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <CheckCircle2 className="w-3 h-3 mr-1" />}Approve
                              </Button>
                              <Dialog open={rejectOpen === s.id} onOpenChange={(open) => setRejectOpen(open ? s.id : null)}>
                                <DialogTrigger asChild><Button size="sm" variant="outline" className="h-7 text-xs text-red-600 border-red-200"><XCircle className="w-3 h-3 mr-1" />Reject</Button></DialogTrigger>
                                <DialogContent>
                                  <DialogHeader><DialogTitle>Reject payment entry</DialogTitle><DialogDescription>Provide a reason -- the maker will see it and can resubmit after addressing it.</DialogDescription></DialogHeader>
                                  <Textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Why is this being rejected?" />
                                  <DialogFooter><Button variant="destructive" onClick={() => decide(s.id, "rejected", rejectReason)} disabled={decidingId === s.id}>{decidingId === s.id && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Confirm Rejection</Button></DialogFooter>
                                </DialogContent>
                              </Dialog>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

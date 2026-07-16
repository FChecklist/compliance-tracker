"use client";

export const dynamic = "force-dynamic";

// VERIDIAN Review Framework Wave B (control/CONTROLLER.yaml
// REVIEW-FRAMEWORK-01, 2026-07-16): crm_leads/crm_opportunities (Wave 41)
// never had a persistent company-level "account" record -- this is that
// page, list+detail shape mirroring /erp/customers (the closest existing
// company-level-record precedent), with real search/filter/pagination since
// a 100-employee/500-project firm's account book runs into the thousands.
import { useEffect, useState, useCallback, useRef } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Building2, Loader2, Plus, Search, ChevronLeft, ChevronRight, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type Account = {
  id: string; name: string; industry: string | null; website: string | null; status: string;
  city: string | null; country: string | null; clientId: string | null; mergedIntoAccountId: string | null;
};

type DuplicateCandidate = { account: Account; score: number };

const STATUS_COLORS: Record<string, string> = {
  prospect: "bg-ct-cloud text-ct-muted",
  active: "bg-green-100 text-green-700",
  inactive: "bg-ct-cloud text-ct-muted",
  churned: "bg-red-100 text-red-700",
};

export default function CrmAccountsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [industry, setIndustry] = useState("");
  const [creating, setCreating] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const duplicateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleSearchChange = (value: string) => {
    setSearch(value);
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      setDebouncedSearch(value);
      setPage(1);
    }, 350);
  };

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (statusFilter !== "all") params.set("status", statusFilter);
    try {
      const res = await fetch(`/api/crm/accounts?${params}`);
      const data = await res.json();
      setAccounts(data.accounts ?? []);
      setTotal(data.total ?? (data.accounts ?? []).length);
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch, statusFilter]);

  useEffect(() => { load(); }, [load]);

  // Wave B dedup check: as the user types a candidate account name, warn
  // before they create a likely duplicate (findDuplicateAccountCandidates).
  useEffect(() => {
    if (duplicateTimer.current) clearTimeout(duplicateTimer.current);
    if (!name.trim()) { setDuplicates([]); return; }
    duplicateTimer.current = setTimeout(async () => {
      setCheckingDuplicates(true);
      try {
        const params = new URLSearchParams({ name: name.trim() });
        if (website.trim()) params.set("website", website.trim());
        const res = await fetch(`/api/crm/accounts/duplicates?${params}`);
        const data = await res.json();
        setDuplicates(data.candidates ?? []);
      } catch {
        setDuplicates([]);
      } finally {
        setCheckingDuplicates(false);
      }
    }, 400);
  }, [name, website]);

  const createAccount = async () => {
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/crm/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, website: website || undefined, industry: industry || undefined }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to create account");
      toast.success("Account created");
      setOpen(false);
      setName(""); setWebsite(""); setIndustry(""); setDuplicates([]);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create account");
    } finally {
      setCreating(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-heading text-ct-navy">CRM Accounts</h1>
          <p className="text-sm text-ct-muted mt-1">Company-level records -- industry, size, address, lifecycle stage, and every contact/lead/opportunity tied to that company.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setName(""); setWebsite(""); setIndustry(""); setDuplicates([]); } }}>
          <DialogTrigger asChild>
            <Button className="bg-ct-saffron hover:bg-ct-saffron-hover text-white shadow-saffron"><Plus className="w-4 h-4 mr-1" />New Account</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>New Account</DialogTitle><DialogDescription>A company-level CRM record.</DialogDescription></DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-ct-muted uppercase">Company Name</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Retail Pvt Ltd" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-ct-muted uppercase">Website (optional)</Label>
                  <Input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="acme.com" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-ct-muted uppercase">Industry (optional)</Label>
                  <Input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="Retail" />
                </div>
              </div>
              {checkingDuplicates && <p className="text-xs text-ct-muted flex items-center gap-1"><Loader2 className="size-3 animate-spin" /> Checking for existing accounts...</p>}
              {duplicates.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1.5">
                  <p className="text-xs font-semibold text-amber-800 flex items-center gap-1"><AlertTriangle className="size-3.5" /> Possible existing account{duplicates.length > 1 ? "s" : ""}</p>
                  {duplicates.map((d) => (
                    <Link key={d.account.id} href={`/crm/accounts/${d.account.id}`} className="block text-xs text-amber-900 hover:underline">
                      {d.account.name} {d.account.website ? `(${d.account.website})` : ""} -- {d.score}% match
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button onClick={createAccount} disabled={creating || !name.trim()} className="bg-ct-saffron hover:bg-ct-saffron-hover text-white">
                {creating ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
                Create Account
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-ct-muted" />
          <Input value={search} onChange={(e) => handleSearchChange(e.target.value)} placeholder="Search accounts..." className="pl-8" />
        </div>
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="prospect">Prospect</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="churned">Churned</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <p className="text-sm text-ct-muted">Loading...</p>
      ) : accounts.length === 0 ? (
        <Card className="rounded-xl shadow-card bg-white"><CardContent className="pt-10 pb-10 text-center space-y-2"><Building2 className="size-10 text-ct-muted mx-auto" /><p className="text-sm text-ct-muted">No accounts yet.</p></CardContent></Card>
      ) : (
        <>
          <div className="rounded-xl border border-ct-border bg-white divide-y divide-ct-border">
            {accounts.map((a) => (
              <div key={a.id} className="px-4 py-3 flex items-center gap-3">
                <Building2 className="size-4 text-ct-saffron shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-ct-navy">{a.name}</p>
                  <p className="text-xs text-ct-muted">
                    {a.industry || "No industry set"}{a.city ? ` · ${a.city}` : ""}{a.country ? `, ${a.country}` : ""}
                    {a.mergedIntoAccountId ? " · Merged" : ""}
                  </p>
                </div>
                <Badge className={`text-xs border-0 ${STATUS_COLORS[a.status] ?? "bg-ct-cloud text-ct-muted"}`}>{a.status}</Badge>
                <Link href={`/crm/accounts/${a.id}`}>
                  <Button size="sm" variant="outline" className="h-8 text-xs">Manage</Button>
                </Link>
              </div>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-ct-muted">
              <span>Page {page} of {totalPages} ({total} accounts)</span>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" className="h-7 px-2" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  <ChevronLeft className="size-3.5" />
                </Button>
                <Button size="sm" variant="outline" className="h-7 px-2" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

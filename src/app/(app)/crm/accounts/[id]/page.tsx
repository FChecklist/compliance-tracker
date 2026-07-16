"use client";

export const dynamic = "force-dynamic";

// VERIDIAN Review Framework Wave B (2026-07-16): account detail page --
// editable company profile, contact roster (add/promote-to-primary), linked
// leads/opportunities, convert-to-client, and the merge workflow, mirroring
// /erp/customers/[id]'s list+detail shape for a company-level record.
import { useEffect, useState, useCallback, use as usePromise } from "react";
import { toast } from "sonner";
import Link from "next/link";
import {
  ArrowLeft, Loader2, Building2, Users, Star, ShieldCheck, ArrowRightCircle,
  GitMerge, Target, UserPlus,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type Contact = {
  id: string; firstName: string; lastName: string | null; title: string | null; email: string | null;
  phone: string | null; role: string | null; isPrimary: boolean; isDecisionMaker: boolean; status: string;
};

type Lead = { id: string; name: string; status: string };
type Opportunity = { id: string; name: string; stage: string; estimatedValue: string | null };

type Account = {
  id: string; name: string; industry: string | null; employeeCountRange: string | null; website: string | null;
  phone: string | null; addressLine1: string | null; city: string | null; state: string | null; country: string | null;
  status: string; clientId: string | null; mergedIntoAccountId: string | null; notes: string | null;
  contacts: Contact[]; leads: Lead[]; opportunities: Opportunity[];
};

const STATUS_COLORS: Record<string, string> = {
  prospect: "bg-ct-cloud text-ct-muted",
  active: "bg-green-100 text-green-700",
  inactive: "bg-ct-cloud text-ct-muted",
  churned: "bg-red-100 text-red-700",
};

export default function AccountDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = usePromise(params);

  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [converting, setConverting] = useState(false);

  const [industry, setIndustry] = useState("");
  const [website, setWebsite] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");

  const [contactOpen, setContactOpen] = useState(false);
  const [contactFirstName, setContactFirstName] = useState("");
  const [contactLastName, setContactLastName] = useState("");
  const [contactTitle, setContactTitle] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactIsPrimary, setContactIsPrimary] = useState(false);
  const [contactIsDecisionMaker, setContactIsDecisionMaker] = useState(false);
  const [creatingContact, setCreatingContact] = useState(false);

  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [merging, setMerging] = useState(false);
  const [otherAccounts, setOtherAccounts] = useState<{ id: string; name: string }[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/crm/accounts/${id}`);
    if (res.ok) {
      const data = await res.json();
      setAccount(data);
      setIndustry(data.industry ?? ""); setWebsite(data.website ?? ""); setPhone(data.phone ?? ""); setNotes(data.notes ?? "");
    }
    setLoading(false);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    fetch("/api/crm/accounts").then((r) => r.json()).then((d) => {
      setOtherAccounts((d.accounts ?? []).filter((a: { id: string }) => a.id !== id));
    }).catch(() => {});
  }, [id]);

  const saveProfile = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/crm/accounts/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ industry: industry || null, website: website || null, phone: phone || null, notes: notes || null }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      toast.success("Account updated");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update account");
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (status: string) => {
    try {
      const res = await fetch(`/api/crm/accounts/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error();
      load();
    } catch {
      toast.error("Failed to update status");
    }
  };

  const convertToClient = async () => {
    setConverting(true);
    try {
      const res = await fetch(`/api/crm/accounts/${id}/convert`, { method: "POST" });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      toast.success("Converted to client");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to convert account");
    } finally {
      setConverting(false);
    }
  };

  const createContact = async () => {
    if (!contactFirstName.trim()) return;
    setCreatingContact(true);
    try {
      const res = await fetch(`/api/crm/accounts/${id}/contacts`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: contactFirstName, lastName: contactLastName || undefined, title: contactTitle || undefined,
          email: contactEmail || undefined, isPrimary: contactIsPrimary, isDecisionMaker: contactIsDecisionMaker,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      toast.success("Contact added");
      setContactOpen(false);
      setContactFirstName(""); setContactLastName(""); setContactTitle(""); setContactEmail(""); setContactIsPrimary(false); setContactIsDecisionMaker(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add contact");
    } finally {
      setCreatingContact(false);
    }
  };

  const makePrimaryContact = async (contactId: string) => {
    try {
      const res = await fetch(`/api/crm/contacts/${contactId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isPrimary: true }),
      });
      if (!res.ok) throw new Error();
      load();
    } catch {
      toast.error("Failed to set primary contact");
    }
  };

  const mergeAccount = async () => {
    if (!mergeTargetId) return;
    setMerging(true);
    try {
      const res = await fetch(`/api/crm/accounts/${id}/merge`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mergedAccountId: mergeTargetId }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      toast.success("Accounts merged");
      setMergeOpen(false);
      setMergeTargetId("");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to merge accounts");
    } finally {
      setMerging(false);
    }
  };

  if (loading) return <p className="text-sm text-ct-muted">Loading...</p>;
  if (!account) return <p className="text-sm text-ct-muted">Account not found.</p>;

  return (
    <div className="space-y-4">
      <div>
        <Link href="/crm/accounts" className="text-xs text-ct-muted hover:text-ct-navy flex items-center gap-1 mb-2">
          <ArrowLeft className="size-3" /> Back to Accounts
        </Link>
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-2xl font-heading text-ct-navy">{account.name}</h1>
          <Badge className={`text-xs border-0 ${STATUS_COLORS[account.status] ?? "bg-ct-cloud text-ct-muted"}`}>{account.status}</Badge>
          {account.mergedIntoAccountId && (
            <Badge variant="outline" className="text-xs">
              Merged into <Link href={`/crm/accounts/${account.mergedIntoAccountId}`} className="underline ml-1">another account</Link>
            </Badge>
          )}
        </div>
      </div>

      {!account.mergedIntoAccountId && (
        <div className="flex items-center gap-2 flex-wrap">
          <Select value={account.status} onValueChange={updateStatus}>
            <SelectTrigger className="w-[140px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="prospect">Prospect</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
              <SelectItem value="churned">Churned</SelectItem>
            </SelectContent>
          </Select>
          {!account.clientId && (
            <Button size="sm" variant="outline" onClick={convertToClient} disabled={converting}>
              {converting ? <Loader2 className="size-3.5 mr-1 animate-spin" /> : <ArrowRightCircle className="size-3.5 mr-1" />}
              Convert to Client
            </Button>
          )}
          <Dialog open={mergeOpen} onOpenChange={setMergeOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline"><GitMerge className="size-3.5 mr-1" /> Merge Duplicate</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Merge a duplicate account into {account.name}</DialogTitle><DialogDescription>The other account's contacts, leads, and opportunities move here; it is marked inactive, not deleted.</DialogDescription></DialogHeader>
              <div className="space-y-1.5 py-2">
                <Label className="text-xs font-semibold text-ct-muted uppercase">Account to merge in</Label>
                <Select value={mergeTargetId} onValueChange={setMergeTargetId}>
                  <SelectTrigger><SelectValue placeholder="Choose an account" /></SelectTrigger>
                  <SelectContent>
                    {otherAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <DialogFooter>
                <Button onClick={mergeAccount} disabled={merging || !mergeTargetId} className="bg-ct-saffron hover:bg-ct-saffron-hover text-white">
                  {merging ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
                  Merge
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview"><Building2 className="size-3.5 mr-1.5" /> Overview</TabsTrigger>
          <TabsTrigger value="contacts"><Users className="size-3.5 mr-1.5" /> Contacts ({account.contacts.length})</TabsTrigger>
          <TabsTrigger value="pipeline"><Target className="size-3.5 mr-1.5" /> Leads &amp; Opportunities</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <Card className="rounded-xl shadow-card bg-white">
            <CardHeader className="pb-2"><CardTitle className="text-base text-ct-navy">Company Profile</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Industry</Label><Input value={industry} onChange={(e) => setIndustry(e.target.value)} /></div>
                <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Website</Label><Input value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
              </div>
              <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Phone</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
              <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Notes</Label><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} /></div>
              <p className="text-xs text-ct-muted">{[account.addressLine1, account.city, account.state, account.country].filter(Boolean).join(", ") || "No address on file"}</p>
              <Button size="sm" onClick={saveProfile} disabled={saving} className="bg-ct-teal hover:bg-ct-teal-hover text-white">
                {saving && <Loader2 className="size-3.5 mr-1 animate-spin" />} Save
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="contacts" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <Dialog open={contactOpen} onOpenChange={setContactOpen}>
              <DialogTrigger asChild><Button size="sm" className="bg-ct-saffron hover:bg-ct-saffron-hover text-white"><UserPlus className="size-3.5 mr-1" /> New Contact</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>New Contact</DialogTitle><DialogDescription>A person at {account.name}.</DialogDescription></DialogHeader>
                <div className="space-y-3 py-2">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">First Name</Label><Input value={contactFirstName} onChange={(e) => setContactFirstName(e.target.value)} /></div>
                    <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Last Name</Label><Input value={contactLastName} onChange={(e) => setContactLastName(e.target.value)} /></div>
                  </div>
                  <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Title</Label><Input value={contactTitle} onChange={(e) => setContactTitle(e.target.value)} placeholder="VP Finance" /></div>
                  <div className="space-y-1.5"><Label className="text-xs font-semibold text-ct-muted uppercase">Email</Label><Input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} /></div>
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-1.5 text-xs text-ct-muted"><input type="checkbox" checked={contactIsPrimary} onChange={(e) => setContactIsPrimary(e.target.checked)} /> Primary contact</label>
                    <label className="flex items-center gap-1.5 text-xs text-ct-muted"><input type="checkbox" checked={contactIsDecisionMaker} onChange={(e) => setContactIsDecisionMaker(e.target.checked)} /> Decision maker</label>
                  </div>
                </div>
                <DialogFooter>
                  <Button onClick={createContact} disabled={creatingContact || !contactFirstName.trim()} className="bg-ct-saffron hover:bg-ct-saffron-hover text-white">
                    {creatingContact ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
                    Add Contact
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>

          {account.contacts.length === 0 ? (
            <Card className="rounded-xl shadow-card bg-white"><CardContent className="pt-10 pb-10 text-center text-sm text-ct-muted">No contacts yet.</CardContent></Card>
          ) : (
            <div className="rounded-xl border border-ct-border bg-white divide-y divide-ct-border">
              {account.contacts.map((c) => (
                <div key={c.id} className="px-4 py-3 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-ct-navy flex items-center gap-1.5">
                      {c.firstName} {c.lastName ?? ""}
                      {c.isPrimary && <Star className="size-3.5 text-ct-saffron fill-ct-saffron" />}
                      {c.isDecisionMaker && <ShieldCheck className="size-3.5 text-ct-teal" />}
                    </p>
                    <p className="text-xs text-ct-muted">{c.title || "No title"}{c.email ? ` · ${c.email}` : ""}{c.role ? ` · ${c.role}` : ""}</p>
                  </div>
                  {!c.isPrimary && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => makePrimaryContact(c.id)}>Make primary</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="pipeline" className="mt-4 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-ct-navy mb-2">Leads</h3>
            {account.leads.length === 0 ? <p className="text-xs text-ct-muted">No leads linked to this account.</p> : (
              <div className="rounded-xl border border-ct-border bg-white divide-y divide-ct-border">
                {account.leads.map((l) => (
                  <div key={l.id} className="px-4 py-2.5 flex items-center justify-between">
                    <span className="text-sm text-ct-navy">{l.name}</span>
                    <Badge variant="outline" className="text-xs">{l.status}</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-ct-navy mb-2">Opportunities</h3>
            {account.opportunities.length === 0 ? <p className="text-xs text-ct-muted">No opportunities linked to this account.</p> : (
              <div className="rounded-xl border border-ct-border bg-white divide-y divide-ct-border">
                {account.opportunities.map((o) => (
                  <div key={o.id} className="px-4 py-2.5 flex items-center justify-between">
                    <span className="text-sm text-ct-navy">{o.name}</span>
                    <div className="flex items-center gap-2">
                      {o.estimatedValue && <span className="text-xs text-ct-muted">{Number(o.estimatedValue).toLocaleString()}</span>}
                      <Badge variant="outline" className="text-xs">{o.stage}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

"use client";

/**
 * Plattform – Übersicht aller Kundenfirmen für den Betreiber:
 * Firma mit Admin-Einladung anlegen, Testphase verlängern, befreien,
 * Registrierung freischalten, Einladung erneut senden; nach Vertragsende
 * Daten exportieren, Löschung aussetzen oder sofort ausführen.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Building2, CalendarPlus, Check, Copy, Download, Loader2, MailCheck, MailWarning, MoreHorizontal, Pause,
  Play, Plus, Search, Send, ShieldCheck, ShieldOff, Trash2, UserCheck,
} from 'lucide-react';
import { Shell } from '@/components/layout/Shell';
import { PayrollYearsCard } from '@/components/platform/PayrollYearsCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/db/provider';
import { useToast } from '@/hooks/use-toast';

interface Company {
  id: string;
  name: string;
  createdAt: string;
  createdVia: string | null;
  isDemo: boolean;
  signupPending: boolean;
  billingExempt: boolean;
  trialEndsAt: string | null;
  admins: { id: string; name: string; email: string; verified: boolean; hasLoggedIn: boolean }[];
  users: number;
  lastLogin: string | null;
  entitlement: {
    state: 'exempt' | 'unverified' | 'trial' | 'active' | 'past_due' | 'expired';
    readOnly: boolean; seatsUsed: number; seatLimit: number | null; periodEnd: string | null;
    interval: 'month' | 'year' | null; cancelAtPeriodEnd: boolean;
  };
  retention: { endedAt: string | null; deleteAfter: string | null; hold: boolean; deletedAt: string | null };
}

const STATE: Record<Company['entitlement']['state'], { label: string; cls: string }> = {
  exempt:     { label: 'Befreit',          cls: 'bg-slate-600 hover:bg-slate-600' },
  unverified: { label: 'E-Mail offen',     cls: 'bg-amber-500 hover:bg-amber-500' },
  trial:      { label: 'Testphase',        cls: 'bg-sky-600 hover:bg-sky-600' },
  active:     { label: 'Kunde',            cls: 'bg-emerald-600 hover:bg-emerald-600' },
  past_due:   { label: 'Zahlung offen',    cls: 'bg-orange-600 hover:bg-orange-600' },
  expired:    { label: 'Nur Lesen',        cls: 'bg-red-600 hover:bg-red-600' },
};
const VIA: Record<string, string> = { signup: 'Registrierung', platform: 'Plattform', demo: 'Demo', legacy: 'Bestand' };

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' }) : '—');
const daysLeft = (iso: string | null) => (iso ? Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000) : null);

async function post<T = any>(body: unknown): Promise<T> {
  const res = await fetch('/api/platform', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error ?? `Fehler ${res.status}`);
  return j.data as T;
}

function InviteLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <p className="text-sm text-amber-900 bg-amber-50 rounded-xl p-3 flex gap-2">
        <MailWarning className="w-4 h-4 shrink-0 mt-0.5" />
        E-Mail-Versand ist nicht eingerichtet. Bitte diesen Einladungslink (7 Tage gültig) sicher an den Administrator weitergeben.
      </p>
      <div className="flex gap-2">
        <Input readOnly value={link} className="font-mono text-xs h-10" onFocus={e => e.target.select()} />
        <Button type="button" variant="outline" className="h-10 gap-2" onClick={async () => {
          await navigator.clipboard.writeText(link); setCopied(true);
        }}>{copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}Kopieren</Button>
      </div>
    </div>
  );
}

function CreateCompanyDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
  const { toast } = useToast();
  const empty = { companyName: '', adminName: '', adminEmail: '', plan: 'trial' as 'trial' | 'exempt', trialDays: '14', withSampleData: false };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ mailed: boolean; link: string | null; error?: string } | null>(null);

  useEffect(() => { if (open) { setF(empty); setResult(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ invite: { mailed: boolean; link: string | null; error?: string } }>({
        action: 'create', ...f, trialDays: Number(f.trialDays),
      });
      onCreated();
      if (r.invite.mailed) {
        toast({ title: 'Firma angelegt', description: `Einladung an ${f.adminEmail} gesendet.` });
        onOpenChange(false);
      } else {
        setResult(r.invite);
      }
    } catch (err: any) {
      toast({ variant: 'destructive', title: 'Nicht angelegt', description: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg rounded-3xl">
        <DialogHeader>
          <DialogTitle className="text-2xl font-black">Neue Kundenfirma</DialogTitle>
          <DialogDescription>Legt die Firma und ihren Administrator an. Der Administrator setzt sein Passwort selbst über den Einladungslink.</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-4">
            {result.link ? <InviteLink link={result.link} /> : <p className="text-sm text-red-700">{result.error}</p>}
            <DialogFooter><Button onClick={() => onOpenChange(false)}>Fertig</Button></DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pc-name">Firmenname</Label>
              <Input id="pc-name" required minLength={2} value={f.companyName} onChange={e => setF({ ...f, companyName: e.target.value })} />
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="pc-admin">Administrator</Label>
                <Input id="pc-admin" required minLength={2} value={f.adminName} onChange={e => setF({ ...f, adminName: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pc-email">E-Mail (Login)</Label>
                <Input id="pc-email" type="email" required value={f.adminEmail} onChange={e => setF({ ...f, adminEmail: e.target.value })} />
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Abrechnung</Label>
                <div className="flex rounded-xl border p-1 gap-1">
                  {(['trial', 'exempt'] as const).map(p => (
                    <button key={p} type="button" onClick={() => setF({ ...f, plan: p })}
                      className={`flex-1 rounded-lg py-1.5 text-sm font-bold ${f.plan === p ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
                      {p === 'trial' ? 'Testphase' : 'Befreit'}
                    </button>
                  ))}
                </div>
              </div>
              {f.plan === 'trial' && (
                <div className="space-y-1.5">
                  <Label htmlFor="pc-days">Testphase (Tage)</Label>
                  <Input id="pc-days" type="number" min={1} max={365} value={f.trialDays} onChange={e => setF({ ...f, trialDays: e.target.value })} />
                </div>
              )}
            </div>
            <label className="flex items-center gap-3 text-sm">
              <Checkbox checked={f.withSampleData} onCheckedChange={v => setF({ ...f, withSampleData: v === true })} />
              Mit Beispieldaten starten
            </label>
            <DialogFooter>
              <Button type="submit" disabled={busy} className="gap-2 font-bold">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Anlegen & einladen
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function PlatformPage() {
  const { userProfile } = useAuth();
  const { toast } = useToast();
  const [rows, setRows] = useState<Company[] | null>(null);
  const [demos, setDemos] = useState(false);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/platform${demos ? '?demos=1' : ''}`);
    const j = await res.json().catch(() => null);
    if (!res.ok) { toast({ variant: 'destructive', title: 'Nicht verfügbar', description: j?.error }); setRows([]); return; }
    setRows(j.data);
  }, [demos, toast]);

  useEffect(() => { if (userProfile?.platformAdmin) load(); }, [load, userProfile?.platformAdmin]);

  const act = async (c: Company, body: Record<string, unknown>, ok: string) => {
    setBusyId(c.id);
    try {
      const r = await post({ ...body, companyId: c.id });
      if (r && typeof r === 'object' && 'link' in r && r.link) setInviteLink(r.link as string);
      else toast({ title: ok, description: c.name });
      await load();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusyId(null);
    }
  };

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!rows) return [];
    if (!term) return rows;
    return rows.filter(c => [c.name, c.id, ...c.admins.map(a => a.email)].some(v => v.toLowerCase().includes(term)));
  }, [rows, q]);

  const kpi = useMemo(() => {
    const r = (rows ?? []).filter(c => !c.isDemo);
    return {
      total: r.length,
      paying: r.filter(c => c.entitlement.state === 'active' || c.entitlement.state === 'past_due').length,
      trial: r.filter(c => c.entitlement.state === 'trial').length,
      pending: r.filter(c => c.entitlement.state === 'unverified').length,
      seats: r.filter(c => c.entitlement.state === 'active').reduce((s, c) => s + (c.entitlement.seatLimit ?? 0), 0),
    };
  }, [rows]);

  if (userProfile && !userProfile.platformAdmin) {
    return (
      <Shell userRole={userProfile.role} userName={userProfile.name}>
        <p className="text-muted-foreground">Diese Seite ist nicht verfügbar.</p>
      </Shell>
    );
  }

  return (
    <Shell userRole={userProfile?.role ?? 'SUPER_ADMIN'} userName={userProfile?.name ?? ''}>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-4xl break-words hyphens-auto font-black tracking-tight text-primary uppercase flex items-center gap-3"><Building2 className="w-9 h-9" />Plattform</h1>
            <p className="text-muted-foreground font-medium mt-1">Alle Kundenfirmen von Hausmeister Pro</p>
          </div>
          <Button className="rounded-xl font-bold gap-2 h-11" onClick={() => setCreating(true)}><Plus className="w-4 h-4" />Neue Kundenfirma</Button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            ['Firmen', kpi.total], ['Zahlende Kunden', kpi.paying], ['In Testphase', kpi.trial],
            ['E-Mail offen', kpi.pending], ['Bezahlte Plätze', kpi.seats],
          ].map(([l, v]) => (
            <Card key={l as string} className="rounded-2xl border-none shadow-md">
              <CardContent className="p-4">
                <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">{l}</p>
                <p className="text-2xl font-black mt-1 tabular-nums">{v}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card className="rounded-3xl border-none shadow-lg overflow-hidden">
          <div className="p-4 border-b flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-3 top-3 w-4 h-4 text-muted-foreground" />
              <Input className="pl-9 h-10 rounded-xl" placeholder="Firma, ID oder E-Mail suchen" value={q} onChange={e => setQ(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Switch checked={demos} onCheckedChange={setDemos} /> Demo-Firmen zeigen
            </label>
          </div>
          {!rows ? (
            <div className="py-20 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-primary" /></div>
          ) : !filtered.length ? (
            <div className="py-16 text-center text-muted-foreground">Keine Firmen gefunden.</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="hidden md:table-header-group">
                  <TableRow>
                    <TableHead>Firma</TableHead>
                    <TableHead>Administrator</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Mitarbeiter</TableHead>
                    <TableHead>Letzte Anmeldung</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map(c => {
                    const e = c.entitlement;
                    const left = daysLeft(c.trialEndsAt);
                    const admin = c.admins[0];
                    return (
                      <TableRow key={c.id} className="relative flex flex-col gap-1 py-3 md:table-row md:py-0">
                        <TableCell className="py-1 md:py-4 pr-12 md:pr-4">
                          <div className="font-bold">{c.name}</div>
                          <div className="text-xs text-muted-foreground font-mono">{c.id}</div>
                          <div className="text-xs text-muted-foreground">seit {fmtDate(c.createdAt)} · {VIA[c.createdVia ?? ''] ?? '—'}</div>
                        </TableCell>
                        <TableCell className="py-1 md:py-4">
                          {admin ? (
                            <>
                              <div className="font-medium">{admin.name}</div>
                              <div className="text-xs text-muted-foreground flex items-center gap-1">
                                {admin.verified ? <MailCheck className="w-3 h-3 text-emerald-600" /> : <MailWarning className="w-3 h-3 text-amber-600" />}
                                {admin.email}
                              </div>
                              {!admin.hasLoggedIn && <div className="text-[11px] text-amber-700">noch nie angemeldet</div>}
                            </>
                          ) : '—'}
                        </TableCell>
                        <TableCell className="py-1 md:py-4">
                          <Badge className={STATE[e.state].cls}>{STATE[e.state].label}</Badge>
                          <div className="text-xs text-muted-foreground mt-1">
                            {e.state === 'trial' && left != null && `noch ${left} ${left === 1 ? 'Tag' : 'Tage'}`}
                            {(e.state === 'active' || e.state === 'past_due') && `${e.interval === 'year' ? 'jährlich' : 'monatlich'} · ${e.seatLimit} Plätze${e.periodEnd ? ` · bis ${fmtDate(e.periodEnd)}` : ''}`}
                            {e.state === 'expired' && (c.trialEndsAt ? `Test endete ${fmtDate(c.trialEndsAt)}` : '')}
                            {e.cancelAtPeriodEnd && ' · gekündigt'}
                          </div>
                          {c.retention.deletedAt ? (
                            <div className="text-xs font-bold text-red-700 mt-1">Daten gelöscht am {fmtDate(c.retention.deletedAt)}</div>
                          ) : c.retention.deleteAfter && (
                            <div className={`text-xs font-bold mt-1 ${c.retention.hold ? 'text-slate-600' : 'text-red-700'}`}>
                              {c.retention.hold ? 'Löschung ausgesetzt' : `Löschung am ${fmtDate(c.retention.deleteAfter)}`}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="py-1 md:py-4 md:text-right tabular-nums"><span className="md:hidden text-xs text-muted-foreground">Mitarbeiter: </span>
                          {e.seatsUsed}{e.seatLimit != null && e.state !== 'exempt' ? ` / ${e.seatLimit}` : ''}
                          <div className="text-xs text-muted-foreground">{c.users} Konten</div>
                        </TableCell>
                        <TableCell className="py-1 md:py-4 text-sm"><span className="md:hidden text-xs text-muted-foreground">Letzte Anmeldung: </span>{c.lastLogin ? fmtDate(c.lastLogin) : <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="absolute right-2 top-2 p-0 md:static md:p-4">
                          {!c.isDemo && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label={`Aktionen für ${c.name}`} disabled={busyId === c.id}>
                                  {busyId === c.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <MoreHorizontal className="w-4 h-4" />}
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-60">
                                {c.signupPending && (
                                  <DropdownMenuItem onClick={() => act(c, { action: 'activate' }, 'Freigeschaltet – Testphase läuft')}>
                                    <UserCheck className="w-4 h-4 mr-2" />Ohne E-Mail-Bestätigung freischalten
                                  </DropdownMenuItem>
                                )}
                                {[7, 14, 30].map(d => (
                                  <DropdownMenuItem key={d} onClick={() => act(c, { action: 'extend_trial', days: d }, `Testphase um ${d} Tage verlängert`)}>
                                    <CalendarPlus className="w-4 h-4 mr-2" />Testphase +{d} Tage
                                  </DropdownMenuItem>
                                ))}
                                <DropdownMenuSeparator />
                                {c.billingExempt ? (
                                  <DropdownMenuItem onClick={() => act(c, { action: 'set_exempt', exempt: false }, 'Befreiung aufgehoben')}>
                                    <ShieldOff className="w-4 h-4 mr-2" />Befreiung aufheben
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem onClick={() => window.confirm(`${c.name} dauerhaft von der Abrechnung befreien?`) && act(c, { action: 'set_exempt', exempt: true }, 'Von der Abrechnung befreit')}>
                                    <ShieldCheck className="w-4 h-4 mr-2" />Von Abrechnung befreien
                                  </DropdownMenuItem>
                                )}
                                {admin && !admin.hasLoggedIn && (
                                  <DropdownMenuItem onClick={() => act(c, { action: 'resend_invite' }, 'Einladung erneut gesendet')}>
                                    <Send className="w-4 h-4 mr-2" />Einladung erneut senden
                                  </DropdownMenuItem>
                                )}
                                {!c.retention.deletedAt && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild>
                                      <a href={`/api/platform/export?companyId=${encodeURIComponent(c.id)}`} download>
                                        <Download className="w-4 h-4 mr-2" />Datenexport (ZIP)
                                      </a>
                                    </DropdownMenuItem>
                                    {c.retention.deleteAfter && (c.retention.hold ? (
                                      <DropdownMenuItem onClick={() => act(c, { action: 'deletion_hold', hold: false }, 'Löschung wird fortgesetzt')}>
                                        <Play className="w-4 h-4 mr-2" />Löschung fortsetzen
                                      </DropdownMenuItem>
                                    ) : (
                                      <DropdownMenuItem onClick={() => act(c, { action: 'deletion_hold', hold: true }, 'Löschung ausgesetzt')}>
                                        <Pause className="w-4 h-4 mr-2" />Löschung aussetzen
                                      </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuItem
                                      className="text-red-700 focus:text-red-700"
                                      onClick={() => {
                                        const typed = window.prompt(
                                          `Alle Daten von ${c.name} endgültig löschen?\n\nMitarbeiter, Objekte, Zeiten, Abrechnungen, Fotos – nicht wiederherstellbar. ` +
                                          `Rechnungen und Zahlungen bleiben erhalten.\n\nZur Bestätigung die Firmen-ID eingeben: ${c.id}`,
                                        );
                                        if (typed != null) act(c, { action: 'purge', confirm: typed.trim() }, 'Firmendaten gelöscht');
                                      }}
                                    >
                                      <Trash2 className="w-4 h-4 mr-2" />Firmendaten löschen …
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        {userProfile?.platformAdmin && <PayrollYearsCard />}

        <p className="text-xs text-muted-foreground flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Unbestätigte Registrierungen werden nach 7 Tagen automatisch gelöscht, Firmendaten nach Vertragsende nach Ablauf der Aufbewahrungsfrist
          (Hinweis-Mails 30 und 7 Tage vorher). Alle Aktionen werden im Protokoll der jeweiligen Firma vermerkt.
        </p>
      </div>

      <CreateCompanyDialog open={creating} onOpenChange={setCreating} onCreated={load} />
      <Dialog open={!!inviteLink} onOpenChange={o => !o && setInviteLink(null)}>
        <DialogContent className="sm:max-w-lg rounded-3xl">
          <DialogHeader><DialogTitle>Einladungslink</DialogTitle></DialogHeader>
          {inviteLink && <InviteLink link={inviteLink} />}
        </DialogContent>
      </Dialog>
    </Shell>
  );
}

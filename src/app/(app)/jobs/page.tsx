'use client';
import Link from 'next/link';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Shell } from '@/components/layout/Shell';
import {
  Card, CardHeader, CardTitle, CardContent
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle
} from '@/components/ui/alert-dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from '@/components/ui/select';
import {
  Tabs, TabsContent, TabsList, TabsTrigger
} from '@/components/ui/tabs';
import {
  MapPin, Upload, Loader2, FileSpreadsheet,
  Trash2, Search, CheckCircle2,
  Table as TableIcon, CalendarDays, Info, Clock, Navigation,
  Plus, Pencil, Snowflake, 
} from 'lucide-react';
import { parseExcelDirect, type ParseReport } from '@/ai/flows/parse-excel-direct';
import { GERMAN_MONTHS } from '@/ai/flows/parse-excel-plan-shared';
import { useToast } from '@/hooks/use-toast';
import * as XLSX from 'xlsx';
import { askPlanYear, detectPlanYear } from '@/lib/masterplan-year';
import { UserRole, JobSite } from '@/lib/types';
import { CUSTOM_CATEGORY, isCustomService, newServiceCode, serviceLabel, type CatalogItem } from '@/lib/services';
import { refreshServiceCatalog, useServiceCatalog } from '@/hooks/use-service-catalog';
import { ServiceIcon, serviceColorClass } from '@/components/services/service-style';
import { useAuth } from '@/db/provider';
import { useQuery } from '@/db/use-query';

// ─── Konstanten ──────────────────────────────────────────────────────────────

// Short month labels for table header
const MONTH_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

// ─── Form Types ──────────────────────────────────────────────────────────────

interface ServiceForm {
  isActive: boolean;
  frequency: string;
  months: string[];
  /** Name of a company-defined service (codes starting with "custom_"). */
  label?: string;
}

interface SiteForm {
  id: string;
  city: string;
  address: string;
  postalCode: string;
  region: string;
  latitude: string;
  longitude: string;
  distanceFromHQ: string;
  estimatedTravelTimeMinutesFromHQ: string;
  isRemote: boolean;
  services: Record<string, ServiceForm>;
  winterEnabled: boolean;
  winterAreas: string;
  winterNotes: string;
}

const EMPTY_SERVICE: ServiceForm = { isActive: false, frequency: '', months: [] };

const emptyForm = (): SiteForm => ({
  id: '',
  city: '',
  address: '',
  postalCode: '',
  region: 'LR-39',
  latitude: '',
  longitude: '',
  distanceFromHQ: '0',
  estimatedTravelTimeMinutesFromHQ: '0',
  isRemote: false,
  services: {},
  winterEnabled: false,
  winterAreas: 'Gehweg, Hauseingang',
  winterNotes: '',
});

function siteToForm(site: any): SiteForm {
  const services: Record<string, ServiceForm> = {};
  Object.entries(site.services || {}).forEach(([k, v]: [string, any]) => {
    services[k] = {
      isActive: v.isActive || false,
      frequency: v.frequency || '',
      months: v.months || [],
      ...(isCustomService(k) ? { label: v.label || serviceLabel(k) } : {}),
    };
  });
  return {
    id: site.id || '',
    city: site.city || '',
    address: site.address || '',
    // Read snake_case from DB (postal_code) with camelCase fallback
    postalCode: site.postal_code ?? site.postalCode ?? '',
    region: site.route_code ?? site.routeCode ?? site.region ?? 'LR-39',
    // DB stores lat/lng directly (not nested in location)
    latitude:  site.lat  != null ? String(site.lat)  : (site.location?.lat  != null ? String(site.location.lat)  : ''),
    longitude: site.lng  != null ? String(site.lng)  : (site.location?.lng  != null ? String(site.location.lng)  : ''),
    distanceFromHQ: String(site.distance_from_hq ?? site.distanceFromHQ ?? 0),
    estimatedTravelTimeMinutesFromHQ: String(
      site.estimated_travel_time_minutes_from_hq ?? site.travel_time_from_hq ?? site.estimatedTravelTimeMinutesFromHQ ?? 0
    ),
    isRemote: site.is_remote ?? site.isRemote ?? false,
    services,
    winterEnabled: site.winter_service_enabled ?? false,
    winterAreas: (site.winter_areas ?? []).join(', ') || 'Gehweg, Hauseingang',
    winterNotes: site.winter_notes ?? '',
  };
}

function formToSiteData(form: SiteForm): any {
  const lat = parseFloat(form.latitude);
  const lng = parseFloat(form.longitude);
  const hasCoordinates = Number.isFinite(lat) && Number.isFinite(lng);
  const services: Record<string, any> = {};
  Object.entries(form.services).forEach(([k, v]) => {
    // Services named on this site are kept even while switched off, so their name is not lost.
    if (v.isActive || v.label) {
      services[k] = {
        isActive: v.isActive,
        frequency: v.frequency || null,
        months: v.months,
        ...(v.label ? { label: v.label } : {}),
      };
    }
  });
  // Return ONLY valid snake_case DB column names to avoid "column does not exist" errors
  return {
    id:           form.id.trim(),
    name:         form.city,
    city:         form.city,
    address:      form.address,
    postal_code:  form.postalCode || null,
    region:       form.region,
    route_code:   form.region,
    is_remote:    form.isRemote,
    distance_from_hq: parseFloat(form.distanceFromHQ) || 0,
    travel_time_from_hq: parseFloat(form.estimatedTravelTimeMinutesFromHQ) || 0,
    estimated_travel_time_minutes_from_hq: parseFloat(form.estimatedTravelTimeMinutesFromHQ) || 0,
    services,
    winter_service_enabled: form.winterEnabled,
    winter_areas: form.winterAreas.split(',').map(a => a.trim()).filter(Boolean).slice(0, 20),
    winter_notes: form.winterNotes.trim() || null,
    ...(hasCoordinates ? { lat, lng } : {}),
  };
}

// ─── Monthly Catalog ──────────────────────────────────────────────────────────

function MonthlyCatalog({ services }: { services: any }) {
  const { item, label } = useServiceCatalog();
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-2">
        {GERMAN_MONTHS.map(month => {
          const activeServices = Object.entries(services || {}).filter(([_, details]: [any, any]) =>
            details.isActive && details.months?.some((m: string) => m.trim().toLowerCase() === month.trim().toLowerCase())
          );
          return (
            <div key={month} className={`p-4 rounded-2xl border transition-all ${activeServices.length > 0 ? 'bg-white shadow-sm border-primary/10' : 'bg-gray-50/50 border-transparent opacity-50'}`}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-black uppercase tracking-wider text-primary">{month.trim()}</span>
                <Badge variant="outline" className="text-[9px] font-black uppercase">{activeServices.length} Leistungen</Badge>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeServices.length > 0 ? activeServices.map(([code]) => (
                  <div key={code} className={`flex items-center gap-1.5 px-3 py-1 rounded-full border text-[9px] font-black ${serviceColorClass(item(code)?.color)}`}>
                    <ServiceIcon code={code} />
                    {label(code, services)}
                  </div>
                )) : (
                  <span className="text-[10px] italic text-muted-foreground/50 font-medium">Keine Arbeiten geplant</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Site Card ────────────────────────────────────────────────────────────────

function SiteCard({ site, onView, onEdit, onDelete }: {
  site: any;
  onView: (site: any) => void;
  onEdit: (site: any) => void;
  onDelete: (site: any) => void;
}) {
  const { item, label } = useServiceCatalog();
  const services = Object.entries(site.services || {}).filter(([, s]: [any, any]) => s.isActive);

  return (
    <Card className="border border-gray-100 shadow-sm bg-white hover:shadow-md transition-all rounded-2xl overflow-hidden group relative">
      <div className={`h-1.5 w-full ${(site.routeCode || site.region) === 'LR-39' ? 'bg-blue-600' : 'bg-blue-400'}`} />

      {/* Edit / Delete buttons - visible on hover */}
      <div className="absolute top-4 right-3 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity z-10">
        <button
          onClick={(e) => { e.stopPropagation(); onEdit(site); }}
          className="p-1.5 rounded-lg bg-white border border-gray-200 shadow-sm hover:bg-primary hover:text-white hover:border-primary transition-all"
        >
          <Pencil className="w-3 h-3" />
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onDelete(site); }}
          className="p-1.5 rounded-lg bg-white border border-gray-200 shadow-sm hover:bg-red-500 hover:text-white hover:border-red-500 transition-all"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>

      <div onClick={() => onView(site)} className="cursor-pointer">
        <CardHeader className="p-4 pb-2">
          <div className="flex justify-between items-start">
            <div className="flex gap-3">
              <div className="w-10 h-10 rounded-xl bg-primary/5 flex items-center justify-center text-[10px] font-black text-primary border border-primary/10">#{site.id}</div>
              <div className="min-w-0">
                <CardTitle className="text-sm font-black truncate">{site.city}</CardTitle>
                <p className="text-[10px] text-muted-foreground font-medium truncate">{site.address}</p>
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-[9px] text-primary/70 font-bold flex items-center bg-primary/5 px-1.5 py-0.5 rounded-sm">
                    <Navigation className="w-2.5 h-2.5 mr-1" /> {site.distanceFromHQ || 0} km
                  </span>
                  <span className="text-[9px] text-primary/70 font-bold flex items-center bg-primary/5 px-1.5 py-0.5 rounded-sm">
                    <Clock className="w-2.5 h-2.5 mr-1" /> {site.estimatedTravelTimeMinutesFromHQ || 0} Min.
                  </span>
                  {site.isRemote && (
                    <span className="text-[9px] text-amber-700 font-bold flex items-center bg-amber-100 px-1.5 py-0.5 rounded-sm">
                      +1 Std. Zuschlag
                    </span>
                  )}
                </div>
              </div>
            </div>
                    <Badge variant="outline" className="text-[8px] font-black border-primary/20 mr-12">{site.routeCode || site.region}</Badge>
          </div>
        </CardHeader>
        <CardContent className="p-4 pt-0 space-y-3">
          <div className="flex flex-wrap gap-1 mt-2">
            {services.slice(0, 4).map(([code, details]: [any, any]) => (
              <div key={code} title={label(code, site.services)} className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[8px] font-black ${serviceColorClass(item(code)?.color)}`}>
                <ServiceIcon code={code} />
                {details.frequency || 'Aktiv'}
              </div>
            ))}
            {services.length > 4 && (
              <Badge variant="outline" className="text-[8px] font-bold">+{services.length - 4}</Badge>
            )}
          </div>
        </CardContent>
      </div>
    </Card>
  );
}

// ─── Site Detail Dialog ───────────────────────────────────────────────────────

function SiteDetailDialog({ site, open, onClose, onEdit, onDelete }: {
  site: any;
  open: boolean;
  onClose: () => void;
  onEdit: (site: any) => void;
  onDelete: (site: any) => void;
}) {
  const { item, label } = useServiceCatalog();
  if (!site) return null;
  const services = Object.entries(site.services || {}).filter(([, s]: [any, any]) => s.isActive);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby="site-details-description" className="sm:max-w-4xl rounded-[2.5rem] p-0 overflow-hidden border-none shadow-2xl">
        <div className="bg-primary p-10 text-white">
          <div className="flex justify-between items-start mb-4">
            <Badge className="bg-white/20 text-white border-none font-black text-xs px-4">{site.routeCode || site.region}</Badge>
            <div className="flex items-center gap-2">
              <span className="font-mono text-white/50 text-xs">OBJ-ID: {site.id}</span>
              <button
                onClick={() => { onClose(); setTimeout(() => onEdit(site), 100); }}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition-colors text-white"
                title="Bearbeiten"
              >
                <Pencil className="w-4 h-4" />
              </button>
              <button
                onClick={() => { onClose(); setTimeout(() => onDelete(site), 100); }}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-red-500/80 transition-colors text-white"
                title="Löschen"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
          <DialogTitle className="text-3xl font-black uppercase tracking-tight">{site.city}</DialogTitle>
          <DialogDescription id="site-details-description" className="sr-only">{site.address} — Objekt-ID: {site.id}</DialogDescription>
          <div className="flex flex-wrap gap-4 mt-2">
            <p className="text-white/70 flex items-center gap-1.5 font-medium text-sm"><MapPin className="w-4 h-4" /> {site.address}</p>
            <div className="flex items-center gap-3 text-white/90 text-xs font-bold bg-black/10 px-3 py-1 rounded-full">
              <span className="flex items-center gap-1"><Navigation className="w-3.5 h-3.5" /> {site.distanceFromHQ || 0} km</span>
              <span className="w-1 h-1 rounded-full bg-white/30" />
              <span className="flex items-center gap-1"><Clock className="w-3.5 h-3.5" /> {site.estimatedTravelTimeMinutesFromHQ || 0} Min. Fahrtzeit</span>
              {site.isRemote && (
                <>
                  <span className="w-1 h-1 rounded-full bg-white/30" />
                  <span className="flex items-center gap-1 text-amber-300"><Clock className="w-3.5 h-3.5" /> +1 Std. (&gt;95km)</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="bg-gray-50/50">
          <Tabs defaultValue="catalog" className="w-full">
            <TabsList className="w-full bg-white/50 border-b rounded-none h-14 p-0">
              <TabsTrigger value="catalog" className="flex-1 h-full rounded-none font-black text-xs uppercase tracking-widest data-[state=active]:bg-white data-[state=active]:text-primary border-r">
                <CalendarDays className="w-4 h-4 mr-2" /> Monats-Katalog
              </TabsTrigger>
              <TabsTrigger value="services" className="flex-1 h-full rounded-none font-black text-xs uppercase tracking-widest data-[state=active]:bg-white data-[state=active]:text-primary">
                <Info className="w-4 h-4 mr-2" /> Leistungs-Details
              </TabsTrigger>
            </TabsList>

            <div className="p-8 max-h-[60vh] overflow-y-auto">
              <TabsContent value="catalog" className="mt-0">
                <MonthlyCatalog services={site.services} />
              </TabsContent>

              <TabsContent value="services" className="mt-0">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {services.map(([code, details]: [any, any]) => (
                    <Card key={code} className="p-5 border-none shadow-sm rounded-2xl bg-white group hover:shadow-md transition-all">
                      <div className="flex justify-between items-start mb-3">
                        <div className="flex items-center gap-2">
                          <div className={`p-2 rounded-xl ${serviceColorClass(item(code)?.color)}`}>
                            <ServiceIcon code={code} />
                          </div>
                          <div>
                            <p className="text-[10px] font-black uppercase text-muted-foreground">{item(code)?.category}</p>
                            <p className="text-xs font-black uppercase text-foreground">{label(code, site.services)}</p>
                          </div>
                        </div>
                        {details.annualCount && (
                          <Badge variant="secondary" className="font-black text-[9px] bg-primary/5 text-primary border-none">
                            {details.annualCount}x / Jahr
                          </Badge>
                        )}
                      </div>
                      {details.frequency && (
                        <p className="text-[10px] font-bold text-muted-foreground mb-2 flex items-center gap-1">
                          <TableIcon className="w-3 h-3" /> Frequenz: {details.frequency}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-1 mt-2">
                        {details.months?.map((m: string) => (
                          <Badge key={m} variant="outline" className="text-[8px] font-bold bg-green-50 border-green-200 text-green-700">
                            {m}
                          </Badge>
                        ))}
                      </div>
                    </Card>
                  ))}
                </div>
              </TabsContent>
            </div>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Add / Edit Site Dialog ───────────────────────────────────────────────────

function AddEditSiteDialog({ open, site, nextId, availableRegions, onSave, onClose, isSaving }: {
  open: boolean;
  site: any | null;
  nextId: string;
  availableRegions: string[];
  onSave: (data: any) => void;
  onClose: () => void;
  isSaving: boolean;
}) {
  const [form, setForm] = useState<SiteForm>(emptyForm());
  const [newRegionInput, setNewRegionInput] = useState('');
  const [showNewRegion, setShowNewRegion] = useState(false);
  const [calculatingDistance, setCalculatingDistance] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      const base = site ? siteToForm(site) : { ...emptyForm(), id: nextId };
      setForm(base);
      setShowNewRegion(false);
      setNewRegionInput('');
    }
  }, [site, open, nextId]);

  const set = (field: string, value: any) => setForm(f => ({ ...f, [field]: value }));

  const handleCalculateDistance = async () => {
    try {
      setCalculatingDistance(true);
      // Server-side: uses this company's headquarters and remote-site rule (Einstellungen).
      const res = await fetch('/api/geo/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: form.address,
          city: form.city,
          postalCode: form.postalCode,
          lat: parseFloat(form.latitude),
          lng: parseFloat(form.longitude),
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result?.error || 'Die Distanz konnte nicht berechnet werden.');

      set('latitude', String(result.lat));
      set('longitude', String(result.lng));

      if (result.hqMissing) {
        toast({
          title: 'Firmensitz fehlt',
          description: 'Koordinaten gespeichert. Für Fahrzeiten bitte den Firmensitz unter Einstellungen bestimmen.',
        });
        return;
      }
      if (result.distanceKm == null) throw new Error('Routenberechnung fehlgeschlagen.');

      set('distanceFromHQ', String(result.distanceKm));
      set('estimatedTravelTimeMinutesFromHQ', String(result.travelMinutes));
      set('isRemote', Boolean(result.isRemote));

      toast({
        title: 'Berechnung erfolgreich',
        description: `Distanz: ${result.distanceKm} km, Fahrtzeit: ${result.travelMinutes} Min.${result.isRemote ? ' (Fernobjekt)' : ''}`,
      });
    } catch (e: any) {
      toast({
        title: 'Fehler bei der Berechnung',
        description: e.message || 'Die Distanz konnte nicht berechnet werden.',
        variant: 'destructive',
      });
    } finally {
      setCalculatingDistance(false);
    }
  };

  const setSvc = (key: string, field: string, value: any) =>
    setForm(f => ({ ...f, services: { ...f.services, [key]: { ...(f.services[key] ?? EMPTY_SERVICE), [field]: value } } }));

  const toggleMonth = (key: string, month: string) => {
    setForm(f => {
      const months = f.services[key].months;
      const matched = months.find(m => m.trim().toLowerCase() === month.trim().toLowerCase());
      const newMonths = matched ? months.filter(m => m.trim().toLowerCase() !== month.trim().toLowerCase()) : [...months, month];
      return { ...f, services: { ...f.services, [key]: { ...f.services[key], months: newMonths } } };
    });
  };

  const isMonthActive = (key: string, month: string) =>
    form.services[key]?.months.some(m => m.trim().toLowerCase() === month.trim().toLowerCase());

  const canSave = form.id.trim() && form.city.trim();

  const { items: catalog } = useServiceCatalog();
  const [newServiceLabel, setNewServiceLabel] = useState('');
  // Katalog der Firma; Ausgeblendetes nur, wenn es hier schon verwendet wird.
  const offered = catalog.filter(i => !i.hidden || form.services[i.code]?.isActive);
  const serviceRows: CatalogItem[] = [
    ...offered,
    // Gerade ergänzt (oder früher am Objekt angelegt und abgeschaltet): noch nicht im Katalog.
    ...Object.entries(form.services)
      .filter(([code, svc]) => (svc.isActive || svc.label) && !catalog.some(i => i.code === code))
      .map(([code, svc]): CatalogItem => ({
        code, label: svc.label || serviceLabel(code), category: CUSTOM_CATEGORY, color: 'violet', hidden: false, standard: false, fromSite: true,
      })),
  ];

  const addCustomService = () => {
    const name = newServiceLabel.trim().slice(0, 60);
    if (!name) return;
    // Gibt es die Leistung schon (auch ausgeblendet), wird sie nur eingeschaltet.
    const existing = [...catalog, ...serviceRows].find(i => i.label.toLowerCase() === name.toLowerCase());
    if (existing) setSvc(existing.code, 'isActive', true);
    else {
      const code = newServiceCode(name, new Set([...catalog.map(i => i.code), ...Object.keys(form.services)]));
      setForm(f => ({ ...f, services: { ...f.services, [code]: { isActive: true, frequency: '', months: [], label: name } } }));
    }
    setNewServiceLabel('');
  };

  const removeCustomService = (code: string) =>
    setForm(f => {
      const services = { ...f.services };
      delete services[code];
      return { ...f, services };
    });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby="job-form-description" className="sm:max-w-5xl rounded-[2rem] border-none shadow-2xl p-0 overflow-hidden max-h-[95vh] flex flex-col">
        {/* Header */}
        <div className="bg-primary p-8 text-white shrink-0">
          <DialogTitle className="text-2xl font-black uppercase">
            {site ? 'Liegenschaft bearbeiten' : 'Neue Liegenschaft anlegen'}
          </DialogTitle>
          <DialogDescription id="job-form-description" className="text-white/60 text-sm font-medium mt-1">
            {site ? `Objekt-ID: ${site.id}` : 'Manuelle Erfassung einer neuen Liegenschaft'}
          </DialogDescription>
        </div>

        {/* Tabs */}
        <div className="flex-1 overflow-y-auto min-h-0">
          <Tabs defaultValue="info" className="w-full h-full flex flex-col">
            <TabsList className="w-full bg-white border-b rounded-none h-14 p-0 shrink-0 sticky top-0 z-10">
              <TabsTrigger value="info" className="flex-1 h-full rounded-none font-black text-xs uppercase tracking-widest data-[state=active]:bg-primary/5 data-[state=active]:text-primary border-r">
                Grunddaten
              </TabsTrigger>
              <TabsTrigger value="services" className="flex-1 h-full rounded-none font-black text-xs uppercase tracking-widest data-[state=active]:bg-primary/5 data-[state=active]:text-primary">
                Leistungen &amp; Monate
              </TabsTrigger>
            </TabsList>

            {/* Tab: Basic Info */}
            <TabsContent value="info" className="p-8 mt-0">
              <div className="grid grid-cols-2 gap-5">
                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Objekt-ID *</Label>
                  <div className="relative">
                    <Input
                      value={form.id}
                      onChange={e => set('id', e.target.value)}
                      disabled={!!site}
                      placeholder="z.B. 0001"
                      className="rounded-xl font-bold pr-20"
                    />
                    {!site && (
                      <button
                        type="button"
                        onClick={() => set('id', nextId)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[9px] font-black uppercase text-primary bg-primary/10 hover:bg-primary/20 px-2 py-1 rounded-lg transition-colors"
                      >
                        Auto
                      </button>
                    )}
                  </div>
                  {site
                    ? <p className="text-[9px] text-muted-foreground font-medium">ID kann nach dem Erstellen nicht geändert werden.</p>
                    : <p className="text-[9px] text-primary/50 font-medium">Nächste verfügbare ID: <strong>{nextId}</strong></p>
                  }
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Region</Label>
                  {showNewRegion ? (
                    <div className="flex gap-2">
                      <Input
                        value={newRegionInput}
                        onChange={e => setNewRegionInput(e.target.value.toUpperCase())}
                        placeholder="z.B. LR-40"
                        className="rounded-xl font-bold flex-1"
                        autoFocus
                      />
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          if (newRegionInput.trim()) {
                            set('region', newRegionInput.trim());
                          }
                          setShowNewRegion(false);
                          setNewRegionInput('');
                        }}
                        className="rounded-xl font-black shrink-0"
                        disabled={!newRegionInput.trim()}
                      >
                        OK
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => { setShowNewRegion(false); setNewRegionInput(''); }}
                        className="rounded-xl font-black shrink-0"
                      >
                        ✕
                      </Button>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <Select value={form.region} onValueChange={v => set('region', v)}>
                        <SelectTrigger className="rounded-xl font-bold flex-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {availableRegions.map(r => (
                            <SelectItem key={r} value={r}>{r}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setShowNewRegion(true)}
                        className="rounded-xl font-black shrink-0 border-primary/30 text-primary"
                        title="Neue Region hinzufügen"
                      >
                        <Plus className="w-4 h-4" />
                      </Button>
                    </div>
                  )}
                  {form.region && !showNewRegion && (
                    <p className="text-[9px] text-primary/50 font-medium">Aktuelle Region: <strong>{form.region}</strong></p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Stadt *</Label>
                  <Input value={form.city} onChange={e => set('city', e.target.value)} placeholder="Stadt" className="rounded-xl font-bold" />
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Postleitzahl</Label>
                  <Input value={form.postalCode} onChange={e => set('postalCode', e.target.value)} placeholder="PLZ" className="rounded-xl font-bold" />
                </div>

                <div className="col-span-2 space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Adresse</Label>
                  <Input value={form.address} onChange={e => set('address', e.target.value)} placeholder="Straße und Hausnummer" className="rounded-xl font-bold" />
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Latitude</Label>
                  <Input value={form.latitude} onChange={e => set('latitude', e.target.value)} placeholder="z.B. 52.1354" className="rounded-xl font-bold" />
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Longitude</Label>
                  <Input value={form.longitude} onChange={e => set('longitude', e.target.value)} placeholder="z.B. 11.6175" className="rounded-xl font-bold" />
                </div>

                <div className="col-span-2">
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={handleCalculateDistance} 
                    disabled={calculatingDistance || (!form.city && !form.latitude)}
                    className="w-full rounded-xl border-primary/20 hover:bg-primary/5 text-primary font-black"
                  >
                    {calculatingDistance ? (
                      <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Berechnung läuft...</>
                    ) : (
                      <><Navigation className="w-4 h-4 mr-2" /> Distanz & Fahrtzeit vom HQ berechnen</>
                    )}
                  </Button>
                  <p className="text-[9px] text-muted-foreground font-medium mt-1 text-center">
                    Vom Firmensitz aus (Einstellungen → Standort &amp; Fahrzeiten)
                  </p>
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Entfernung HQ (km)</Label>
                  <Input type="number" min="0" step="0.1" value={form.distanceFromHQ} onChange={e => set('distanceFromHQ', e.target.value)} className="rounded-xl font-bold" />
                </div>

                <div className="space-y-2">
                  <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Fahrtzeit (Minuten)</Label>
                  <Input type="number" min="0" value={form.estimatedTravelTimeMinutesFromHQ} onChange={e => set('estimatedTravelTimeMinutesFromHQ', e.target.value)} className="rounded-xl font-bold" />
                </div>

                <div className="col-span-2">
                  <label className={`flex items-center gap-4 p-5 rounded-2xl border-2 cursor-pointer transition-all ${form.isRemote ? 'bg-amber-50 border-amber-300' : 'bg-gray-50 border-transparent hover:border-gray-200'}`}>
                    <input
                      type="checkbox"
                      checked={form.isRemote}
                      onChange={e => set('isRemote', e.target.checked)}
                      className="w-5 h-5 accent-primary rounded"
                    />
                    <div>
                      <p className="text-sm font-black">Fernliegenschaft — Zusatzzeit</p>
                      <p className="text-[10px] text-muted-foreground font-medium mt-0.5">Wird bei der Distanzberechnung automatisch gesetzt (Grenze und Zusatzzeit unter Einstellungen).</p>
                    </div>
                  </label>
                </div>

                <div className="col-span-2 space-y-3">
                  <label className={`flex items-center gap-4 p-5 rounded-2xl border-2 cursor-pointer transition-all ${form.winterEnabled ? 'bg-sky-50 border-sky-300' : 'bg-gray-50 border-transparent hover:border-gray-200'}`}>
                    <input
                      type="checkbox"
                      checked={form.winterEnabled}
                      onChange={e => set('winterEnabled', e.target.checked)}
                      className="w-5 h-5 accent-primary rounded"
                    />
                    <div>
                      <p className="text-sm font-black flex items-center gap-2"><Snowflake className="w-4 h-4 text-sky-600" /> Winterdienst</p>
                      <p className="text-[10px] text-muted-foreground font-medium mt-0.5">Objekt erscheint im Winterdienst-Protokoll und bekommt bei Frost oder Schnee automatisch eine Aufgabe im Tourplan.</p>
                    </div>
                  </label>
                  {form.winterEnabled && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-1">
                      <div className="space-y-2">
                        <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Zu räumende Flächen (mit Komma)</Label>
                        <Input value={form.winterAreas} onChange={e => set('winterAreas', e.target.value)} placeholder="Gehweg, Hauseingang, Parkplatz" className="rounded-xl font-bold" />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-[10px] font-black uppercase text-primary/60 tracking-widest">Hinweise für Mitarbeiter</Label>
                        <Input value={form.winterNotes} onChange={e => set('winterNotes', e.target.value)} placeholder="z. B. werktags ab 7 Uhr geräumt" className="rounded-xl font-bold" />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </TabsContent>

            {/* Tab: Services */}
            <TabsContent value="services" className="mt-0">
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-primary/5 border-b-2 border-primary/10">
                      <th className="text-left px-4 py-3 font-black uppercase text-primary/70 tracking-wider min-w-[160px]">Leistung</th>
                      <th className="px-3 py-3 font-black uppercase text-primary/70 tracking-wider text-center">Aktiv</th>
                      <th className="px-3 py-3 font-black uppercase text-primary/70 tracking-wider text-center min-w-[80px]">Frequenz</th>
                      {GERMAN_MONTHS.map((m, i) => (
                        <th key={m} className="px-2 py-3 font-black text-primary/60 text-center min-w-[36px]">{MONTH_SHORT[i]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {serviceRows.map(info => {
                      const { code } = info;
                      const svc = form.services[code];
                      const isActive = svc?.isActive || false;
                      return (
                        <tr
                          key={code}
                          className={`border-b transition-colors ${isActive ? 'bg-white hover:bg-primary/2' : 'bg-gray-50/60 opacity-60'}`}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <div className={`p-1.5 rounded-lg border ${serviceColorClass(info.color)}`}><ServiceIcon code={code} /></div>
                              <div>
                                <p className="font-black text-[9px] uppercase text-muted-foreground">{info.category}</p>
                                <p className="font-black text-[10px] uppercase">{info.label}</p>
                              </div>
                              {!catalog.some(i => i.code === code) && (
                                <button
                                  type="button"
                                  onClick={() => removeCustomService(code)}
                                  className="ml-1 text-muted-foreground hover:text-red-600"
                                  title="Leistung entfernen"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={isActive}
                              onChange={e => setSvc(code, 'isActive', e.target.checked)}
                              className="w-4 h-4 accent-primary cursor-pointer"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <Input
                              value={svc?.frequency || ''}
                              onChange={e => setSvc(code, 'frequency', e.target.value)}
                              placeholder="4xJ"
                              disabled={!isActive}
                              className="h-7 text-[10px] rounded-lg px-2 w-20 font-bold"
                            />
                          </td>
                          {GERMAN_MONTHS.map((month) => (
                            <td key={month} className="px-2 py-3 text-center">
                              <input
                                type="checkbox"
                                checked={isMonthActive(code, month)}
                                onChange={() => toggleMonth(code, month)}
                                disabled={!isActive}
                                className="w-3.5 h-3.5 accent-primary cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                              />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center gap-2 mt-4 px-1">
                <Input
                  value={newServiceLabel}
                  onChange={e => setNewServiceLabel(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomService(); } }}
                  placeholder="Eigene Leistung, z. B. Treppenhaus reinigen"
                  className="rounded-xl h-9 text-xs font-bold max-w-sm"
                />
                <Button type="button" variant="outline" size="sm" className="rounded-xl h-9 font-black gap-1" onClick={addCustomService} disabled={!newServiceLabel.trim()}>
                  <Plus className="w-3.5 h-3.5" /> Hinzufügen
                </Button>
                <p className="text-[10px] text-muted-foreground ml-2">Neue Leistungen stehen danach bei allen Objekten zur Auswahl. Namen ändern: Einstellungen → Leistungskatalog.</p>
              </div>
            </TabsContent>
          </Tabs>
        </div>

        {/* Footer */}
        <div className="p-6 border-t bg-white flex justify-end gap-3 shrink-0">
          <Button variant="outline" onClick={onClose} className="rounded-xl font-black px-6">
            Abbrechen
          </Button>
          <Button
            onClick={() => onSave(formToSiteData(form))}
            disabled={isSaving || !canSave}
            className="rounded-xl font-black px-8 shadow-lg shadow-primary/20"
          >
            {isSaving
              ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Speichern...</>
              : site ? 'Änderungen speichern' : 'Liegenschaft anlegen'
            }
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function JobsPage() {
  const { items: catalog } = useServiceCatalog();
  const [isParsing, setIsParsing] = useState(false);
  const [importStatus, setImportStatus] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Dialog state
  const [viewingSite, setViewingSite] = useState<any | null>(null);
  const [editingSite, setEditingSite] = useState<any | null>(null);
  const [isAddEditOpen, setIsAddEditOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [deletingSite, setDeletingSite] = useState<any | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importReport, setImportReport] = useState<(ParseReport & { year: number }) | null>(null);
  const { toast } = useToast();
  const { userProfile } = useAuth();

  const companyId = userProfile?.companyId ?? '';
  const hasContext = !!userProfile && !!companyId;

  const effectiveRole = (userProfile?.role ?? 'WORKER') as UserRole;
  const effectiveUserName = userProfile?.name ?? 'Benutzer';
  const effectiveCompanyId = companyId;

  const { data: jobSitesRaw, isLoading: isDbLoading, refresh: refreshSites } = useQuery({
    table: 'job_sites',
    filters: hasContext ? { company_id: effectiveCompanyId } : undefined,
    enabled: hasContext,
    realtime: true,
  });

  // Jahr des geladenen Masterplans (je Firma gespeichert)
  const { data: companyRows, refresh: refreshCompany } = useQuery({
    table: 'companies',
    filters: hasContext ? { id: effectiveCompanyId } : undefined,
    select: 'id, masterplan_year, masterplan_loaded_at',
    enabled: hasContext,
  });
  const masterplan = (companyRows as any[] | undefined)?.[0] as { masterplan_year: number | null; masterplan_loaded_at: string | null } | undefined;
  const masterplanYear = masterplan?.masterplan_year ?? null;
  const masterplanLoaded = masterplan?.masterplan_loaded_at
    ? new Date(masterplan.masterplan_loaded_at).toLocaleDateString('de-DE') : null;

  // Map snake_case DB rows → camelCase aliases for UI components
  const jobSites: JobSite[] = useMemo(() => {
    if (!jobSitesRaw) return [];
    return (jobSitesRaw as any[]).map((row: any) => ({
      ...row,
      companyId:    row.company_id,
      routeCode:    row.route_code  ?? row.routeCode  ?? row.region,
      isRemote:     row.is_remote   ?? row.isRemote   ?? false,
      postalCode:   row.postal_code ?? row.postalCode ?? '',
      distanceFromHQ: row.distance_from_hq ?? row.distanceFromHQ ?? 0,
      estimatedTravelTimeMinutesFromHQ:
        row.estimated_travel_time_minutes_from_hq ?? row.travel_time_from_hq ?? row.estimatedTravelTimeMinutesFromHQ ?? 0,
      travelTimeFromHQ: row.travel_time_from_hq ?? row.travelTimeFromHQ ?? 0,
    }));
  }, [jobSitesRaw]);

  const filteredSites = useMemo(() => {
    if (!jobSites) return [];
    return jobSites.filter(site => {
      const q = searchQuery.toLowerCase();
      return !q || site.city?.toLowerCase().includes(q) || site.address?.toLowerCase().includes(q) || site.id?.toLowerCase().includes(q);
    }).sort((a, b) => a.id.localeCompare(b.id));
  }, [jobSites, searchQuery]);

  // Auto-generate next ID from existing sites
  const nextId = useMemo(() => {
    if (!jobSites?.length) return '0001';
    const max = jobSites.reduce((acc, s) => {
      const n = parseInt(s.id.replace(/\D/g, ''), 10);
      return isNaN(n) ? acc : Math.max(acc, n);
    }, 0);
    return String(max + 1).padStart(4, '0');
  }, [jobSites]);

  // Collect all unique regions from existing sites + defaults
  const availableRegions = useMemo(() => {
    const fromSites = (jobSites || [])
      .map((site) => site.routeCode || site.region)
      .filter((region): region is string => Boolean(region));
    return Array.from(new Set(['LR-39', 'LR-38', ...fromSites])).sort();
  }, [jobSites]);

  // ── Handlers ──

  const handleOpenAdd = () => {
    setEditingSite(null);
    setIsAddEditOpen(true);
  };

  const handleOpenEdit = (site: any) => {
    setEditingSite(site);
    setIsAddEditOpen(true);
  };

  const handleSaveSite = async (data: any) => {
    if (!effectiveCompanyId) return;
    setIsSaving(true);
    try {
      const upsertRes = await fetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert',
          table: 'job_sites',
          // data already has snake_case keys from formToSiteData — just add company_id
          data: { ...data, company_id: effectiveCompanyId },
        }),
      });
      if (!upsertRes.ok) { const j = await upsertRes.json(); throw new Error(j?.error ?? 'Upsert fehlgeschlagen'); }
      toast({
        title: editingSite ? 'Liegenschaft aktualisiert' : 'Liegenschaft angelegt',
        description: `${data.city} (${data.id}) wurde erfolgreich gespeichert.`,
      });
      refreshSites();
      refreshServiceCatalog(); // neue eigene Leistungen überall anbieten
      setIsAddEditOpen(false);
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'Fehler', description: error.message });
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingSite || !effectiveCompanyId) return;
    try {
      const deleteRes = await fetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete',
          table: 'job_sites',
          filters: { id: deletingSite.id, company_id: effectiveCompanyId },
        }),
      });
      if (!deleteRes.ok) { const j = await deleteRes.json(); throw new Error(j?.error ?? 'Löschen fehlgeschlagen'); }
      toast({ title: 'Liegenschaft gelöscht', description: `${deletingSite.city} wurde entfernt.` });
      refreshSites();
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'Fehler', description: error.message });
    } finally {
      setDeletingSite(null);
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !effectiveCompanyId) return;

    setIsParsing(true);
    setImportStatus('Lese Masterplan-Datei...');
    const reader = new FileReader();

    reader.onload = async (e) => {
      try {
        setImportStatus('Analysiere Tourplan-Struktur...');
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array', raw: false, cellStyles: true, sheetStubs: true });

        // Jahr des Plans: aus Dateiname, Blattnamen oder Kopfzeilen – sonst nachfragen
        const planYear = detectPlanYear(file.name, workbook)
          ?? askPlanYear();
        if (planYear == null) throw new Error('Import abgebrochen – kein Jahr für den Masterplan angegeben.');

        setImportStatus('Extrahiere Liegenschaften und Leistungskatalog...');
        const report: ParseReport = { monthsFound: [], monthsMissing: [], withoutMonths: [] };
        const sites = await parseExcelDirect(workbook, data, {
          computeTravel: async site => {
            const res = await fetch('/api/geo/route', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(site),
            });
            if (!res.ok) return null;
            const r = await res.json();
            return r.distanceKm == null ? null : { distanceKm: r.distanceKm, travelMinutes: r.travelMinutes, isRemote: r.isRemote };
          },
        }, report);

        if (sites.length === 0) {
          throw new Error('Keine Liegenschaften im Masterplan gefunden. Bitte prüfen Sie das Dateiformat.');
        }

        setImportStatus(`Speichere ${sites.length} Liegenschaften in Datenbank...`);

        // Upsert in chunks to avoid request size limits
        const CHUNK_SIZE = 200;
        for (let i = 0; i < sites.length; i += CHUNK_SIZE) {
          const chunk = sites.slice(i, i + CHUNK_SIZE).map((site: any) => ({
            id:           site.id,
            company_id:   effectiveCompanyId,
            name:         site.name || `${site.address}, ${site.city}`,
            address:      site.address || '',
            city:         site.city || '',
            postal_code:  site.postalCode ?? null,
            region:       site.region ?? null,
            route_code:   site.routeCode || site.region || null,
            is_remote:    site.isRemote ?? false,
            distance_from_hq: site.distanceFromHQ ?? null,
            travel_time_from_hq: site.estimatedTravelTimeMinutesFromHQ ?? site.travelTimeFromHQ ?? 0,
            estimated_travel_time_minutes_from_hq: site.estimatedTravelTimeMinutesFromHQ ?? null,
            lat:          site.lat ?? null,
            lng:          site.lng ?? null,
            services:     site.services ?? {},
          }));
          const chunkRes = await fetch('/api/data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'upsert', table: 'job_sites', data: chunk }),
          });
          if (!chunkRes.ok) { const j = await chunkRes.json(); throw new Error(j?.error ?? 'Upsert fehlgeschlagen'); }
        }

        // Jahr merken (nur mit Recht „Firma bearbeiten“ – sonst bleibt die alte Angabe)
        await fetch('/api/data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update', table: 'companies', filters: { id: effectiveCompanyId },
            data: { masterplan_year: planYear, masterplan_loaded_at: new Date().toISOString() },
          }),
        }).catch(() => null);

        toast({
          title: `Masterplan ${planYear} synchronisiert`,
          description: `${sites.length} Liegenschaften importiert · ${report.monthsFound.length} Monatsblätter gelesen.`,
        });
        if (report.monthsMissing.length || report.withoutMonths.length) setImportReport({ ...report, year: planYear });
        refreshSites();
        refreshCompany();
      } catch (error: any) {
        toast({ variant: 'destructive', title: 'Import-Fehler', description: error.message });
      } finally {
        setIsParsing(false);
        setImportStatus('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const clearAllSites = async () => {
    if (!jobSites?.length || !effectiveCompanyId) return;
    if (!window.confirm(
      `Wirklich alle ${jobSites.length} Objekte löschen?\n\n` +
      'Objekte mit Einsätzen oder erfassten Zeiten werden nicht gelöscht. ' +
      'Für einen neuen Masterplan ist Löschen nicht nötig – „Masterplan laden“ aktualisiert die vorhandenen Objekte.',
    )) return;
    setIsParsing(true);
    setImportStatus('Lösche Datenbank-Einträge...');
    const clearRes = await fetch('/api/data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'delete',
        table: 'job_sites',
        filters: { company_id: effectiveCompanyId },
      }),
    });
    setIsParsing(false);
    setImportStatus('');
    if (!clearRes.ok) {
      const j = await clearRes.json();
      toast({ variant: 'destructive', title: 'Fehler beim Löschen', description: j?.error ?? 'Unbekannter Fehler' });
    } else {
      toast({ title: 'Datenbank bereinigt' });
      refreshSites();
    }
  };

  return (
    <Shell userRole={effectiveRole} userName={effectiveUserName}>
      <div className="space-y-8 animate-in fade-in duration-500">

        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 bg-white p-8 rounded-[2rem] shadow-xl border border-primary/5">
          <div className="space-y-1">
            <h1 className="text-2xl sm:text-4xl break-words hyphens-auto font-black uppercase text-primary tracking-tighter flex items-center gap-3">
              <CalendarDays className="w-8 h-8" /> Monatliche Indizierung
            </h1>
            <p className="text-muted-foreground font-medium">
              Extraktion des monatlichen Arbeitsbedarfs aus dem Masterplan{masterplanYear ? ` ${masterplanYear}` : ''}.
              {masterplanLoaded && <span className="block text-xs">Zuletzt geladen am {masterplanLoaded}.</span>}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <input type="file" ref={fileInputRef} onChange={handleFileUpload} accept=".xlsx,.xls" className="hidden" id="excel-upload" />
            <Button
              variant="outline"
              size="lg"
              className="text-destructive font-black border-destructive/20 rounded-2xl h-14"
              onClick={clearAllSites}
              disabled={isParsing}
            >
              <Trash2 className="mr-2 h-5 w-5" /> LEEREN
            </Button>
            <Button variant="outline" size="lg" className="font-black rounded-2xl h-14 px-6 border-primary/30" asChild>
              <Link href="/import?type=sites"><FileSpreadsheet className="mr-2 h-5 w-5" /> EXCEL-IMPORT</Link>
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="font-black rounded-2xl h-14 px-6 border-primary/30"
              onClick={handleOpenAdd}
              disabled={isParsing}
            >
              <Plus className="mr-2 h-5 w-5" /> MANUELL HINZUFÜGEN
            </Button>
            <Button
              size="lg"
              className="font-black rounded-2xl h-14 px-8 shadow-lg shadow-primary/20"
              onClick={() => document.getElementById('excel-upload')?.click()}
              disabled={isParsing}
            >
              {isParsing
                ? <><Loader2 className="mr-2 h-5 w-5 animate-spin" /> ANALYSE...</>
                : <><Upload className="mr-2 h-5 w-5" /> MASTERPLAN LADEN</>
              }
            </Button>
          </div>
        </div>

        {/* Parsing Alert */}
        {isParsing && (
          <Alert className="bg-primary/5 border-primary/20 animate-pulse rounded-3xl py-6">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <AlertTitle className="font-black uppercase text-xs tracking-widest text-primary ml-2">Monatliche Auswertung aktiv</AlertTitle>
            <AlertDescription className="text-sm font-bold ml-2 mt-1">
              {importStatus || 'Die KI erstellt den monatlichen Leistungskatalog...'}
            </AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          {/* Sidebar */}
          <aside className="space-y-6">
            <Card className="border-none shadow-xl rounded-[2rem] p-8 bg-primary text-white relative overflow-hidden group">
              <div className="absolute -right-4 -top-4 opacity-10 group-hover:scale-110 transition-transform"><FileSpreadsheet className="w-32 h-32" /></div>
              <p className="text-[10px] font-black uppercase opacity-70 tracking-widest mb-1 relative z-10">Liegenschaften Aktiv</p>
              <p className="text-5xl font-black relative z-10">{jobSites?.length || 0}</p>
              <div className="mt-6 flex items-center gap-2 relative z-10">
                <CheckCircle2 className="w-5 h-5 text-white/50" />
                <p className="text-[10px] text-white/70 font-bold uppercase tracking-widest">
                  {masterplanYear ? `Masterplan ${masterplanYear}` : 'Masterplan – Jahr unbekannt'}{masterplanLoaded ? ` · ${masterplanLoaded}` : ''}
                </p>
              </div>
            </Card>

            <Card className="border-none shadow-xl rounded-[2rem] p-6 bg-white space-y-4">
              <h3 className="text-xs font-black uppercase text-primary tracking-widest flex items-center gap-2">
                <TableIcon className="w-4 h-4" /> Legende &amp; Farbcodes
              </h3>
              <div className="space-y-3">
                {catalog.filter(i => !i.hidden).map(info => (
                  <div key={info.code} className="flex items-center gap-3 p-2 rounded-xl hover:bg-gray-50 transition-colors">
                    <div className={`p-2 rounded-lg shadow-sm ${serviceColorClass(info.color)}`}><ServiceIcon code={info.code} /></div>
                    <div>
                      <p className="text-[9px] font-black uppercase text-primary/50">{info.category}</p>
                      <p className="text-[10px] font-black uppercase text-foreground">{info.label}</p>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </aside>

          {/* Main Content */}
          <main className="lg:col-span-3 space-y-6">
            <div className="relative group">
              <Search className="absolute left-5 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground group-focus-within:text-primary transition-colors" />
              <Input
                placeholder="Liegenschaft, Adresse oder ID suchen..."
                className="pl-14 bg-white h-16 rounded-3xl border-none shadow-lg text-lg font-medium focus-visible:ring-2 focus-visible:ring-primary/20"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {filteredSites.map(site => (
                <SiteCard
                  key={site.id}
                  site={site}
                  onView={setViewingSite}
                  onEdit={handleOpenEdit}
                  onDelete={setDeletingSite}
                />
              ))}
            </div>

            {filteredSites.length === 0 && !isDbLoading && (
              <div className="py-32 text-center bg-white rounded-[3rem] border-4 border-dashed border-gray-100 flex flex-col items-center">
                <div className="w-20 h-20 bg-gray-50 rounded-full flex items-center justify-center mb-6">
                  <FileSpreadsheet className="w-10 h-10 text-muted-foreground/20" />
                </div>
                <h3 className="text-2xl font-black text-foreground/80 uppercase tracking-tight">Keine Daten gefunden</h3>
                <p className="text-muted-foreground font-bold uppercase text-xs mt-2 tracking-widest">Masterplan laden oder Liegenschaft manuell hinzufügen.</p>
                <Button onClick={handleOpenAdd} className="mt-6 rounded-2xl font-black px-8">
                  <Plus className="mr-2 h-4 w-4" /> Erste Liegenschaft anlegen
                </Button>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* ── Dialogs ── */}

      <Dialog open={!!importReport} onOpenChange={o => !o && setImportReport(null)}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>Masterplan {importReport?.year}: bitte prüfen</DialogTitle>
          <DialogDescription>
            Der Import ist abgeschlossen. Diese Stellen im Plan sind unvollständig – bitte in der Excel-Datei prüfen und neu laden
            oder die Objekte hier bearbeiten.
          </DialogDescription>
          {!!importReport?.monthsMissing.length && (
            <p className="text-sm text-red-700">
              Monatsblätter nicht gefunden: <b>{importReport.monthsMissing.join(', ')}</b> – für diese Monate wurden keine Leistungen übernommen.
            </p>
          )}
          {!!importReport?.withoutMonths.length && (
            <div className="space-y-2">
              <p className="text-sm">
                {importReport.withoutMonths.length} Leistung(en) haben in „Häufigkeit“ eine Anzahl, sind aber in keinem Monatsblatt eingefärbt –
                sie werden im Tourplan nicht eingeplant:
              </p>
              <div className="max-h-72 overflow-y-auto rounded-xl border divide-y text-sm">
                {importReport.withoutMonths.map(w => (
                  <div key={`${w.id}-${w.service}`} className="flex justify-between gap-3 px-3 py-2">
                    <span className="min-w-0"><b>#{w.id}</b> {w.address}</span>
                    <span className="shrink-0 text-muted-foreground">{serviceLabel(w.service)}{w.frequency ? ` · ${w.frequency}` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-end"><Button onClick={() => setImportReport(null)}>OK</Button></div>
        </DialogContent>
      </Dialog>

      <SiteDetailDialog
        site={viewingSite}
        open={!!viewingSite}
        onClose={() => setViewingSite(null)}
        onEdit={(s) => { setViewingSite(null); handleOpenEdit(s); }}
        onDelete={(s) => { setViewingSite(null); setDeletingSite(s); }}
      />

      <AddEditSiteDialog
        open={isAddEditOpen}
        site={editingSite}
        nextId={nextId}
        availableRegions={availableRegions}
        onSave={handleSaveSite}
        onClose={() => setIsAddEditOpen(false)}
        isSaving={isSaving}
      />

      <AlertDialog open={!!deletingSite} onOpenChange={(o) => !o && setDeletingSite(null)}>
        <AlertDialogContent className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-black uppercase">Liegenschaft löschen?</AlertDialogTitle>
            <AlertDialogDescription className="font-medium">
              <strong>{deletingSite?.city}</strong> (ID: {deletingSite?.id}) wird dauerhaft aus der Datenbank entfernt.
              Diese Aktion kann nicht rückgängig gemacht werden.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-xl font-black">Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="rounded-xl font-black bg-destructive hover:bg-destructive/90"
            >
              Löschen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </Shell>
  );
}

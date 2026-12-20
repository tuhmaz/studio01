"use client";

import React, { useState } from 'react';
import {
  LayoutDashboard, Calendar, MapPin, Users, FileText, LogOut,
  Clock, Briefcase, UserCheck, Settings, Lock, Loader2, Wallet, History, Snowflake, Repeat, ClipboardCheck, Building2, CreditCard } from 'lucide-react';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
  SidebarTrigger, SidebarInset
} from '@/components/ui/sidebar';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { usePathname, useRouter } from 'next/navigation';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { UserRole } from '@/lib/types';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/db/provider';
import { useToast } from '@/hooks/use-toast';
import { useCompanyBranding } from '@/hooks/use-company';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { VerifyEmailBanner } from '@/components/layout/VerifyEmailBanner';
import { BillingBanner } from '@/components/layout/BillingBanner';
import { DemoBanner } from '@/components/layout/DemoBanner';

interface ShellProps {
  children: React.ReactNode;
  userRole: UserRole;
  userName: string;
}

/** Seiten ohne eigenen Menüeintrag. */
const EXTRA_TITLES: Record<string, string> = { '/import': 'Import aus Excel' };

export function Shell({ children, userRole, userName }: ShellProps) {
  const { branding, productName, companyName } = useCompanyBranding();
  const pathname = usePathname();
  const router = useRouter();
  const { logout, changePassword, userProfile } = useAuth();
  const { toast } = useToast();

  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);

  const navItems = [
    { label: 'Übersicht',     icon: LayoutDashboard, href: '/dashboard',  roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'] },
    { label: 'Tourplan',      icon: Calendar,        href: '/schedule',   roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'] },
    { label: 'Einsatzplanung',icon: UserCheck,       href: '/deployment', roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'] },
    { label: 'Dauerplan',     icon: Repeat,          href: '/dauerplan',  roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'] },
    { label: 'Objekte',       icon: Briefcase,       href: '/jobs',       roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'] },
    { label: 'Objekt-Verlauf',icon: History,         href: '/history',    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'] },
    { label: 'Winterdienst',  icon: Snowflake,       href: '/winter',     roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'LEADER'] },
    { label: 'Leistungsnachweis', icon: ClipboardCheck, href: '/leistungsnachweis', roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'] },
    { label: 'Hausverwaltungen', icon: Building2,   href: '/kunden',     roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] },
    { label: 'Zeiterfassung', icon: Clock,           href: '/tracking',   roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'] },
    { label: 'Team',          icon: Users,           href: '/team',       roles: ['SUPER_ADMIN', 'ADMIN'] },
    { label: 'Berichte',      icon: FileText,        href: '/reports',    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'] },
    { label: 'Lohnabrechnung',icon: Wallet,          href: '/payroll',    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT'] },
    { label: 'Abonnement',    icon: CreditCard,      href: '/abonnement', roles: ['SUPER_ADMIN', 'ADMIN', 'ACCOUNTANT'] },
    { label: 'Einstellungen', icon: Settings,        href: '/settings',   roles: ['SUPER_ADMIN', 'ADMIN'] },
  ];

  const filteredNavItems = navItems.filter(item => item.roles.includes(userRole));
  if (userProfile?.platformAdmin) {
    filteredNavItems.push({ label: 'Plattform', icon: Building2, href: '/plattform', roles: ['SUPER_ADMIN'] });
  }

  const handleChangePassword = async () => {
    if (!currentPassword) {
      toast({ variant: 'destructive', title: 'Fehler', description: 'Aktuelles Passwort erforderlich.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ variant: 'destructive', title: 'Fehler', description: 'Passwörter stimmen nicht überein.' });
      return;
    }
    if (newPassword.length < 12) {
      toast({ variant: 'destructive', title: 'Fehler', description: 'Mindestens 12 Zeichen erforderlich.' });
      return;
    }
    setIsUpdating(true);
    try {
      await changePassword(currentPassword, newPassword);
      toast({ title: 'Erfolg', description: 'Passwort aktualisiert.' });
      setIsPasswordModalOpen(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      toast({ variant: 'destructive', title: 'Fehler', description: error instanceof Error ? error.message : 'Unbekannter Fehler' });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleLogout = async () => {
    await logout();
  };

  return (
    <SidebarProvider>
      <Sidebar className="border-none shadow-xl print:hidden">
        <SidebarHeader className="p-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-accent rounded-lg flex items-center justify-center overflow-hidden shrink-0">
              {branding?.logoData ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={branding.logoData} alt="" className="w-full h-full object-contain bg-white p-0.5" />
              ) : (
                <MapPin className="text-primary w-6 h-6" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="font-bold text-xl tracking-tight text-white truncate">{productName}</h1>
              {companyName && (
                <p className="text-xs text-sidebar-foreground/70 uppercase font-semibold truncate">{companyName}</p>
              )}
            </div>
          </div>
        </SidebarHeader>
        <SidebarContent className="px-3">
          <SidebarMenu>
            {filteredNavItems.map((item) => (
              <SidebarMenuItem key={item.href}>
                <SidebarMenuButton
                  onClick={() => router.push(item.href)}
                  isActive={pathname === item.href}
                  className="rounded-lg transition-all duration-200"
                  tooltip={item.label}
                >
                  <item.icon className="w-5 h-5" />
                  <span className="font-medium">{item.label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarContent>
        <SidebarFooter className="p-4 mt-auto">
          <div className="bg-sidebar-accent/50 p-4 rounded-xl flex items-center gap-3 mb-2">
            <Avatar>
              <AvatarImage src={`https://picsum.photos/seed/${userName}/100/100`} />
              <AvatarFallback>{userName.charAt(0)}</AvatarFallback>
            </Avatar>
            <div className="flex-1 overflow-hidden">
              <p className="text-sm font-semibold truncate text-white">{userName}</p>
              <p className="text-[10px] text-sidebar-foreground/70 uppercase font-black">{userRole}</p>
            </div>
          </div>
          <div className="space-y-1">
            <Button
              variant="ghost"
              className="w-full justify-start text-sidebar-foreground/80 hover:text-white hover:bg-white/10 rounded-lg h-9"
              onClick={() => setIsPasswordModalOpen(true)}
            >
              <Settings className="mr-2 h-4 w-4" /> Sicherheit
            </Button>
            <Button
              variant="ghost"
              className="w-full justify-start text-sidebar-foreground/80 hover:text-white hover:bg-destructive/10 hover:text-destructive transition-colors rounded-lg h-9"
              onClick={handleLogout}
            >
              <LogOut className="mr-2 h-4 w-4" /> Abmelden
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="bg-background flex flex-col">
        <header className="h-14 md:h-16 border-b flex items-center justify-between gap-2 px-3 md:px-6 bg-white sticky top-0 z-20 print:hidden">
          <div className="flex items-center gap-2 md:gap-4 min-w-0">
            <SidebarTrigger className="h-10 w-10 md:h-7 md:w-7 shrink-0" />
            <div className="h-6 w-[1px] bg-border hidden md:block" />
            <h2 className="text-base md:text-lg font-bold text-primary capitalize truncate">
              {navItems.find(item => pathname.startsWith(item.href))?.label ?? EXTRA_TITLES[pathname] ?? 'Übersicht'}
            </h2>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <NotificationBell />
            <Badge className="bg-primary/5 text-primary border-none font-black text-[10px] px-3 hidden sm:inline-flex">
              SYSTEM LIVE: 2026
            </Badge>
          </div>
        </header>
        <div className="print:hidden"><DemoBanner /><BillingBanner /><VerifyEmailBanner /></div>
        <main className="flex-1 min-w-0 px-4 py-5 sm:p-6 md:p-8 max-w-7xl mx-auto w-full print:p-0 print:max-w-none">
          {children}
        </main>
      </SidebarInset>

      <Dialog open={isPasswordModalOpen} onOpenChange={setIsPasswordModalOpen}>
        <DialogContent aria-describedby="password-modal-description" className="sm:max-w-[400px] rounded-3xl">
          <DialogHeader>
            <DialogTitle>Passwort ändern</DialogTitle>
            <DialogDescription id="password-modal-description">Legen Sie ein neues Passwort für Ihren Zugang fest.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label>Aktuelles Passwort</Label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input type="password" className="pl-10 h-12" placeholder="Aktuelles Passwort"
                  value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Neues Passwort</Label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input type="password" className="pl-10 h-12" placeholder="Mind. 12 Zeichen"
                  value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Bestätigen</Label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input type="password" className="pl-10 h-12" placeholder="Wiederholen"
                  value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button className="w-full font-black h-12 rounded-2xl" onClick={handleChangePassword} disabled={isUpdating}>
              {isUpdating ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Sicher speichern'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SidebarProvider>
  );
}

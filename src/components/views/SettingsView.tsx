import { Check, Clock, Code2, Copy, ImagePlus, Palette, Pencil, Plus, ShieldCheck, Sparkles, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { canDo, type LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { getContrastForeground, normalizeHexColor } from '../../lib/branding.ts';
import { prepareImageForLine } from '../../lib/lineImagePrep.ts';
import { cn } from '../../lib/utils.ts';
import type {
  AccountRole,
  Admin,
  AdminPermissions,
  AdminStatus,
  BusinessHoursConfig,
  CannedResponse,
  Category,
  WelcomeBlock,
} from '../../shared/types.ts';
import {
  ALL_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_BUSINESS_HOURS,
  DEFAULT_SITE_SETTINGS,
  MAX_WELCOME_BLOCKS,
  getEffectiveWelcomeBlocks,
  isWithinBusinessHours,
} from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { ColorPicker } from '../ui/ColorPicker.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Select, Textarea } from '../ui/input.tsx';
import { WelcomeBlocksManager } from '../ui/WelcomeBlocksManager.tsx';
import { FaqManagerSection } from './FaqManagerSection.tsx';
import { LineSettingsSection } from './LineSettingsSection.tsx';

type SettingsTab = 'admins' | 'line' | 'branding' | 'operations' | 'widget' | 'faqs' | 'categories' | 'tags' | 'canned';

const DAY_LABELS: Array<{ day: number; label: string }> = [
  { day: 1, label: 'วันจันทร์' },
  { day: 2, label: 'วันอังคาร' },
  { day: 3, label: 'วันพุธ' },
  { day: 4, label: 'วันพฤหัสบดี' },
  { day: 5, label: 'วันศุกร์' },
  { day: 6, label: 'วันเสาร์' },
  { day: 0, label: 'วันอาทิตย์' },
];

const CANNED_VARIABLES = [
  { token: '{{ชื่อลูกค้า}}', hint: 'ชื่อจริงลูกค้า' },
  { token: '{{ชื่อเต็มลูกค้า}}', hint: 'ชื่อ-นามสกุล' },
  { token: '{{เบอร์โทร}}', hint: 'เบอร์โทรลูกค้า' },
  { token: '{{ชื่อแอดมิน}}', hint: 'นามแฝงแอดมิน' },
  { token: '{{ชื่อแบรนด์}}', hint: 'ชื่อเว็บไซต์' },
];

const COLOR_PRESETS = ['#4F46E5', '#0284C7', '#16A34A', '#D97706', '#DC2626', '#7C3AED'];

const PERMISSION_ITEMS: Array<{ key: keyof AdminPermissions; label: string; hint: string }> = [
  { key: 'canViewAllCategories', label: 'ดูและรับแชทได้ทุกหมวดหมู่', hint: 'หากปิด จะเห็นเฉพาะหมวดที่ตนรับผิดชอบ' },
  { key: 'canTransferChat', label: 'โอนแชตให้ทีมงาน (Chat Handoff)', hint: 'ส่งต่อห้องแชตให้แอดมินหรือหมวดอื่นได้' },
  { key: 'canManageTags', label: 'ติดแท็กสถานะลูกค้า', hint: 'สร้าง/ติด/ถอดแท็กสถานะลูกค้า' },
  { key: 'canManageCanned', label: 'จัดการข้อความตอบกลับด่วน', hint: 'เพิ่ม/แก้ไข/ลบ Canned Responses' },
  { key: 'canViewCustomers', label: 'ดูรายชื่อลูกค้าและประวัติแชทเก่า', hint: 'เข้าหน้า Customer Directory เพื่อดูประวัติรายคน' },
  { key: 'canExportCustomers', label: 'ส่งออกรายชื่อลูกค้า (CSV)', hint: 'ดาวน์โหลดไฟล์ CSV รายชื่อลูกค้าออกจากระบบได้' },
  { key: 'canViewAnalytics', label: 'ดูหน้าสรุปสถิติซัพพอร์ต', hint: 'ดูเวลารอเฉลี่ยและภาระงานทีม' },
  { key: 'canAccessEmbedDemo', label: 'ดูโค้ดฝัง Widget หน้าเว็บ', hint: 'คัดลอกสคริปต์ <script> สำหรับฝังแชตบนเว็บไซต์' },
  { key: 'canManageCategories', label: 'จัดการหมวดหมู่การพูดคุย', hint: 'เพิ่ม/แก้ไข/ลบหมวดหมู่แชท' },
  { key: 'canManageLineChannel', label: 'ตั้งค่าการเชื่อมต่อ LINE OA', hint: 'เพิ่ม/แก้ไขบัญชี LINE OA และตรวจสถานะ Webhook' },
  { key: 'canSendLineBroadcast', label: 'ส่งข้อความบรอดแคสต์ LINE OA', hint: 'ส่ง Broadcast / Multicast และดูประวัติการส่งข้อความ LINE' },
];

export function SettingsView({
  desk,
  requestedTab,
  onConsumeRequestedTab,
}: {
  desk: LiveDeskState;
  requestedTab?: SettingsTab | null;
  onConsumeRequestedTab?: () => void;
}) {
  const isSuperadmin = desk.currentAdmin.accountRole === 'superadmin';
  const canManageLine = canDo(desk.currentAdmin, 'canManageLineChannel');
  const canEmbedWidget = canDo(desk.currentAdmin, 'canAccessEmbedDemo');
  const canCategories = canDo(desk.currentAdmin, 'canManageCategories');
  const canTags = canDo(desk.currentAdmin, 'canManageTags');
  const canCanned = canDo(desk.currentAdmin, 'canManageCanned');

  const availableTabs = useMemo(() => {
    const list: Array<{ id: SettingsTab; label: string }> = [];
    if (isSuperadmin) list.push({ id: 'admins', label: 'ทีมแอดมิน & สิทธิ์' });
    if (canManageLine) list.push({ id: 'line', label: 'เชื่อมต่อ LINE OA' });
    if (isSuperadmin) list.push({ id: 'branding', label: 'แบรนด์ & ต้อนรับ' });
    if (isSuperadmin) list.push({ id: 'operations', label: 'เวลาทำการ' });
    if (canEmbedWidget) list.push({ id: 'widget', label: 'โค้ดฝัง Widget' });
    if (isSuperadmin || canCanned) list.push({ id: 'faqs', label: 'คำถามที่พบบ่อย (FAQ)' });
    if (canCategories) list.push({ id: 'categories', label: 'หมวดหมู่แชต' });
    if (canTags) list.push({ id: 'tags', label: 'แท็กลูกค้า' });
    if (canCanned) list.push({ id: 'canned', label: 'ข้อความด่วน' });
    return list;
  }, [isSuperadmin, canManageLine, canEmbedWidget, canCategories, canTags, canCanned]);

  const [tab, setTab] = useState<SettingsTab>(availableTabs[0]?.id || 'faqs');

  useEffect(() => {
    if (requestedTab && availableTabs.some((t) => t.id === requestedTab)) {
      setTab(requestedTab);
      onConsumeRequestedTab?.();
    }
  }, [requestedTab, availableTabs, onConsumeRequestedTab]);

  // Branding & Welcome Settings state (Superadmin only)
  const [siteName, setSiteName] = useState(desk.siteSettings.siteName);
  const [logoUrl, setLogoUrl] = useState<string | null>(desk.siteSettings.logoUrl);
  const [primaryColor, setPrimaryColor] = useState(desk.siteSettings.primaryColor);
  const [welcomeEnabled, setWelcomeEnabled] = useState(desk.siteSettings.welcomeEnabled);
  const [welcomeBlocks, setWelcomeBlocks] = useState<WelcomeBlock[]>(() =>
    getEffectiveWelcomeBlocks(desk.siteSettings)
  );
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);
  const [savingModal, setSavingModal] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const brandingDirtyRef = useRef(false);
  const opsDirtyRef = useRef(false);

  // Operations: Business Hours state (Superadmin only)
  const [businessHours, setBusinessHours] = useState<BusinessHoursConfig>(
    desk.siteSettings.businessHours || DEFAULT_BUSINESS_HOURS
  );
  const [savingOperations, setSavingOperations] = useState(false);

  // Widget Embed snippet state
  const [embedTheme, setEmbedTheme] = useState<'light' | 'dark'>('light');
  const [embedTitle, setEmbedTitle] = useState('');
  const [copiedEmbed, setCopiedEmbed] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    kind: 'admin' | 'category' | 'tag' | 'canned';
    id: string;
    label: string;
  } | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  // Sync branding & operations whenever server settings update (even if user opened tab before init:admin arrived!)
  // as long as the user hasn't modified fields in that form yet (dirty flag prevents clobbering unsaved edits).
  const lastSyncedUpdatedAtRef = useRef<number>(desk.siteSettings.updatedAt);
  useEffect(() => {
    if (desk.siteSettings.updatedAt === lastSyncedUpdatedAtRef.current) return;
    lastSyncedUpdatedAtRef.current = desk.siteSettings.updatedAt;
    if (!brandingDirtyRef.current) {
      setSiteName(desk.siteSettings.siteName);
      setLogoUrl(desk.siteSettings.logoUrl);
      setPrimaryColor(desk.siteSettings.primaryColor);
      setWelcomeEnabled(desk.siteSettings.welcomeEnabled);
      setWelcomeBlocks(getEffectiveWelcomeBlocks(desk.siteSettings));
    }
    if (!opsDirtyRef.current) {
      setBusinessHours(desk.siteSettings.businessHours || DEFAULT_BUSINESS_HOURS);
    }
  }, [desk.siteSettings]);

  // Automatically resize uploaded logo (preserving PNG transparency & aspect ratio, max 256x256 PNG)
  const resizeLogoToPng = async (file: File, maxDim = 256): Promise<{ file: File; width: number; height: number; resized: boolean }> => {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพโลโก้ได้'));
        el.src = objectUrl;
      });
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) {
        return { file, width: 0, height: 0, resized: false };
      }
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));
      const needsResize = scale < 1 || file.type !== 'image/png';
      if (!needsResize && file.size <= 150 * 1024) {
        return { file, width: srcW, height: srcH, resized: false };
      }

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { file, width: srcW, height: srcH, resized: false };
      ctx.clearRect(0, 0, dstW, dstH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, dstW, dstH);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) return { file, width: srcW, height: srcH, resized: false };
      const baseName = (file.name || 'logo').replace(/\.[^.]+$/, '');
      const resizedFile = new File([blob], `${baseName}.png`, { type: 'image/png' });
      return { file: resizedFile, width: dstW, height: dstH, resized: scale < 1 };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handleUploadLogo = async (file: File) => {
    setUploadingLogo(true);
    try {
      const prepared = await resizeLogoToPng(file, 256);
      const fd = new FormData();
      fd.append('file', prepared.file);
      fd.append('purpose', 'branding');
      const res = await desk.authFetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'อัปโหลดโลโก้ไม่สำเร็จ');
      brandingDirtyRef.current = true;
      setLogoUrl(data.url);
      toast.success(
        prepared.resized
          ? `ปรับขนาดโลโก้เป็น PNG (${prepared.width}×${prepared.height} px) และอัปโหลดแล้ว กดบันทึกเพื่อปรับใช้`
          : 'อัปโหลดโลโก้ PNG แล้ว กดบันทึกเพื่อปรับใช้ทันที'
      );
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดโลโก้ไม่สำเร็จ');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSaveSiteSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const safePrimary = normalizeHexColor(primaryColor, DEFAULT_SITE_SETTINGS.primaryColor);
    setPrimaryColor(safePrimary);
    const cleanedBlocks = welcomeBlocks
      .filter((b) => (b.type === 'text' ? Boolean(b.content?.trim()) : Boolean(b.imageUrl)))
      .slice(0, MAX_WELCOME_BLOCKS)
      .map((b) => (b.type === 'text' ? { ...b, content: b.content?.trim() } : b));
    setSavingBranding(true);
    try {
      const res = await desk.authFetch('/api/settings/site', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteName: siteName.trim() || DEFAULT_SITE_SETTINGS.siteName,
          logoUrl,
          primaryColor: safePrimary,
          secondaryColor: safePrimary,
          welcomeEnabled,
          welcomeBlocks: cleanedBlocks,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกการตั้งค่าไม่สำเร็จ');
        return;
      }
      setWelcomeBlocks(getEffectiveWelcomeBlocks(data));
      brandingDirtyRef.current = false;
      if (!desk.connected) await desk.refreshSiteSettings();
      toast.success('บันทึกการตั้งค่าแบรนด์ สีธีม และชุดข้อความต้อนรับเรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกการตั้งค่าได้');
    } finally {
      setSavingBranding(false);
    }
  };

  const handleSaveOperations = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingOperations) return;
    setSavingOperations(true);
    try {
      const res = await desk.authFetch('/api/settings/site', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessHours,
          autoAssignEnabled: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกการตั้งค่าเวลาทำการไม่สำเร็จ');
        return;
      }
      opsDirtyRef.current = false;
      if (!desk.connected) await desk.refreshSiteSettings();
      toast.success('บันทึกการตั้งค่าเวลาทำการและข้อความนอกเวลาเรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกการตั้งค่าได้');
    } finally {
      setSavingOperations(false);
    }
  };

  // Category modal state
  const [catDialog, setCatDialog] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catColor, setCatColor] = useState('#4F46E5');

  // Tag modal state
  const [tagDialog, setTagDialog] = useState(false);
  const [tagName, setTagName] = useState('');
  const [tagColor, setTagColor] = useState('#7C3AED');

  // Admin modal state
  const [adminDialog, setAdminDialog] = useState(false);
  const [editingAdmin, setEditingAdmin] = useState<Admin | null>(null);
  const [admUsername, setAdmUsername] = useState('');
  const [admName, setAdmName] = useState('');
  const [admDisplayName, setAdmDisplayName] = useState('');
  const [admRole, setAdmRole] = useState('');
  const [admAccountRole, setAdmAccountRole] = useState<AccountRole>('admin');
  const [admPassword, setAdmPassword] = useState('');
  const [admStatus, setAdmStatus] = useState<AdminStatus>('online');
  const [admCats, setAdmCats] = useState<string[]>([]);
  const [admPerms, setAdmPerms] = useState<AdminPermissions>({ ...DEFAULT_ADMIN_PERMISSIONS });

  // Canned modal state
  const [cannedDialog, setCannedDialog] = useState(false);
  const [editingCanned, setEditingCanned] = useState<CannedResponse | null>(null);
  const [canShortcut, setCanShortcut] = useState('');
  const [canTitle, setCanTitle] = useState('');
  const [canContent, setCanContent] = useState('');
  const [canCatId, setCanCatId] = useState<string>('');
  const [canImageUrl, setCanImageUrl] = useState<string | null>(null);
  const [uploadingCannedImg, setUploadingCannedImg] = useState(false);
  const cannedImgInputRef = useRef<HTMLInputElement | null>(null);

  // --- Categories CRUD ---
  const openCatModal = (cat?: Category) => {
    setEditingCat(cat ?? null);
    setCatName(cat?.name ?? '');
    setCatDesc(cat?.description ?? '');
    setCatColor(cat?.color ?? '#4F46E5');
    setCatDialog(true);
  };

  const saveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingModal || !catName.trim()) return;
    setSavingModal(true);
    try {
      const url = editingCat ? `/api/categories/${editingCat.id}` : '/api/categories';
      const method = editingCat ? 'PATCH' : 'POST';
      const res = await desk.authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: catName, description: catDesc, color: catColor }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'บันทึกหมวดหมู่ไม่สำเร็จ');
        return;
      }
      setCatDialog(false);
      if (!desk.connected) await desk.refreshCategories();
      toast.success(editingCat ? 'อัปเดตหมวดหมู่แล้ว' : 'เพิ่มหมวดหมู่ใหม่แล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกหมวดหมู่ได้');
    } finally {
      setSavingModal(false);
    }
  };

  const removeCategory = async (id: string) => {
    try {
      const res = await desk.authFetch(`/api/categories/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ไม่สามารถลบหมวดหมู่นี้ได้');
        return;
      }
      if (!desk.connected) await desk.refreshCategories();
      toast.success('ลบหมวดหมู่เรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถลบหมวดหมู่ได้ กรุณาลองใหม่');
    }
  };

  // --- Tags CRUD ---
  const saveTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingModal || !tagName.trim()) return;
    setSavingModal(true);
    try {
      const res = await desk.authFetch('/api/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: tagName, color: tagColor }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'เพิ่มแท็กไม่สำเร็จ');
        return;
      }
      setTagDialog(false);
      setTagName('');
      if (!desk.connected) await desk.refreshTags();
      toast.success('เพิ่มแท็กลูกค้าเรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถเพิ่มแท็กได้');
    } finally {
      setSavingModal(false);
    }
  };

  const removeTag = async (id: string) => {
    try {
      const res = await desk.authFetch(`/api/tags/${id}`, { method: 'DELETE' });
      if (res.ok) {
        if (!desk.connected) await desk.refreshTags();
        toast.success('ลบแท็กเรียบร้อยแล้ว');
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || 'ไม่สามารถลบแท็กได้');
      }
    } catch {
      toast.error('ไม่สามารถลบแท็กได้ กรุณาลองใหม่');
    }
  };

  // --- Admins & RBAC CRUD (Superadmin Only) ---
  const openAdminModal = (adm?: Admin) => {
    setEditingAdmin(adm ?? null);
    setAdmUsername(adm?.username ?? '');
    setAdmName(adm?.name ?? '');
    setAdmDisplayName(adm?.displayName ?? '');
    setAdmRole(adm?.role ?? 'เจ้าหน้าที่ซัพพอร์ต');
    setAdmAccountRole(adm?.accountRole ?? 'admin');
    setAdmPassword('');
    setAdmStatus(adm?.status ?? 'online');
    setAdmCats(adm?.categoryIds ?? desk.categories.map((c) => c.id));
    setAdmPerms(adm ? { ...adm.permissions } : { ...DEFAULT_ADMIN_PERMISSIONS });
    setAdminDialog(true);
  };

  const saveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingModal || !admName.trim() || !admUsername.trim()) return;
    if (!editingAdmin && admPassword.length < 6) {
      toast.error('กรุณากำหนดรหัสผ่านอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (admAccountRole === 'admin' && !admPerms.canViewAllCategories && admCats.length === 0) {
      toast.error('กรุณาเลือกหมวดหมู่ที่รับผิดชอบอย่างน้อย 1 หมวดหมู่ หรือเปิดสิทธิ์ "เข้าถึงแชทได้ทุกหมวดหมู่"');
      return;
    }
    setSavingModal(true);
    try {
      const url = editingAdmin ? `/api/admins/${editingAdmin.id}` : '/api/admins';
      const method = editingAdmin ? 'PATCH' : 'POST';
      const payload: Record<string, unknown> = {
        username: admUsername.trim(),
        name: admName.trim(),
        displayName: admDisplayName.trim(),
        role: admRole.trim(),
        accountRole: admAccountRole,
        status: admStatus,
        categoryIds: admCats,
        permissions: admAccountRole === 'superadmin' ? ALL_PERMISSIONS : admPerms,
      };
      if (admPassword.trim()) payload.password = admPassword;

      const res = await desk.authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกข้อมูลแอดมินไม่สำเร็จ');
        return;
      }
      setAdminDialog(false);
      if (!desk.connected) await desk.refreshAdmins();
      toast.success(editingAdmin ? 'อัปเดตบัญชีและสิทธิ์แอดมินแล้ว' : 'สร้างบัญชีแอดมินใหม่เรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกข้อมูลแอดมินได้');
    } finally {
      setSavingModal(false);
    }
  };

  const removeAdmin = async (id: string) => {
    try {
      const res = await desk.authFetch(`/api/admins/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ไม่สามารถลบแอดมินนี้ได้');
        return;
      }
      if (!desk.connected) await desk.refreshAdmins();
      toast.success('ลบบัญชีแอดมินเรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถลบแอดมินได้ กรุณาลองใหม่');
    }
  };

  // --- Canned Responses CRUD ---
  const openCannedModal = (c?: CannedResponse) => {
    setEditingCanned(c ?? null);
    setCanShortcut(c?.shortcut ?? '/');
    setCanTitle(c?.title ?? '');
    setCanContent(c?.content ?? '');
    setCanCatId(c?.categoryId ?? '');
    setCanImageUrl(c?.imageUrl ?? null);
    setCannedDialog(true);
  };

  const handleUploadCannedImage = async (file: File) => {
    setUploadingCannedImg(true);
    try {
      // Ensure Canned Response images are JPEG/PNG <= 1MB so they send cleanly to LINE OA too
      const readyFile = await prepareImageForLine(file);
      const fd = new FormData();
      fd.append('file', readyFile);
      fd.append('purpose', 'branding');
      const res = await desk.authFetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'อัปโหลดรูปภาพไม่สำเร็จ');
      if (!data.isImage) throw new Error('กรุณาเลือกไฟล์รูปภาพ (PNG, JPG, WebP, GIF)');
      setCanImageUrl(data.url);
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดรูปภาพไม่สำเร็จ');
    } finally {
      setUploadingCannedImg(false);
    }
  };

  const saveCanned = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingModal) return;
    const cleanedShortcut = canShortcut.trim().replace(/^\/+/, '');
    if (!cleanedShortcut) {
      toast.error('กรุณาระบุคีย์ลัด เช่น /hello หรือ /qr');
      return;
    }
    if (!canTitle.trim()) {
      toast.error('กรุณาระบุชื่อหัวข้อ');
      return;
    }
    if (!canContent.trim() && !canImageUrl) {
      toast.error('กรุณาระบุเนื้อหาข้อความ หรือแนบรูปภาพอย่างน้อย 1 อย่าง');
      return;
    }
    setSavingModal(true);
    try {
      const url = editingCanned ? `/api/canned-responses/${editingCanned.id}` : '/api/canned-responses';
      const method = editingCanned ? 'PATCH' : 'POST';
      const res = await desk.authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shortcut: `/${cleanedShortcut}`,
          title: canTitle,
          content: canContent,
          categoryId: canCatId || null,
          imageUrl: canImageUrl,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'บันทึกข้อความด่วนไม่สำเร็จ');
        return;
      }
      setCannedDialog(false);
      if (!desk.connected) await desk.refreshCannedResponses();
      toast.success(editingCanned ? 'อัปเดตข้อความตอบกลับด่วนแล้ว' : 'เพิ่มข้อความตอบกลับด่วนแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกข้อความด่วนได้');
    } finally {
      setSavingModal(false);
    }
  };

  const removeCanned = async (id: string) => {
    try {
      const res = await desk.authFetch(`/api/canned-responses/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ลบข้อความตอบกลับด่วนไม่สำเร็จ');
        return;
      }
      if (!desk.connected) await desk.refreshCannedResponses();
      toast.success('ลบข้อความตอบกลับด่วนแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถลบข้อความด่วนได้');
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeletingItem(true);
    try {
      if (pendingDelete.kind === 'admin') await removeAdmin(pendingDelete.id);
      else if (pendingDelete.kind === 'category') await removeCategory(pendingDelete.id);
      else if (pendingDelete.kind === 'tag') await removeTag(pendingDelete.id);
      else if (pendingDelete.kind === 'canned') await removeCanned(pendingDelete.id);
      setPendingDelete(null);
    } finally {
      setDeletingItem(false);
    }
  };

  const activeTab: SettingsTab = availableTabs.some((t) => t.id === tab) ? tab : availableTabs[0]?.id || 'faqs';

  return (
    <div className="space-y-5 pb-8">
      <div className="space-y-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">ตั้งค่าระบบ สิทธิ์ และทีมงาน</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            จัดการบัญชีแอดมิน แบรนด์และข้อความต้อนรับ คำถามที่พบบ่อย (FAQ) หมวดหมู่แชท แท็กลูกค้า และข้อความตอบกลับด่วน
          </p>
        </div>

        {/* Scrollable Segmented Tab Bar (Mobile-friendly, zero clipping) */}
        <div className="overflow-x-auto pb-1">
          <div className="inline-flex items-center p-1 rounded-lg bg-secondary gap-1">
            {availableTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'px-3.5 py-2 sm:py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer',
                  activeTab === item.id ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Admins & Granular RBAC Tab (Superadmin Only) */}
      {activeTab === 'admins' && isSuperadmin && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-primary" />
                <span>บัญชีแอดมิน ชื่อนามแฝง และการกำหนดสิทธิ์รายบุคคล</span>
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                สร้างบัญชีพร้อมรหัสผ่านและกำหนดสิทธิ์ละเอียด 11 รายการ (รวมสิทธิ์เชื่อมต่อ LINE OA และบรอดแคสต์) ได้เฉพาะ Superadmin
              </p>
            </div>
            <Button size="sm" onClick={() => openAdminModal()} className="w-full sm:w-auto h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มบัญชีแอดมิน
            </Button>
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="text-left font-medium px-5 py-2.5">ชื่อ / นามแฝงที่ลูกค้าเห็น</th>
                  <th className="text-left font-medium px-3 py-2.5">บทบาท / ชื่อผู้ใช้</th>
                  <th className="text-left font-medium px-3 py-2.5">สิทธิ์ที่เปิดใช้งาน</th>
                  <th className="text-right font-medium px-5 py-2.5">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {desk.admins.map((adm) => {
                  const enabledPermsCount =
                    adm.accountRole === 'superadmin'
                      ? PERMISSION_ITEMS.length
                      : PERMISSION_ITEMS.filter((p) => adm.permissions[p.key]).length;
                  return (
                    <tr key={adm.id} className="hover:bg-secondary/35 transition-colors">
                      <td className="px-5 py-3">
                        <div className="font-medium text-foreground">{adm.name}</div>
                        <div className="text-xs text-primary">นามแฝง: {adm.displayName}</div>
                      </td>
                      <td className="px-3 py-3 text-xs">
                        <div className="font-medium text-foreground">
                          {adm.accountRole === 'superadmin' ? 'Superadmin' : 'Admin'} · {adm.role}
                        </div>
                        <div className="text-muted-foreground mt-0.5 font-mono">
                          @{adm.username} {!adm.hasPassword && '· ยังไม่ตั้งรหัสผ่าน'}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-muted-foreground">
                        {adm.accountRole === 'superadmin' ? (
                          <span className="text-foreground font-medium">สิทธิ์เต็มระบบทุกส่วน</span>
                        ) : (
                          <span>
                            เปิดใช้งาน <span className="font-mono tabular-nums text-foreground font-medium">{enabledPermsCount}/{PERMISSION_ITEMS.length}</span> สิทธิ์
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button size="icon" variant="ghost" onClick={() => openAdminModal(adm)} aria-label="แก้ไขสิทธิ์แอดมิน">
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          {adm.id !== desk.currentAdmin.id && (
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setPendingDelete({ kind: 'admin', id: adm.id, label: `แอดมิน "${adm.name}" (@${adm.username})` })}
                              aria-label="ลบแอดมิน"
                            >
                              <Trash2 className="h-3.5 w-3.5 text-destructive" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards */}
          <div className="md:hidden divide-y divide-border/70">
            {desk.admins.map((adm) => {
              const enabledPermsCount =
                adm.accountRole === 'superadmin'
                  ? PERMISSION_ITEMS.length
                  : PERMISSION_ITEMS.filter((p) => adm.permissions[p.key]).length;
              return (
                <div key={adm.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground truncate">{adm.name}</div>
                      <div className="text-xs text-primary">นามแฝง: {adm.displayName}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button size="icon" variant="outline" className="h-9 w-9" onClick={() => openAdminModal(adm)} aria-label="แก้ไขสิทธิ์แอดมิน">
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      {adm.id !== desk.currentAdmin.id && (
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-9 w-9"
                          onClick={() => setPendingDelete({ kind: 'admin', id: adm.id, label: `แอดมิน "${adm.name}" (@${adm.username})` })}
                          aria-label="ลบแอดมิน"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {adm.accountRole === 'superadmin' ? 'Superadmin' : 'Admin'} · <span className="font-mono">@{adm.username}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {adm.accountRole === 'superadmin'
                      ? 'สิทธิ์เต็มระบบทุกส่วน'
                      : `สิทธิ์ที่เปิดใช้งาน ${enabledPermsCount}/${PERMISSION_ITEMS.length} รายการ${!adm.hasPassword ? ' · ยังไม่ตั้งรหัสผ่าน' : ''}`}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Multi-LINE OA Integration Tab (Superadmin or Admin with canManageLineChannel) */}
      {activeTab === 'line' && canManageLine && <LineSettingsSection desk={desk} />}

      {/* Branding, Dynamic Favicon, Modern Single Color Picker & Multi-Image Auto Welcome Tab (Superadmin Only) */}
      {activeTab === 'branding' && isSuperadmin && (
        <form onSubmit={handleSaveSiteSettings} className="space-y-5">
          {/* Section 1: Site Branding & Modern Single Color Picker */}
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Palette className="h-4 w-4 text-primary" />
                <span>ชื่อเว็บ โลโก้ (Favicon) และสีธีมหลัก</span>
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                ใช้สีหลักเพียงสีเดียวปรับอัตโนมัติทั้งโหมดสว่าง (Light) โหมดมืด (Dark) และหน้าต่างแชทลูกค้า · แก้ไขได้เฉพาะ Superadmin
              </p>
            </div>

            <div className="p-4 sm:p-5 space-y-6">
              {/* Site Name + Logo Upload */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="space-y-2">
                  <label className="text-xs font-medium text-foreground">ชื่อเว็บไซต์ / ชื่อแบรนด์</label>
                  <Input
                    value={siteName}
                    onChange={(e) => {
                      brandingDirtyRef.current = true;
                      setSiteName(e.target.value);
                    }}
                    placeholder="เช่น ZZChat"
                    maxLength={80}
                    required
                  />
                  <p className="text-[11px] text-muted-foreground">
                    แสดงบนแถบเมนู หน้าล็อกอิน แท็บเบราว์เซอร์ และชื่อหัวหน้าต่างแชทของลูกค้า
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-medium text-foreground">โลโก้เว็บไซต์ & ไอคอนแท็บเบราว์เซอร์ (Favicon)</label>
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        handleUploadLogo(file);
                        e.target.value = '';
                      }
                    }}
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="h-12 w-12 rounded-xl border border-border bg-secondary/50 flex items-center justify-center overflow-hidden shrink-0 p-1">
                      {logoUrl ? (
                        <img src={logoUrl} alt="ตัวอย่างโลโก้" className="h-full w-full object-contain" />
                      ) : (
                        <span
                          className="h-full w-full rounded-lg flex items-center justify-center text-sm font-bold"
                          style={{
                            backgroundColor: normalizeHexColor(primaryColor, DEFAULT_SITE_SETTINGS.primaryColor),
                            color: getContrastForeground(normalizeHexColor(primaryColor, DEFAULT_SITE_SETTINGS.primaryColor)),
                          }}
                        >
                          {(siteName.trim().charAt(0) || 'Z').toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={uploadingLogo}
                        onClick={() => logoInputRef.current?.click()}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        {uploadingLogo ? 'กำลังปรับขนาด & อัปโหลด...' : logoUrl ? 'เปลี่ยนรูปโลโก้' : 'อัปโหลดโลโก้'}
                      </Button>
                      {logoUrl && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            brandingDirtyRef.current = true;
                            setLogoUrl(null);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          ลบโลโก้
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    รองรับ PNG (คงพื้นหลังโปร่งใส), JPG, WebP — ระบบจะย่อขนาดให้อัตโนมัติ (สูงสุด 256×256 px)
                  </p>
                  {/* Browser Tab Favicon Preview */}
                  <div className="inline-flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1.5 text-[11px] text-muted-foreground max-w-full">
                    {logoUrl ? (
                      <img src={logoUrl} alt="" className="h-3.5 w-3.5 rounded-xs object-contain shrink-0" />
                    ) : (
                      <span
                        className="h-3.5 w-3.5 rounded-xs shrink-0 inline-block"
                        style={{ backgroundColor: normalizeHexColor(primaryColor, DEFAULT_SITE_SETTINGS.primaryColor) }}
                      />
                    )}
                    <span className="truncate font-medium text-foreground">{siteName.trim() || 'ZZChat'} — Live Support</span>
                  </div>
                </div>
              </div>

              {/* Modern Unified Single Color Picker */}
              <div className="pt-5 border-t border-border space-y-2">
                <div className="text-xs font-medium text-foreground">สีธีมหลัก (ใช้ร่วมกันทั้ง Light UI และ Dark UI)</div>
                <ColorPicker
                  value={primaryColor}
                  onChange={(hex) => {
                    brandingDirtyRef.current = true;
                    setPrimaryColor(hex);
                  }}
                  defaultHex={DEFAULT_SITE_SETTINGS.primaryColor}
                />
              </div>
            </div>
          </div>

          {/* Section 2: Auto Welcome Message & Ordered Multi-Image Promo Gallery */}
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-primary" />
                  <span>ข้อความต้อนรับ & รูปภาพโปรโมชั่นอัตโนมัติ</span>
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  ส่งข้อความและชุดรูปภาพโปรโมชั่นเรียงตามลำดับให้ลูกค้าเห็นทันทีเมื่อเริ่มแชทใหม่
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={welcomeEnabled}
                  onChange={(e) => {
                    brandingDirtyRef.current = true;
                    setWelcomeEnabled(e.target.checked);
                  }}
                  className="h-4 w-4 accent-primary cursor-pointer"
                />
                <span>{welcomeEnabled ? 'เปิดใช้งานอยู่' : 'ปิดใช้งาน'}</span>
              </label>
            </div>

            <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-6 items-start">
              <div>
                <WelcomeBlocksManager
                  blocks={welcomeBlocks}
                  onChange={(next) => {
                    brandingDirtyRef.current = true;
                    setWelcomeBlocks(next);
                  }}
                  authFetch={desk.authFetch}
                  maxBlocks={MAX_WELCOME_BLOCKS}
                />
              </div>

              {/* Live Preview inside Customer Chat Bubble */}
              <div className="rounded-xl border border-border bg-background/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                  <span>ตัวอย่างลำดับที่ลูกค้าจะเห็นทันที</span>
                  <span className="font-mono tabular-nums">
                    {welcomeBlocks.filter((b) => (b.type === 'text' ? Boolean(b.content?.trim()) : Boolean(b.imageUrl))).length}/{MAX_WELCOME_BLOCKS} รายการ
                  </span>
                </div>
                {!welcomeEnabled ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    ปิดข้อความต้อนรับอัตโนมัติอยู่
                  </div>
                ) : welcomeBlocks.filter((b) => (b.type === 'text' ? Boolean(b.content?.trim()) : Boolean(b.imageUrl))).length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    เพิ่มข้อความหรือรูปภาพเพื่อแสดงตัวอย่างลำดับการส่ง
                  </div>
                ) : (
                  <div className="space-y-2 max-w-[300px]">
                    <div className="text-[11px] text-muted-foreground">{siteName.trim() || 'ZZChat'} · ทันทีที่เปิดแชท</div>
                    {welcomeBlocks.map((block, idx) => {
                      if (block.type === 'text') {
                        const text = (block.content || '').trim();
                        if (!text) return null;
                        return (
                          <div
                            key={block.id}
                            className="relative rounded-xl rounded-bl-sm border border-border bg-card px-3.5 py-2.5 text-xs text-foreground leading-relaxed whitespace-pre-wrap break-words"
                          >
                            <span className="inline-block mr-1.5 rounded bg-primary/10 text-primary px-1 py-0.2 text-[10px] font-mono tabular-nums">
                              #{idx + 1}
                            </span>
                            {text}
                          </div>
                        );
                      }
                      if (!block.imageUrl) return null;
                      return (
                        <div key={block.id} className="relative">
                          <img
                            src={block.imageUrl}
                            alt={`ตัวอย่างโปรโมชั่น ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="max-w-full max-h-44 rounded-xl border border-border object-cover"
                          />
                          <span className="absolute top-2 left-2 rounded-md bg-black/70 text-white px-1.5 py-0.5 text-[10px] font-mono tabular-nums">
                            #{idx + 1}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={savingBranding} className="w-full sm:w-auto h-10 px-5">
              {savingBranding ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าแบรนด์และข้อความต้อนรับ'}
            </Button>
          </div>
        </form>
      )}

      {/* Operations: Business Hours & Offline Away Message (Superadmin Only) */}
      {activeTab === 'operations' && isSuperadmin && (
        <form onSubmit={handleSaveOperations} className="space-y-5">
          {/* Business Hours & Offline Away Mode */}
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-primary" />
                  <span>เวลาทำการ & ข้อความนอกเวลาทำการ (Business Hours)</span>
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  สถานะปัจจุบัน:{' '}
                  <span
                    className={cn(
                      'font-semibold',
                      isWithinBusinessHours(businessHours)
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    )}
                  >
                    {!businessHours.enabled
                      ? 'เปิดรับแชทตลอด 24 ชม. (ไม่ได้เปิดจำกัดเวลาทำการ)'
                      : isWithinBusinessHours(businessHours)
                        ? 'อยู่ในเวลาทำการ'
                        : 'อยู่นอกเวลาทำการ (กำลังส่งข้อความตอบกลับอัตโนมัติ)'}
                  </span>
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={businessHours.enabled}
                  onChange={(e) => {
                    opsDirtyRef.current = true;
                    setBusinessHours((prev) => ({ ...prev, enabled: e.target.checked }));
                  }}
                  className="h-4 w-4 accent-primary cursor-pointer"
                />
                <span>{businessHours.enabled ? 'เปิดใช้ตารางเวลาทำการ' : 'ปิด (เปิดตลอด 24 ชม.)'}</span>
              </label>
            </div>

            <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-6 items-start">
              {/* Weekly Schedule Rows */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-foreground mb-2">ตารางเวลาทำการรายวัน (เวลาประเทศไทย UTC+7)</div>
                <div className="rounded-lg border border-border divide-y divide-border/70">
                  {DAY_LABELS.map((item) => {
                    const slot = businessHours.schedule.find((s) => s.day === item.day) || {
                      day: item.day,
                      enabled: false,
                      start: '09:00',
                      end: '18:00',
                    };
                    const updateDay = (patch: Partial<typeof slot>) => {
                      opsDirtyRef.current = true;
                      setBusinessHours((prev) => {
                        const exists = prev.schedule.some((s) => s.day === item.day);
                        const nextSchedule = exists
                          ? prev.schedule.map((s) => (s.day === item.day ? { ...s, ...patch } : s))
                          : [...prev.schedule, { ...slot, ...patch }];
                        return { ...prev, schedule: nextSchedule };
                      });
                    };
                    return (
                      <div
                        key={item.day}
                        className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <label className="inline-flex items-center gap-2.5 min-w-[110px] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={slot.enabled}
                            disabled={!businessHours.enabled}
                            onChange={(e) => updateDay({ enabled: e.target.checked })}
                            className="h-4 w-4 accent-primary cursor-pointer"
                          />
                          <span className={cn('font-medium', slot.enabled ? 'text-foreground' : 'text-muted-foreground')}>
                            {item.label}
                          </span>
                        </label>

                        {slot.enabled ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="time"
                              value={slot.start}
                              disabled={!businessHours.enabled}
                              onChange={(e) => updateDay({ start: e.target.value })}
                              className="h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground disabled:opacity-50"
                            />
                            <span className="text-muted-foreground">ถึง</span>
                            <input
                              type="time"
                              value={slot.end}
                              disabled={!businessHours.enabled}
                              onChange={(e) => updateDay({ end: e.target.value })}
                              className="h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground disabled:opacity-50"
                            />
                          </div>
                        ) : (
                          <span className="text-muted-foreground">หยุดทำการ</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Offline Away Message */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-foreground">ข้อความตอบกลับอัตโนมัตินอกเวลาทำการ</label>
                <Textarea
                  value={businessHours.offlineMessage}
                  onChange={(e) => {
                    opsDirtyRef.current = true;
                    setBusinessHours((prev) => ({ ...prev, offlineMessage: e.target.value }));
                  }}
                  rows={5}
                  maxLength={1000}
                  placeholder="เช่น ขณะนี้อยู่นอกเวลาทำการ ฝากข้อความไว้ได้เลยครับ ทีมงานจะติดต่อกลับทันทีเมื่อเปิดทำการ"
                />
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  เมื่อลูกค้าทักเข้ามานอกเวลาทำการ หน้าต่างแชทจะแสดงแถบแจ้งเตือนนอกเวลาทำการและส่งข้อความนี้ให้อัตโนมัติทันที
                </p>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={savingOperations} className="w-full sm:w-auto h-10 px-5">
              {savingOperations ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าเวลาทำการ'}
            </Button>
          </div>
        </form>
      )}

      {/* Widget Embed Code Snippet (Compact, zero live simulator overhead) */}
      {activeTab === 'widget' && canEmbedWidget && (() => {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const cleanTitle = (embedTitle.trim() || `${desk.siteSettings.siteName || 'ZZChat'} Support`)
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/'/g, '&#39;');
        const snippet = `<script src="${origin}/widget.js" data-theme="${embedTheme}" data-title="${cleanTitle}" async></script>`;
        return (
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Code2 className="h-4 w-4 text-primary" />
                <span>โค้ดฝังแชต Widget บนเว็บไซต์ภายนอก</span>
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                คัดลอกโค้ด 1 บรรทัดด้านล่างไปวางก่อนปิดแท็ก <code className="font-mono">&lt;/body&gt;</code> บนหน้าเว็บของคุณ (ใช้ Shadow DOM แยกสไตล์ไม่ตีกับธีมเว็บเดิม)
              </p>
            </div>
            <div className="p-4 sm:p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">ธีมเริ่มต้นของกล่องแชต</label>
                  <div className="inline-flex items-center rounded-lg bg-secondary p-1 gap-1">
                    {(['light', 'dark'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setEmbedTheme(t)}
                        className={cn(
                          'px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                          embedTheme === t ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {t === 'light' ? 'โหมดสว่าง (Light)' : 'โหมดมืด (Dark)'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">ชื่อหัวหน้าต่างแชต (ไม่บังคับ)</label>
                  <Input
                    value={embedTitle}
                    onChange={(e) => setEmbedTitle(e.target.value)}
                    placeholder={`${desk.siteSettings.siteName || 'ZZChat'} Support`}
                    maxLength={60}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">สคริปต์สำหรับนำไปแปะ (HTML)</span>
                  <Button
                    type="button"
                    size="sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(snippet);
                        setCopiedEmbed(true);
                        toast.success('คัดลอกโค้ดฝัง Widget แล้ว');
                        setTimeout(() => setCopiedEmbed(false), 2000);
                      } catch {
                        toast.error('ไม่สามารถคัดลอกได้ กรุณาคลุมดำคัดลอกเอง');
                      }
                    }}
                    className="h-8 text-xs"
                  >
                    {copiedEmbed ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedEmbed ? 'คัดลอกแล้ว' : 'คัดลอกโค้ด'}
                  </Button>
                </div>
                <pre className="rounded-lg border border-border bg-secondary/50 p-3 text-xs font-mono text-foreground overflow-x-auto whitespace-pre-wrap break-all select-all">
                  {snippet}
                </pre>
              </div>
            </div>
          </div>
        );
      })()}

      {/* FAQ Auto-Reply Tab (Accessible to both Admin & Superadmin) */}
      {activeTab === 'faqs' && <FaqManagerSection desk={desk} />}

      {/* Categories Tab */}
      {activeTab === 'categories' && canCategories && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">หมวดหมู่สำหรับคัดแยกคิวลูกค้า</h2>
              <p className="text-xs text-muted-foreground">แสดงในฟอร์มก่อนเริ่มแชทของ Customer Widget อัตโนมัติ</p>
            </div>
            <Button size="sm" onClick={() => openCatModal()} className="w-full sm:w-auto h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มหมวดหมู่
            </Button>
          </div>
          <div className="divide-y divide-border/70">
            {desk.categories.map((cat) => (
              <div key={cat.id} className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-secondary/35 transition-colors">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="h-2.5 w-2.5 rounded-xs shrink-0" style={{ backgroundColor: cat.color }} />
                    <span className="text-sm font-medium text-foreground truncate">{cat.name}</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5 pl-5">{cat.description || 'ไม่มีคำอธิบาย'}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button size="icon" variant="ghost" className="h-9 w-9" onClick={() => openCatModal(cat)} aria-label="แก้ไขหมวดหมู่">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-9 w-9"
                    onClick={() => setPendingDelete({ kind: 'category', id: cat.id, label: `หมวดหมู่ "${cat.name}"` })}
                    aria-label="ลบหมวดหมู่"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Customer Tags Tab */}
      {activeTab === 'tags' && canTags && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">แท็กสถานะลูกค้า (LINE OA Tags)</h2>
              <p className="text-xs text-muted-foreground">ใช้ติดป้ายกลุ่มลูกค้าในห้องแชทและกรองรายชื่อลูกค้า</p>
            </div>
            <Button size="sm" onClick={() => setTagDialog(true)} className="w-full sm:w-auto h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มแท็กใหม่
            </Button>
          </div>
          <div className="divide-y divide-border/70">
            {desk.tags.map((t) => (
              <div key={t.id} className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                  <span className="text-sm font-medium text-foreground">{t.name}</span>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-9 w-9"
                  onClick={() => setPendingDelete({ kind: 'tag', id: t.id, label: `แท็ก "${t.name}"` })}
                  aria-label="ลบแท็ก"
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Canned Responses Tab */}
      {activeTab === 'canned' && canCanned && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">ข้อความตอบกลับด่วน (Canned Responses)</h2>
              <p className="text-xs text-muted-foreground">
                พิมพ์เครื่องหมาย <span className="font-mono text-foreground">/</span> ในช่องแชท Inbox เพื่อแทรกทันที
              </p>
            </div>
            <Button size="sm" onClick={() => openCannedModal()} className="w-full sm:w-auto h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มข้อความด่วน
            </Button>
          </div>
          <div className="divide-y divide-border/70">
            {desk.cannedResponses.map((c) => {
              const catName = c.categoryId ? desk.categories.find((cat) => cat.id === c.categoryId)?.name : 'ใช้ได้ทุกหมวด';
              return (
                <div key={c.id} className="px-4 sm:px-5 py-3.5 flex items-start justify-between gap-3 hover:bg-secondary/35 transition-colors">
                  <div className="flex items-start gap-3 min-w-0">
                    {c.imageUrl && (
                      <img
                        src={c.imageUrl}
                        alt=""
                        className="h-11 w-11 rounded-lg border border-border object-cover shrink-0 mt-0.5"
                      />
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                        <span className="font-mono font-semibold text-primary">{c.shortcut}</span>
                        <span className="font-medium text-foreground">{c.title}</span>
                        <span className="text-xs text-muted-foreground">· {catName}</span>
                        {c.imageUrl && <span className="text-xs text-primary">· มีรูปแนบ</span>}
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap">{c.content}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button size="icon" variant="ghost" className="h-9 w-9" onClick={() => openCannedModal(c)} aria-label="แก้ไขข้อความด่วน">
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-9 w-9"
                      onClick={() => setPendingDelete({ kind: 'canned', id: c.id, label: `ข้อความด่วน "${c.shortcut} · ${c.title}"` })}
                      aria-label="ลบข้อความด่วน"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Admin + Granular Permissions Modal (uses Dialog's 100dvh scroll container, no nested scrollbars) */}
      <Dialog
        open={adminDialog}
        onClose={() => setAdminDialog(false)}
        title={editingAdmin ? 'แก้ไขบัญชีและสิทธิ์แอดมิน' : 'เพิ่มบัญชีแอดมินใหม่'}
        description="กำหนดชื่อ ชื่อนามแฝงที่ลูกค้าเห็น ชื่อผู้ใช้ รหัสผ่าน และสิทธิ์การเข้าถึงรายบุคคล"
        className="max-w-2xl"
      >
        <form onSubmit={saveAdmin} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ชื่อ *</label>
              <Input value={admName} onChange={(e) => setAdmName(e.target.value)} required placeholder="เช่น ดา" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ชื่อนามแฝง (ที่ลูกค้าเห็น) *</label>
              <Input value={admDisplayName} onChange={(e) => setAdmDisplayName(e.target.value)} required placeholder="เช่น แอดมินดา" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ชื่อผู้ใช้ (Username) *</label>
              <Input
                type="text"
                value={admUsername}
                onChange={(e) => setAdmUsername(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="เช่น admin02"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                {editingAdmin ? 'ตั้งรหัสผ่านใหม่ (เว้นว่างหากไม่เปลี่ยน)' : 'รหัสผ่าน (อย่างน้อย 6 ตัว) *'}
              </label>
              <Input
                type="password"
                value={admPassword}
                onChange={(e) => setAdmPassword(e.target.value)}
                required={!editingAdmin}
                minLength={editingAdmin && !admPassword ? undefined : 6}
                placeholder="••••••"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">บทบาทบัญชี</label>
              <Select value={admAccountRole} onChange={(e) => setAdmAccountRole(e.target.value as AccountRole)}>
                <option value="admin">Admin (กำหนดสิทธิ์ได้)</option>
                <option value="superadmin">Superadmin (สิทธิ์เต็มระบบ)</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ตำแหน่งงาน</label>
              <Input value={admRole} onChange={(e) => setAdmRole(e.target.value)} placeholder="เจ้าหน้าที่ซัพพอร์ต" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">สถานะ</label>
              <Select value={admStatus} onChange={(e) => setAdmStatus(e.target.value as AdminStatus)}>
                <option value="online">พร้อมรับแชต</option>
                <option value="busy">ติดแชต</option>
                <option value="offline">ออฟไลน์</option>
              </Select>
            </div>
          </div>

          {/* Assigned Categories */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">หมวดหมู่ที่รับผิดชอบ</label>
            <div className="grid grid-cols-2 gap-2">
              {desk.categories.map((cat) => {
                const checked = admCats.includes(cat.id);
                return (
                  <label
                    key={cat.id}
                    className="flex items-center gap-2 text-xs text-foreground cursor-pointer rounded-lg border border-border px-2.5 py-2 hover:bg-secondary/50"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setAdmCats((prev) => (prev.includes(cat.id) ? prev.filter((id) => id !== cat.id) : [...prev, cat.id]))
                      }
                      className="accent-primary"
                    />
                    <span className="truncate">{cat.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Granular 11 Permissions */}
          {admAccountRole === 'admin' ? (
            <div className="space-y-2 pt-1">
              <label className="text-xs font-semibold text-foreground">กำหนดสิทธิ์รายบุคคล (Granular Permissions)</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PERMISSION_ITEMS.map((perm) => (
                  <label
                    key={perm.key}
                    className="flex items-start gap-2.5 rounded-lg border border-border p-2.5 cursor-pointer hover:bg-secondary/40 transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(admPerms[perm.key])}
                      onChange={(e) => setAdmPerms((prev) => ({ ...prev, [perm.key]: e.target.checked }))}
                      className="mt-0.5 accent-primary"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{perm.label}</div>
                      <div className="text-[11px] text-muted-foreground">{perm.hint}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-accent/60 p-3 text-xs text-foreground">
              บัญชีระดับ <strong>Superadmin</strong> ได้รับสิทธิ์เต็มระบบทุกหมวดหมู่ รวมถึงการเพิ่ม/ลบ/กำหนดสิทธิ์แอดมินทั้งหมดโดยอัตโนมัติ
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="outline" disabled={savingModal} onClick={() => setAdminDialog(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={savingModal}>
              {savingModal ? 'กำลังบันทึก...' : 'บันทึกบัญชีแอดมิน'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Category Dialog */}
      <Dialog open={catDialog} onClose={() => setCatDialog(false)} title={editingCat ? 'แก้ไขหมวดหมู่' : 'เพิ่มหมวดหมู่ใหม่'}>
        <form onSubmit={saveCategory} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">ชื่อหมวดหมู่ *</label>
            <Input value={catName} onChange={(e) => setCatName(e.target.value)} required placeholder="เช่น สอบถามข้อมูลสินค้า" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">คำอธิบายสั้น</label>
            <Input value={catDesc} onChange={(e) => setCatDesc(e.target.value)} placeholder="รายละเอียดสั้นสำหรับทีมงาน" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">สีประจำหมวด</label>
            <div className="flex items-center gap-2">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`เลือกสีหมวดหมู่ ${hex}`}
                  aria-pressed={catColor === hex}
                  onClick={() => setCatColor(hex)}
                  className={cn(
                    'h-8 w-8 rounded-md cursor-pointer transition-transform',
                    catColor === hex ? 'ring-2 ring-offset-2 ring-ring ring-offset-card scale-105' : ''
                  )}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={savingModal} onClick={() => setCatDialog(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={savingModal}>
              {savingModal ? 'กำลังบันทึก...' : 'บันทึก'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Tag Dialog */}
      <Dialog open={tagDialog} onClose={() => setTagDialog(false)} title="เพิ่มแท็กสถานะลูกค้าใหม่">
        <form onSubmit={saveTag} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">ชื่อแท็ก *</label>
            <Input value={tagName} onChange={(e) => setTagName(e.target.value)} required placeholder="เช่น รอจัดส่ง, สนใจอัปเกรด" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">สีแท็ก</label>
            <div className="flex items-center gap-2">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`เลือกสีแท็ก ${hex}`}
                  aria-pressed={tagColor === hex}
                  onClick={() => setTagColor(hex)}
                  className={cn(
                    'h-8 w-8 rounded-md cursor-pointer transition-transform',
                    tagColor === hex ? 'ring-2 ring-offset-2 ring-ring ring-offset-card scale-105' : ''
                  )}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={savingModal} onClick={() => setTagDialog(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={savingModal}>
              {savingModal ? 'กำลังบันทึก...' : 'บันทึกแท็ก'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Canned Response Dialog */}
      <Dialog
        open={cannedDialog}
        onClose={() => setCannedDialog(false)}
        title={editingCanned ? 'แก้ไขข้อความตอบกลับด่วน' : 'เพิ่มข้อความตอบกลับด่วน'}
        description="รองรับตัวแปรอัตโนมัติและแนบรูปภาพ (เช่น QR พร้อมเพย์ หรือตารางราคา) เพื่อส่งใน 1 คลิก"
      >
        <form onSubmit={saveCanned} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">คีย์ลัด (ขึ้นต้นด้วย /) *</label>
              <Input value={canShortcut} onChange={(e) => setCanShortcut(e.target.value)} required placeholder="/pay" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">หมวดหมู่ที่เกี่ยวข้อง</label>
              <Select value={canCatId} onChange={(e) => setCanCatId(e.target.value)}>
                <option value="">ใช้ได้ทุกหมวด</option>
                {desk.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">ชื่อหัวข้อ *</label>
            <Input value={canTitle} onChange={(e) => setCanTitle(e.target.value)} required placeholder="เช่น แจ้งเลขบัญชีและ QR ชำระเงิน" />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground">
                เนื้อหาข้อความ {canImageUrl ? '(ไม่บังคับเมื่อมีรูปแนบ)' : '*'}
              </label>
              <span className="text-[11px] text-muted-foreground">แตะตัวแปรด้านล่างเพื่อแทรก</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {CANNED_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => setCanContent((prev) => (prev ? `${prev} ${v.token}` : v.token))}
                  title={v.hint}
                  className="px-2 py-1 rounded-md border border-border bg-secondary/50 hover:bg-secondary text-[11px] font-mono text-foreground cursor-pointer transition-colors"
                >
                  {v.token}
                </button>
              ))}
            </div>
            <Textarea
              value={canContent}
              onChange={(e) => setCanContent(e.target.value)}
              required={!canImageUrl}
              rows={4}
              placeholder="เช่น สวัสดีครับคุณ {{ชื่อลูกค้า}} แอดมิน {{ชื่อแอดมิน}} ขออนุญาตแจ้งรายละเอียดครับ"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">รูปภาพแนบพร้อมข้อความ (ไม่บังคับ)</label>
            <input
              ref={cannedImgInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  handleUploadCannedImage(file);
                  e.target.value = '';
                }
              }}
            />
            {canImageUrl ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-secondary/30 p-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <img src={canImageUrl} alt="รูปแนบข้อความด่วน" className="h-14 w-14 rounded-lg border border-border object-cover shrink-0" />
                  <span className="text-xs text-muted-foreground">รูปนี้จะถูกเตรียมส่งพร้อมข้อความอัตโนมัติใน Inbox</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploadingCannedImg}
                    onClick={() => cannedImgInputRef.current?.click()}
                  >
                    เปลี่ยนรูป
                  </Button>
                  <Button type="button" size="icon" variant="ghost" onClick={() => setCanImageUrl(null)} aria-label="ลบรูปแนบ">
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploadingCannedImg}
                onClick={() => cannedImgInputRef.current?.click()}
              >
                <ImagePlus className="h-3.5 w-3.5" />
                {uploadingCannedImg ? 'กำลังอัปโหลด...' : 'อัปโหลดรูปแนบ (เช่น QR / ตารางราคา)'}
              </Button>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={savingModal} onClick={() => setCannedDialog(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={savingModal}>
              {savingModal ? 'กำลังบันทึก...' : 'บันทึก'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Reusable Confirm Delete Dialog */}
      <Dialog
        open={Boolean(pendingDelete)}
        onClose={() => !deletingItem && setPendingDelete(null)}
        title="ยืนยันการลบรายการ"
        description="การลบนี้จะมีผลทันทีและไม่สามารถกู้คืนได้"
      >
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            ต้องการลบ <span className="font-semibold">{pendingDelete?.label}</span> ใช่หรือไม่?
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" disabled={deletingItem} onClick={() => setPendingDelete(null)}>
              ยกเลิก
            </Button>
            <Button type="button" variant="destructive" size="sm" disabled={deletingItem} onClick={handleConfirmDelete}>
              {deletingItem ? 'กำลังลบ...' : 'ยืนยันลบ'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

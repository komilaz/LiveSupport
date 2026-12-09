import { KeyRound, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../hooks/useLiveDesk.ts';
import { cn } from '../lib/utils.ts';
import type { Admin, AdminStatus } from '../shared/types.ts';
import { Button } from './ui/button.tsx';
import { Dialog } from './ui/dialog.tsx';
import { Input, Select } from './ui/input.tsx';

interface ProfileAliasModalProps {
  open: boolean;
  onClose: () => void;
  desk: LiveDeskState;
  onProfileUpdated: (admin: Admin) => void;
  onSessionRotated: (session: { token: string; admin: Admin }) => void;
  onLogout: () => void;
}

export function ProfileAliasModal({
  open,
  onClose,
  desk,
  onProfileUpdated,
  onSessionRotated,
  onLogout,
}: ProfileAliasModalProps) {
  const [tab, setTab] = useState<'profile' | 'password'>('profile');
  const [name, setName] = useState(desk.currentAdmin.name);
  const [displayName, setDisplayName] = useState(desk.currentAdmin.displayName);
  const [status, setStatus] = useState<AdminStatus>(desk.currentAdmin.status);
  const [saving, setSaving] = useState(false);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPass, setChangingPass] = useState(false);

  const wasOpenRef = useRef(false);

  // Only initialize form fields when modal transitions from closed -> open
  // so incoming WS `admins:updated` broadcasts never wipe in-progress edits.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTab('profile');
      setName(desk.currentAdmin.name);
      setDisplayName(desk.currentAdmin.displayName);
      setStatus(desk.currentAdmin.status);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    }
    wasOpenRef.current = open;
  }, [open, desk.currentAdmin]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !displayName.trim()) {
      toast.error('กรุณากรอกชื่อและชื่อนามแฝงให้ครบถ้วน');
      return;
    }
    setSaving(true);
    try {
      const res = await desk.authFetch('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), displayName: displayName.trim(), status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'บันทึกไม่สำเร็จ');
      onProfileUpdated(data.admin);
      toast.success(`อัปเดตโปรไฟล์และนามแฝง "${data.admin.displayName}" แล้ว`);
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast.error('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('รหัสผ่านใหม่และยืนยันรหัสผ่านไม่ตรงกัน');
      return;
    }
    setChangingPass(true);
    try {
      const res = await desk.authFetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
      onSessionRotated({ token: typeof data.token === 'string' ? data.token : '', admin: data.admin });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว');
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
    } finally {
      setChangingPass(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="โปรไฟล์ นามแฝง และรหัสผ่าน"
      description="จัดการชื่อ ชื่อนามแฝงที่ลูกค้าเห็นในแชต และเปลี่ยนรหัสผ่านบัญชีของคุณ"
    >
      <div className="space-y-4">
        {/* Account summary */}
        <div className="rounded-xl border border-border bg-secondary/40 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground truncate">{desk.currentAdmin.name}</div>
            <div className="text-xs text-muted-foreground truncate mt-0.5 font-mono">
              @{desk.currentAdmin.username} · {desk.currentAdmin.role}
            </div>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary shrink-0">
            {desk.currentAdmin.accountRole === 'superadmin' ? (
              <>
                <ShieldCheck className="h-4 w-4" />
                <span>Superadmin</span>
              </>
            ) : (
              <>
                <UserRound className="h-4 w-4" />
                <span>Admin</span>
              </>
            )}
          </div>
        </div>

        {/* Mode switcher */}
        <div className="grid grid-cols-2 p-1 rounded-lg bg-secondary gap-1">
          <button
            type="button"
            onClick={() => setTab('profile')}
            className={cn(
              'py-2 sm:py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
              tab === 'profile' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            ข้อมูล & ชื่อนามแฝง
          </button>
          <button
            type="button"
            onClick={() => setTab('password')}
            className={cn(
              'py-2 sm:py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5',
              tab === 'password' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>เปลี่ยนรหัสผ่าน</span>
          </button>
        </div>

        {tab === 'profile' ? (
          <form onSubmit={handleSaveProfile} className="space-y-3.5">
            <div className="space-y-1.5">
              <label htmlFor="profile-name" className="text-xs font-medium text-foreground">
                ชื่อ *
              </label>
              <Input
                id="profile-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="h-11 sm:h-10"
                placeholder="เช่น พิม"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-display-name" className="text-xs font-medium text-foreground">
                ชื่อนามแฝง (ที่ลูกค้ามองเห็นใน Widget) *
              </label>
              <Input
                id="profile-display-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                className="h-11 sm:h-10"
                placeholder="เช่น แอดมินพิม, น้องฟ้า Support"
              />
              <p className="text-[11px] text-muted-foreground">
                ตัวอย่างที่ลูกค้าเห็น:{' '}
                <span className="font-medium text-foreground">ดูแลโดย {displayName.trim() || 'เจ้าหน้าที่'}</span>
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-status" className="text-xs font-medium text-foreground">
                สถานะการรับแชต
              </label>
              <Select
                id="profile-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as AdminStatus)}
                className="h-11 sm:h-10"
              >
                <option value="online">พร้อมรับแชต (Online)</option>
                <option value="busy">ติดแชต (Busy)</option>
                <option value="offline">ออฟไลน์ (Offline)</option>
              </Select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border">
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={onLogout}>
                <LogOut className="h-4 w-4" />
                ออกจากระบบ
              </Button>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={onClose}>
                  ยกเลิก
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? 'กำลังบันทึก...' : 'บันทึกโปรไฟล์'}
                </Button>
              </div>
            </div>
          </form>
        ) : (
          <form onSubmit={handleChangePassword} className="space-y-3.5">
            <div className="space-y-1.5">
              <label htmlFor="profile-current-password" className="text-xs font-medium text-foreground">
                รหัสผ่านเดิม *
              </label>
              <Input
                id="profile-current-password"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                autoComplete="current-password"
                className="h-11 sm:h-10"
                placeholder="กรอกรหัสผ่านปัจจุบัน"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-new-password" className="text-xs font-medium text-foreground">
                รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร) *
              </label>
              <Input
                id="profile-new-password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={6}
                autoComplete="new-password"
                className="h-11 sm:h-10"
                placeholder="ตั้งรหัสผ่านใหม่"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-confirm-password" className="text-xs font-medium text-foreground">
                ยืนยันรหัสผ่านใหม่ *
              </label>
              <Input
                id="profile-confirm-password"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={6}
                autoComplete="new-password"
                className="h-11 sm:h-10"
                placeholder="กรอกรหัสผ่านใหม่อีกครั้ง"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border">
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={onLogout}>
                <LogOut className="h-4 w-4" />
                ออกจากระบบ
              </Button>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={onClose}>
                  ยกเลิก
                </Button>
                <Button type="submit" disabled={changingPass}>
                  {changingPass ? 'กำลังเปลี่ยน...' : 'ยืนยันเปลี่ยนรหัสผ่าน'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}

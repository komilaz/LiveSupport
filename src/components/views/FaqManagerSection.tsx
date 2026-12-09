import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  HelpCircle,
  Image as ImageIcon,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { cn } from '../../lib/utils.ts';
import type { FaqItem } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Textarea } from '../ui/input.tsx';
import { WelcomeImagesManager } from '../ui/WelcomeImagesManager.tsx';

export function FaqManagerSection({ desk }: { desk: LiveDeskState }) {
  const [localFaqs, setLocalFaqs] = useState<FaqItem[]>(desk.faqs);
  const [search, setSearch] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [reordering, setReordering] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Modal state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<FaqItem | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteFaq, setConfirmDeleteFaq] = useState<FaqItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setLocalFaqs(desk.faqs);
  }, [desk.faqs]);

  const query = search.trim().toLowerCase();
  const isFiltering = query.length > 0;

  const filteredFaqs = useMemo(() => {
    if (!query) return localFaqs;
    return localFaqs.filter(
      (f) => f.question.toLowerCase().includes(query) || f.answer.toLowerCase().includes(query)
    );
  }, [localFaqs, query]);

  const activeCount = useMemo(() => localFaqs.filter((f) => f.isActive).length, [localFaqs]);

  const openModal = (faq?: FaqItem) => {
    setEditingFaq(faq ?? null);
    setQuestion(faq?.question ?? '');
    setAnswer(faq?.answer ?? '');
    setImageUrls(faq?.imageUrls ? [...faq.imageUrls] : []);
    setIsActive(faq ? faq.isActive : true);
    setDialogOpen(true);
  };

  const handleSaveFaq = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanQ = question.trim();
    const cleanA = answer.trim();
    if (!cleanQ) {
      toast.error('กรุณากรอกหัวข้อคำถามที่พบบ่อย');
      return;
    }
    if (!cleanA && imageUrls.length === 0) {
      toast.error('กรุณากรอกคำตอบหรือแนบรูปภาพคำตอบอย่างน้อย 1 รายการ');
      return;
    }

    setSaving(true);
    try {
      const url = editingFaq ? `/api/faqs/${encodeURIComponent(editingFaq.id)}` : '/api/faqs';
      const method = editingFaq ? 'PATCH' : 'POST';
      const res = await desk.authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: cleanQ,
          answer: cleanA,
          imageUrls,
          isActive,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกคำถามที่พบบ่อยไม่สำเร็จ');
        return;
      }
      setDialogOpen(false);
      if (!desk.connected) await desk.refreshFaqs();
      toast.success(editingFaq ? 'อัปเดตคำถามที่พบบ่อยแล้ว' : 'เพิ่มคำถามที่พบบ่อยใหม่เรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกคำถามที่พบบ่อยได้');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (faq: FaqItem) => {
    setTogglingId(faq.id);
    const nextActive = !faq.isActive;
    setLocalFaqs((prev) => prev.map((item) => (item.id === faq.id ? { ...item, isActive: nextActive } : item)));
    try {
      const res = await desk.authFetch(`/api/faqs/${encodeURIComponent(faq.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      if (!res.ok) {
        setLocalFaqs(desk.faqs);
        toast.error('ไม่สามารถเปลี่ยนสถานะการแสดงผลได้');
        return;
      }
      if (!desk.connected) await desk.refreshFaqs();
      toast.success(nextActive ? 'เปิดแสดงคำถามนี้ให้ลูกค้าเห็นแล้ว' : 'ซ่อนคำถามนี้จากหน้าแชทลูกค้าแล้ว');
    } catch {
      setLocalFaqs(desk.faqs);
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถเปลี่ยนสถานะการแสดงผลได้');
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteFaq = async () => {
    if (!confirmDeleteFaq) return;
    setDeleting(true);
    try {
      const res = await desk.authFetch(`/api/faqs/${encodeURIComponent(confirmDeleteFaq.id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || 'ลบคำถามที่พบบ่อยไม่สำเร็จ');
        return;
      }
      setConfirmDeleteFaq(null);
      if (!desk.connected) await desk.refreshFaqs();
      toast.success('ลบคำถามที่พบบ่อยเรียบร้อยแล้ว');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถลบคำถามที่พบบ่อยได้');
    } finally {
      setDeleting(false);
    }
  };

  const persistOrder = async (nextList: FaqItem[]) => {
    const previous = localFaqs;
    setLocalFaqs(nextList);
    setReordering(true);
    try {
      const res = await desk.authFetch('/api/faqs/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: nextList.map((f) => f.id) }),
      });
      if (!res.ok) {
        setLocalFaqs(previous);
        toast.error('บันทึกลำดับคำถามไม่สำเร็จ');
        return;
      }
      if (!desk.connected) await desk.refreshFaqs();
    } catch {
      setLocalFaqs(previous);
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถบันทึกลำดับคำถามได้');
    } finally {
      setReordering(false);
    }
  };

  const moveFaq = (fromIdx: number, toIdx: number) => {
    if (
      isFiltering ||
      reordering ||
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= localFaqs.length ||
      toIdx >= localFaqs.length
    ) {
      return;
    }
    const next = [...localFaqs];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    void persistOrder(next);
  };

  const brandName = desk.siteSettings.siteName || 'ZZChat';

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {/* Header Bar */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
              <HelpCircle className="h-4 w-4 text-primary" />
              <span>คำถามที่พบบ่อย (FAQ) ตอบกลับอัตโนมัติ</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              แสดงต่อท้ายข้อความต้อนรับและรูปโปรโมชั่นทันทีเมื่อลูกค้าเริ่มแชท · ตอบกลับอัตโนมัติเฉพาะหน้าจอลูกค้าโดยไม่ส่งรบกวนห้องแชทหลังบ้าน
            </p>
          </div>
          <Button size="sm" onClick={() => openModal()} className="w-full sm:w-auto h-10 sm:h-9">
            <Plus className="h-3.5 w-3.5" />
            เพิ่มคำถามที่พบบ่อย
          </Button>
        </div>

        {/* Search & Summary Strip */}
        <div className="px-4 sm:px-5 py-3 border-b border-border/70 bg-secondary/20 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาหัวข้อหรือเนื้อหาคำตอบ..."
              className="pl-8 h-9 text-xs bg-card"
            />
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              เปิดใช้งาน <span className="font-mono tabular-nums font-semibold text-foreground">{activeCount}</span> /{' '}
              <span className="font-mono tabular-nums">{localFaqs.length}</span> ข้อ
            </span>
            <span aria-hidden="true">·</span>
            <span>{isFiltering ? 'เคลียร์ช่องค้นหาเพื่อจัดเรียงลำดับ' : 'ลากเพื่อสลับลำดับแสดงผล'}</span>
          </div>
        </div>

        {/* Empty State */}
        {localFaqs.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-3">
            <div className="mx-auto h-10 w-10 rounded-xl bg-secondary flex items-center justify-center text-muted-foreground">
              <HelpCircle className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-semibold text-foreground">ยังไม่มีรายการคำถามที่พบบ่อย</div>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                เพิ่มคำถามและคำตอบพร้อมรูปภาพประกอบ เพื่อให้ลูกค้ากดเลือกอ่านคำตอบได้ทันทีหลังเห็นข้อความต้อนรับ
              </p>
            </div>
            <Button size="sm" onClick={() => openModal()} className="h-10 sm:h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มคำถามแรก
            </Button>
          </div>
        ) : filteredFaqs.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-muted-foreground">
            ไม่พบคำถามที่ตรงกับคำค้นหา "{search.trim()}"
          </div>
        ) : (
          /* FAQ List Rows */
          <div className="divide-y divide-border/70">
            {filteredFaqs.map((faq, idx) => {
              const isDragging = !isFiltering && dragIndex === idx;
              const isOver = !isFiltering && overIndex === idx && dragIndex !== null && dragIndex !== idx;
              return (
                <div
                  key={faq.id}
                  draggable={!isFiltering}
                  onDragStart={(e) => {
                    if (isFiltering) return;
                    setDragIndex(idx);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', faq.id);
                  }}
                  onDragOver={(e) => {
                    if (isFiltering || dragIndex === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (overIndex !== idx) setOverIndex(idx);
                  }}
                  onDrop={(e) => {
                    if (isFiltering || dragIndex === null) return;
                    e.preventDefault();
                    moveFaq(dragIndex, idx);
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  className={cn(
                    'px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3 transition-colors',
                    !isFiltering && 'hover:bg-secondary/30',
                    isDragging && 'opacity-45 bg-secondary/40',
                    isOver && 'bg-accent/40 ring-1 ring-inset ring-primary/50',
                    !faq.isActive && 'opacity-70'
                  )}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {/* Order Handle & Number */}
                    <div
                      className={cn(
                        'flex items-center gap-1 pt-0.5 shrink-0 text-muted-foreground select-none',
                        !isFiltering && 'cursor-grab active:cursor-grabbing'
                      )}
                      title={isFiltering ? undefined : 'ลากเพื่อเปลี่ยนลำดับ'}
                    >
                      {!isFiltering && <GripVertical className="h-4 w-4 shrink-0" />}
                      <span className="font-mono tabular-nums text-xs font-semibold w-5 text-right text-foreground">
                        {idx + 1}.
                      </span>
                    </div>

                    {/* Question, Answer Preview & Inline Metadata */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="text-sm font-semibold text-foreground leading-snug break-words">
                        {faq.question}
                      </div>
                      {faq.answer && (
                        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2 whitespace-pre-line break-words">
                          {faq.answer}
                        </p>
                      )}
                      {/* Quiet unboxed metadata line */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className={faq.isActive ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'}>
                          {faq.isActive ? 'แสดงในแชทลูกค้า' : 'ปิดการแสดงผล'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                          <ImageIcon className="h-3 w-3" />
                          {faq.imageUrls.length > 0 ? `รูปคำตอบ ${faq.imageUrls.length} รูป` : 'ข้อความอย่างเดียว'}
                        </span>
                      </div>

                      {/* Compact Image Thumbnails Strip */}
                      {faq.imageUrls.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {faq.imageUrls.map((url, imgIdx) => (
                            <img
                              key={`${url}-${imgIdx}`}
                              src={url}
                              alt={`รูปประกอบคำตอบข้อ ${idx + 1} ลำดับ ${imgIdx + 1}`}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-12 w-12 rounded-lg border border-border object-cover bg-secondary/30"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Action Controls */}
                  <div className="flex items-center justify-between sm:justify-end gap-1.5 pl-8 sm:pl-0 shrink-0">
                    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground mr-1 cursor-pointer select-none min-h-[40px] sm:min-h-0">
                      <input
                        type="checkbox"
                        checked={faq.isActive}
                        disabled={togglingId === faq.id}
                        onChange={() => handleToggleActive(faq)}
                        className="h-4 w-4 accent-primary cursor-pointer"
                      />
                      <span>เปิดแสดง</span>
                    </label>

                    {!isFiltering && (
                      <>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-10 w-10 sm:h-8 sm:w-8"
                          disabled={idx === 0 || reordering}
                          onClick={() => moveFaq(idx, idx - 1)}
                          title="เลื่อนขึ้น"
                          aria-label="เลื่อนลำดับขึ้น"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-10 w-10 sm:h-8 sm:w-8"
                          disabled={idx === localFaqs.length - 1 || reordering}
                          onClick={() => moveFaq(idx, idx + 1)}
                          title="เลื่อนลง"
                          aria-label="เลื่อนลำดับลง"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )}

                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-10 w-10 sm:h-8 sm:w-8"
                      onClick={() => openModal(faq)}
                      title="แก้ไข"
                      aria-label="แก้ไขคำถามที่พบบ่อย"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-10 w-10 sm:h-8 sm:w-8"
                      onClick={() => setConfirmDeleteFaq(faq)}
                      title="ลบ"
                      aria-label="ลบคำถามที่พบบ่อย"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit FAQ Modal (uses Dialog's own 100dvh scroll container to prevent double scrollbars) */}
      <Dialog
        open={dialogOpen}
        onClose={() => !saving && setDialogOpen(false)}
        title={editingFaq ? 'แก้ไขคำถามที่พบบ่อย (FAQ)' : 'เพิ่มคำถามที่พบบ่อยใหม่'}
        description="กำหนดหัวข้อคำถาม คำตอบอัตโนมัติ และรูปภาพประกอบคำตอบที่ลูกค้าจะได้รับทันทีเมื่อกดเลือก"
        className="max-w-3xl"
      >
        <form onSubmit={handleSaveFaq} className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-5 items-start">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">หัวข้อคำถามที่แสดงให้ลูกค้ากดเลือก *</label>
                <Input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  maxLength={200}
                  required
                  placeholder="เช่น วิธีชำระเงินและแจ้งโอนเงิน หรือ เวลาทำการของร้าน"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">ข้อความคำตอบอัตโนมัติ</label>
                <Textarea
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="พิมพ์คำตอบที่จะส่งให้ลูกค้าอัตโนมัติทันทีที่กดเลือกคำถามนี้ (รองรับการขึ้นบรรทัดใหม่)"
                />
              </div>

              <WelcomeImagesManager
                images={imageUrls}
                onChange={setImageUrls}
                authFetch={desk.authFetch}
                maxImages={6}
                label="รูปภาพประกอบคำตอบ (ไม่บังคับ · รองรับหลายรูป)"
                helperText={`ลากสลับลำดับรูปภาพคำตอบได้ตามต้องการ (ระบบจะแสดงเรียง 1 → ${imageUrls.length})`}
                uploadToastSuffix=""
              />

              <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 accent-primary cursor-pointer"
                />
                <span>เปิดแสดงคำถามนี้ให้ลูกค้าเลือกในหน้าแชททันที</span>
              </label>
            </div>

            {/* Live Customer Auto-Reply Preview */}
            <div className="rounded-xl border border-border bg-background/60 p-4 space-y-3">
              <div className="text-[11px] font-medium text-muted-foreground">
                ตัวอย่างการตอบกลับอัตโนมัติบนหน้าจอลูกค้า
              </div>
              {!question.trim() && !answer.trim() && imageUrls.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  กรอกหัวข้อ คำตอบ หรือเพิ่มรูปภาพเพื่อดูตัวอย่าง
                </div>
              ) : (
                <div className="space-y-2.5">
                  {/* Customer Selected Question Bubble */}
                  {question.trim() && (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-xl rounded-br-sm bg-primary text-primary-foreground px-3 py-2 text-xs leading-relaxed break-words">
                        {question.trim()}
                      </div>
                    </div>
                  )}

                  {/* Auto-Reply Answer Bubble + Images */}
                  {(answer.trim() || imageUrls.length > 0) && (
                    <div className="space-y-1.5 max-w-[92%]">
                      <div className="text-[11px] text-muted-foreground">
                        {brandName} · ตอบกลับอัตโนมัติ
                      </div>
                      {answer.trim() && (
                        <div className="rounded-xl rounded-bl-sm border border-border bg-card px-3 py-2 text-xs text-foreground leading-relaxed whitespace-pre-wrap break-words">
                          {answer.trim()}
                        </div>
                      )}
                      {imageUrls.map((url, imgIdx) => (
                        <div key={`${url}-${imgIdx}`} className="relative">
                          <img
                            src={url}
                            alt={`ตัวอย่างรูปคำตอบ ${imgIdx + 1}`}
                            referrerPolicy="no-referrer"
                            className="max-w-full max-h-40 rounded-xl border border-border object-cover"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setDialogOpen(false)}
              className="h-10 sm:h-9"
            >
              ยกเลิก
            </Button>
            <Button type="submit" disabled={saving} className="h-10 sm:h-9 px-5">
              {saving ? 'กำลังบันทึก...' : editingFaq ? 'บันทึกการแก้ไข' : 'เพิ่มคำถามที่พบบ่อย'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Confirm Delete FAQ Dialog */}
      <Dialog
        open={Boolean(confirmDeleteFaq)}
        onClose={() => !deleting && setConfirmDeleteFaq(null)}
        title="ยืนยันการลบคำถามที่พบบ่อย"
        description="คำถามนี้จะถูกลบออกจากหน้าแชตลูกค้าทันทีและไม่สามารถกู้คืนได้"
      >
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            ต้องการลบคำถาม <span className="font-semibold">"{confirmDeleteFaq?.question}"</span> ใช่หรือไม่?
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" disabled={deleting} onClick={() => setConfirmDeleteFaq(null)}>
              ยกเลิก
            </Button>
            <Button type="button" variant="destructive" size="sm" disabled={deleting} onClick={handleDeleteFaq}>
              {deleting ? 'กำลังลบ...' : 'ยืนยันลบ'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

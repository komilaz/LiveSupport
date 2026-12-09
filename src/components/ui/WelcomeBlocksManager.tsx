import { ArrowDown, ArrowUp, GripVertical, ImagePlus, MessageSquarePlus, Trash2, UploadCloud } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { prepareImageForLine } from '../../lib/lineImagePrep.ts';
import { cn } from '../../lib/utils.ts';
import { MAX_WELCOME_BLOCKS, type WelcomeBlock } from '../../shared/types.ts';
import { Button } from './button.tsx';
import { Textarea } from './input.tsx';

interface WelcomeBlocksManagerProps {
  blocks: WelcomeBlock[];
  onChange: (nextBlocks: WelcomeBlock[]) => void;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  maxBlocks?: number;
}

function makeBlockId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function WelcomeBlocksManager({
  blocks,
  onChange,
  authFetch,
  maxBlocks = MAX_WELCOME_BLOCKS,
}: WelcomeBlocksManagerProps) {
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Keep latest blocks ref so concurrent edits during async image upload are never overwritten (fixes stale closure)
  const blocksRef = useRef<WelcomeBlock[]>(blocks);
  useEffect(() => {
    blocksRef.current = blocks;
  }, [blocks]);

  const remaining = Math.max(0, maxBlocks - blocks.length);
  const atLimit = remaining <= 0;

  const addTextBlock = () => {
    if (atLimit) {
      toast.error(`เพิ่มข้อความและรูปภาพรวมกันได้สูงสุด ${maxBlocks} รายการ`);
      return;
    }
    onChange([...blocks, { id: makeBlockId('wb_txt'), type: 'text', content: '' }]);
  };

  const uploadImageFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) =>
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.type)
    );
    if (files.length === 0) {
      toast.error('กรุณาเลือกไฟล์รูปภาพ PNG, JPG, WebP หรือ GIF เท่านั้น');
      return;
    }

    const slots = maxBlocks - blocksRef.current.length;
    if (slots <= 0) {
      toast.error(`ข้อความและรูปภาพรวมกันได้สูงสุด ${maxBlocks} รายการ`);
      return;
    }

    const batch = files.slice(0, slots);
    if (files.length > slots) {
      toast.info(`เพิ่มได้อีก ${slots} รายการ (รวมข้อความและรูปภาพสูงสุด ${maxBlocks} รายการ)`);
    }

    setUploadingCount(batch.length);
    const added: WelcomeBlock[] = [];
    try {
      for (const file of batch) {
        // Prepare JPEG/PNG <= 1MB so welcome images also work reliably on LINE Welcome on Follow
        const readyFile = await prepareImageForLine(file);
        const fd = new FormData();
        fd.append('file', readyFile);
        fd.append('purpose', 'branding');
        const res = authFetch
          ? await authFetch('/api/uploads', { method: 'POST', body: fd })
          : await fetch('/api/uploads', {
              method: 'POST',
              body: fd,
              credentials: 'same-origin',
              headers: { 'X-Requested-With': 'ZZChat' },
            });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(`${file.name}: ${data.error || 'อัปโหลดไม่สำเร็จ'}`);
          continue;
        }
        if (typeof data.url === 'string') {
          added.push({ id: makeBlockId('wb_img'), type: 'image', imageUrl: data.url });
        }
      }
      if (added.length > 0) {
        const latest = blocksRef.current;
        const merged = [...latest, ...added].slice(0, maxBlocks);
        blocksRef.current = merged;
        onChange(merged);
        toast.success(`เพิ่มรูปภาพ ${added.length} รายการแล้ว (กดบันทึกเพื่อปรับใช้)`);
      }
    } catch {
      toast.error('อัปโหลดรูปภาพไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setUploadingCount(0);
    }
  };

  const handleDropZoneDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragIndex !== null || atLimit) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setIsFileDragging(true);
  };

  const handleDropZoneDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragIndex !== null) return;
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsFileDragging(false);
  };

  const handleDropZoneDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragIndex !== null) return;
    e.preventDefault();
    setIsFileDragging(false);
    if (atLimit) {
      toast.error(`ครบสูงสุด ${maxBlocks} รายการแล้ว`);
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      uploadImageFiles(e.dataTransfer.files);
    }
  };

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= blocks.length || toIdx >= blocks.length) return;
    const next = [...blocks];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onChange(next);
  };

  const updateText = (idx: number, content: string) => {
    const next = blocks.map((b, i) => (i === idx ? { ...b, content } : b));
    onChange(next);
  };

  const removeItem = (idx: number) => {
    onChange(blocks.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-3.5">
      {/* Header + Counter + Quick Add Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-foreground">
            ลำดับข้อความต้อนรับ & รูปภาพโปรโมชั่น (ผสมกันได้สูงสุด {maxBlocks} รายการ)
          </div>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            ลากวางเพื่อสลับลำดับการแสดงผล หรือใช้ปุ่มขึ้น/ลงบนมือถือ ระบบจะส่งเรียงตามลำดับ #1 → #{Math.max(1, blocks.length)}
          </p>
        </div>
        <span
          className={cn(
            'font-mono tabular-nums text-xs px-2 py-0.5 rounded-md border',
            atLimit
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-semibold'
              : 'border-border bg-secondary/40 text-muted-foreground'
          )}
        >
          {blocks.length} / {maxBlocks} รายการ
        </span>
      </div>

      {/* Add Actions */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={atLimit}
          onClick={addTextBlock}
          className="h-9"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          เพิ่มข้อความ
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={atLimit || uploadingCount > 0}
          onClick={() => inputRef.current?.click()}
          className="h-9"
        >
          <ImagePlus className="h-3.5 w-3.5" />
          {uploadingCount > 0 ? `กำลังอัปโหลด ${uploadingCount} รูป...` : 'เพิ่มรูปภาพ'}
        </Button>
        {atLimit && (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">
            ครบ {maxBlocks} รายการแล้ว (ลบรายการเดิมหากต้องการเพิ่มใหม่)
          </span>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            uploadImageFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* File Dropzone (only shown while slots remain) */}
      {!atLimit && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => uploadingCount === 0 && inputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && uploadingCount === 0) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={handleDropZoneDragOver}
          onDragLeave={handleDropZoneDragLeave}
          onDrop={handleDropZoneDrop}
          className={cn(
            'rounded-xl border-2 border-dashed px-4 py-3.5 text-center transition-colors cursor-pointer select-none',
            isFileDragging
              ? 'border-primary bg-accent/60'
              : 'border-border bg-secondary/20 hover:bg-secondary/45 hover:border-primary/50',
            uploadingCount > 0 && 'opacity-70 cursor-wait'
          )}
        >
          <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            {isFileDragging ? (
              <UploadCloud className="h-4 w-4 text-primary shrink-0" />
            ) : (
              <ImagePlus className="h-4 w-4 text-muted-foreground shrink-0" />
            )}
            <span>
              {isFileDragging
                ? 'ปล่อยไฟล์รูปภาพที่นี่เพื่อเพิ่มในรายการ'
                : `ลากไฟล์รูปภาพมาวางที่นี่ หรือกดปุ่มด้านบน (เพิ่มได้อีก ${remaining} รายการ)`}
            </span>
          </div>
        </div>
      )}

      {/* Reorderable Mixed List */}
      {blocks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
          ยังไม่มีข้อความหรือรูปภาพต้อนรับ กด "เพิ่มข้อความ" หรือ "เพิ่มรูปภาพ" ด้านบนได้เลย (สูงสุด {maxBlocks} รายการ)
        </div>
      ) : (
        <div className="space-y-2.5">
          {blocks.map((block, idx) => {
            const isDragging = dragIndex === idx;
            const isOver = overIndex === idx && dragIndex !== null && dragIndex !== idx;
            return (
              <div
                key={block.id}
                draggable
                onDragStart={(e) => {
                  // Do not hijack text selection inside textarea
                  if ((e.target as HTMLElement)?.tagName === 'TEXTAREA') {
                    e.preventDefault();
                    return;
                  }
                  setDragIndex(idx);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(idx));
                }}
                onDragOver={(e) => {
                  if (dragIndex === null) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overIndex !== idx) setOverIndex(idx);
                }}
                onDrop={(e) => {
                  if (dragIndex === null) return;
                  e.preventDefault();
                  moveItem(dragIndex, idx);
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                className={cn(
                  'rounded-xl border bg-card overflow-hidden transition-all',
                  isDragging && 'opacity-45 scale-[0.99]',
                  isOver ? 'border-primary ring-2 ring-primary/40' : 'border-border'
                )}
              >
                {/* Item Header Bar */}
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/70 bg-secondary/35 cursor-grab active:cursor-grabbing select-none">
                  <div className="flex items-center gap-2 min-w-0">
                    <GripVertical className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="font-mono tabular-nums text-xs font-semibold text-foreground">#{idx + 1}</span>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium',
                        block.type === 'text'
                          ? 'bg-primary/10 text-primary'
                          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      )}
                    >
                      {block.type === 'text' ? 'ข้อความ' : 'รูปภาพ'}
                    </span>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, idx - 1)}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30 cursor-pointer"
                      title="เลื่อนขึ้น"
                      aria-label="เลื่อนลำดับขึ้น"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === blocks.length - 1}
                      onClick={() => moveItem(idx, idx + 1)}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30 cursor-pointer"
                      title="เลื่อนลง"
                      aria-label="เลื่อนลำดับลง"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeItem(idx)}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive cursor-pointer"
                      title="ลบรายการนี้"
                      aria-label="ลบรายการนี้"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Item Content */}
                <div className="p-3">
                  {block.type === 'text' ? (
                    <Textarea
                      value={block.content ?? ''}
                      onChange={(e) => updateText(idx, e.target.value)}
                      rows={2}
                      maxLength={2000}
                      placeholder="พิมพ์ข้อความต้อนรับหรือโปรโมชั่นที่ต้องการส่ง..."
                      className="text-xs sm:text-sm"
                    />
                  ) : (
                    <div className="flex items-center gap-3">
                      <div className="h-24 w-32 rounded-lg border border-border bg-secondary/20 overflow-hidden shrink-0">
                        <img
                          src={block.imageUrl}
                          alt={`รูปต้อนรับลำดับที่ ${idx + 1}`}
                          referrerPolicy="no-referrer"
                          draggable={false}
                          className="h-full w-full object-cover select-none"
                        />
                      </div>
                      <div className="text-[11px] text-muted-foreground min-w-0">
                        <p className="font-medium text-foreground">รูปภาพโปรโมชั่น / ต้อนรับ</p>
                        <p className="mt-0.5">ลากแถบหัวการ์ดด้านบนเพื่อสลับตำแหน่งกับข้อความหรือรูปอื่นได้อิสระ</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

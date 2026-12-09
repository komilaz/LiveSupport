import { ArrowLeft, ArrowRight, GripVertical, ImagePlus, Trash2, UploadCloud } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { prepareImageForLine } from '../../lib/lineImagePrep.ts';
import { cn } from '../../lib/utils.ts';

interface WelcomeImagesManagerProps {
  images: string[];
  onChange: (nextImages: string[]) => void;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  maxImages?: number;
  label?: string;
  helperText?: string;
  uploadToastSuffix?: string;
}

export function WelcomeImagesManager({
  images,
  onChange,
  authFetch,
  maxImages = 10,
  label = 'รูปภาพต้อนรับ / โปรโมชั่น (รองรับหลายรูป · ลากวางเพื่ออัปโหลดและจัดเรียง)',
  helperText,
  uploadToastSuffix = ' (กดบันทึกเพื่อปรับใช้)',
}: WelcomeImagesManagerProps) {
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const imagesRef = useRef<string[]>(images);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  const uploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) =>
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.type)
    );
    if (files.length === 0) {
      toast.error('กรุณาเลือกไฟล์รูปภาพ PNG, JPG, WebP หรือ GIF เท่านั้น');
      return;
    }

    const remaining = maxImages - imagesRef.current.length;
    if (remaining <= 0) {
      toast.error(`อัปโหลดได้สูงสุด ${maxImages} รูปภาพ`);
      return;
    }

    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
      toast.info(`เลือกได้เพิ่มอีก ${remaining} รูป (สูงสุด ${maxImages} รูป)`);
    }

    setUploadingCount(batch.length);
    const uploadedUrls: string[] = [];
    try {
      for (const file of batch) {
        // Resize/prepare JPEG/PNG <= 1MB so FAQ & Welcome images load fast and work natively with LINE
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
          uploadedUrls.push(data.url);
        }
      }
      if (uploadedUrls.length > 0) {
        const merged = [...imagesRef.current, ...uploadedUrls].slice(0, maxImages);
        imagesRef.current = merged;
        onChange(merged);
        toast.success(`อัปโหลดรูปภาพเพิ่ม ${uploadedUrls.length} รูปแล้ว${uploadToastSuffix}`);
      }
    } catch {
      toast.error('อัปโหลดรูปภาพไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setUploadingCount(0);
    }
  };

  const handleDropZoneDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    // Only highlight dropzone for external files, not internal reorder drags
    if (dragIndex !== null) return;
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
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      uploadFiles(e.dataTransfer.files);
    }
  };

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= images.length || toIdx >= images.length) return;
    const next = [...images];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onChange(next);
  };

  const removeItem = (idx: number) => {
    onChange(images.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-foreground">{label}</label>
        <span className="font-mono tabular-nums text-[11px] text-muted-foreground">
          {images.length}/{maxImages} รูป
        </span>
      </div>

      {/* Drag-and-Drop Multi-File Upload Dropzone */}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            uploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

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
          'rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors cursor-pointer select-none',
          isFileDragging
            ? 'border-primary bg-accent/60'
            : 'border-border bg-secondary/25 hover:bg-secondary/50 hover:border-primary/50',
          uploadingCount > 0 && 'opacity-70 cursor-wait'
        )}
      >
        <div className="flex flex-col items-center justify-center gap-1.5">
          {isFileDragging ? (
            <UploadCloud className="h-6 w-6 text-primary" />
          ) : (
            <ImagePlus className="h-6 w-6 text-muted-foreground" />
          )}
          <div className="text-xs font-medium text-foreground">
            {uploadingCount > 0
              ? `กำลังอัปโหลด ${uploadingCount} รูปภาพ...`
              : isFileDragging
                ? 'ปล่อยไฟล์รูปภาพที่นี่เพื่ออัปโหลด'
                : 'ลากไฟล์รูปภาพมาวางที่นี่ หรือแตะเพื่อเลือกหลายรูป'}
          </div>
          <div className="text-[11px] text-muted-foreground">
            รองรับ PNG, JPG, WebP, GIF สูงสุดรูปละ 5 MB (จัดเรียงลำดับส่งได้สูงสุด {maxImages} รูป)
          </div>
        </div>
      </div>

      {/* Drag-and-Drop Reorderable Gallery Grid */}
      {images.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] text-muted-foreground">
            {helperText ||
              `ลากรูปภาพเพื่อสลับลำดับการส่ง หรือกดลูกศรซ้าย/ขวาบนมือถือ (ระบบจะส่งเรียงตามลำดับ 1 → ${images.length})`}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
            {images.map((url, idx) => {
              const isDragging = dragIndex === idx;
              const isOver = overIndex === idx && dragIndex !== null && dragIndex !== idx;
              return (
                <div
                  key={`${url}-${idx}`}
                  draggable
                  onDragStart={(e) => {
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
                    'group relative rounded-xl border bg-card overflow-hidden transition-all cursor-grab active:cursor-grabbing',
                    isDragging && 'opacity-45 scale-[0.98]',
                    isOver ? 'border-primary ring-2 ring-primary/40' : 'border-border'
                  )}
                >
                  {/* Top Bar: Order Number + Grip + Delete */}
                  <div className="flex items-center justify-between px-2 py-1.5 border-b border-border/70 bg-secondary/35">
                    <div className="flex items-center gap-1 text-[11px] font-mono tabular-nums font-semibold text-foreground">
                      <GripVertical className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>#{idx + 1}</span>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveItem(idx, idx - 1);
                        }}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title="เลื่อนไปก่อนหน้า"
                        aria-label="เลื่อนลำดับไปก่อนหน้า"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === images.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveItem(idx, idx + 1);
                        }}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title="เลื่อนไปลำดับถัดไป"
                        aria-label="เลื่อนลำดับไปถัดไป"
                      >
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeItem(idx);
                        }}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive cursor-pointer"
                        title="ลบรูปนี้"
                        aria-label="ลบรูปภาพนี้"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Image Preview */}
                  <div className="aspect-[4/3] w-full bg-secondary/20 overflow-hidden">
                    <img
                      src={url}
                      alt={`รูปโปรโมชั่นลำดับที่ ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      className="h-full w-full object-cover select-none"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// Prepare uploaded images for LINE Messaging API compatibility:
// LINE Image Message requires JPEG or PNG (not WebP/GIF) and preview <= 1MB.

export async function prepareImageForLine(file: File): Promise<File> {
  const mime = (file.type || '').toLowerCase();
  const isJpegOrPng = mime === 'image/jpeg' || mime === 'image/png';
  const maxSafeBytes = 900 * 1024; // stay safely under LINE's 1MB previewImageUrl cap

  if (isJpegOrPng && file.size <= maxSafeBytes) {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้'));
      el.src = objectUrl;
    });
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) return file;

    const baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
    const attempts: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1600, quality: 0.86 },
      { maxDim: 1280, quality: 0.78 },
      { maxDim: 1024, quality: 0.7 },
    ];
    let bestBlob: Blob | null = null;

    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.maxDim / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dstW, dstH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, dstW, dstH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', attempt.quality)
      );
      if (!blob) continue;
      bestBlob = blob;
      if (blob.size <= maxSafeBytes) {
        return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
      }
    }

    if (!bestBlob) return file;
    return new File([bestBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

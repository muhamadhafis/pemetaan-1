export interface CompressedPhotoResult {
  file: File;
  width: number;
  height: number;
  exifLat: number | null;
  exifLng: number | null;
}

/**
 * Extracts GPS coordinates from JPEG EXIF (APP1/GPS IFD) before canvas re-encoding strips metadata,
 * then resizes to max 1920px and compresses to WebP (with JPEG fallback).
 */
export async function compressPhotoForUpload(rawFile: File): Promise<CompressedPhotoResult> {
  const exif = await extractJpegExifGps(rawFile).catch(() => null);
  const img = await loadImage(rawFile);

  const maxSide = 1920;
  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;
  if (width > maxSide || height > maxSide) {
    const ratio = Math.min(maxSide / width, maxSide / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      file: rawFile,
      width,
      height,
      exifLat: exif?.lat ?? null,
      exifLng: exif?.lng ?? null,
    };
  }
  ctx.drawImage(img, 0, 0, width, height);

  let blob = await canvasToBlob(canvas, "image/webp", 0.82);
  let ext = ".webp";
  if (!blob || blob.type !== "image/webp") {
    blob = await canvasToBlob(canvas, "image/jpeg", 0.84);
    ext = ".jpg";
  }

  const baseName = rawFile.name.replace(/\.[^.]+$/, "") || "foto";
  const finalFile = blob ? new File([blob], baseName + ext, { type: blob.type }) : rawFile;

  return {
    file: finalFile,
    width,
    height,
    exifLat: exif?.lat ?? null,
    exifLng: exif?.lng ?? null,
  };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

// Lightweight JPEG EXIF GPS reader (reads GPSLatitudeRef/GPSLatitude/GPSLongitudeRef/GPSLongitude)
async function extractJpegExifGps(file: File): Promise<{ lat: number; lng: number } | null> {
  if (!file.type.includes("jpeg") && !file.name.toLowerCase().endsWith(".jpg") && !file.name.toLowerCase().endsWith(".jpeg")) {
    return null;
  }
  const buf = await file.slice(0, 128 * 1024).arrayBuffer();
  const view = new DataView(buf);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) return null;

  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffe1) {
      const length = view.getUint16(offset, false);
      if (offset + length > view.byteLength) return null;
      // Check "Exif\0\0"
      if (view.getUint32(offset + 2, false) !== 0x45786966) return null;
      const tiffStart = offset + 8;
      const little = view.getUint16(tiffStart, false) === 0x4949;
      const ifd0Offset = view.getUint32(tiffStart + 4, little);
      const gpsIfdRel = findTagUint32(view, tiffStart, tiffStart + ifd0Offset, 0x8825, little);
      if (!gpsIfdRel) return null;
      return parseGpsIfd(view, tiffStart, tiffStart + gpsIfdRel, little);
    } else if ((marker & 0xff00) !== 0xff00) {
      break;
    } else {
      const size = view.getUint16(offset, false);
      if (size < 2) break;
      offset += size;
    }
  }
  return null;
}

function findTagUint32(view: DataView, tiffStart: number, ifdOffset: number, targetTag: number, little: boolean): number | null {
  if (ifdOffset + 2 > view.byteLength) return null;
  const count = view.getUint16(ifdOffset, little);
  for (let i = 0; i < count; i++) {
    const entry = ifdOffset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    if (view.getUint16(entry, little) === targetTag) {
      return view.getUint32(entry + 8, little);
    }
  }
  void tiffStart;
  return null;
}

function parseGpsIfd(view: DataView, tiffStart: number, gpsOffset: number, little: boolean): { lat: number; lng: number } | null {
  if (gpsOffset + 2 > view.byteLength) return null;
  const count = view.getUint16(gpsOffset, little);
  let latRef = "";
  let lngRef = "";
  let latVals: number[] | null = null;
  let lngVals: number[] | null = null;

  const readRationals3 = (relOffset: number): number[] | null => {
    const pos = tiffStart + relOffset;
    if (pos + 24 > view.byteLength) return null;
    const out: number[] = [];
    for (let j = 0; j < 3; j++) {
      const num = view.getUint32(pos + j * 8, little);
      const den = view.getUint32(pos + j * 8 + 4, little);
      if (den === 0) return null;
      out.push(num / den);
    }
    return out;
  };

  for (let i = 0; i < count; i++) {
    const entry = gpsOffset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, little);
    if (tag === 0x0001) latRef = String.fromCharCode(view.getUint8(entry + 8));
    else if (tag === 0x0003) lngRef = String.fromCharCode(view.getUint8(entry + 8));
    else if (tag === 0x0002) latVals = readRationals3(view.getUint32(entry + 8, little));
    else if (tag === 0x0004) lngVals = readRationals3(view.getUint32(entry + 8, little));
  }

  if (!latVals || !lngVals) return null;
  let lat = latVals[0] + latVals[1] / 60 + latVals[2] / 3600;
  let lng = lngVals[0] + lngVals[1] / 60 + lngVals[2] / 3600;
  if (latRef === "S") lat = -lat;
  if (lngRef === "W") lng = -lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) return null;
  return { lat, lng };
}

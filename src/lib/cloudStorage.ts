import { del, issueSignedToken, presignUrl, put } from '@vercel/blob';
import { ensureMediaTable, query } from '../database';

export const PRIVATE_URL_TTL_SECONDS = 5 * 60;

function getBlobTokenOrNull(): string | null {
  return process.env.BLOB_READ_WRITE_TOKEN?.trim() || null;
}

function getBlobToken(): string {
  const token = getBlobTokenOrNull();
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN belum dikonfigurasi');
  }
  return token;
}

function getPublicBaseUrl(): string {
  const configured = process.env.PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '').replace(/\/api$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return `http://localhost:${process.env.PORT || 3001}`;
}

let mediaTableReady = false;
async function ensureMediaReady() {
  if (mediaTableReady) return;
  await ensureMediaTable();
  mediaTableReady = true;
}

const DB_FILE_URL_REGEX = /\/api\/storage\/files\/(\d+)(?:\?.*)?$/;

export async function readStoredFile(id: string | number) {
  await ensureMediaReady();
  const rows = await query<any[]>(
    'SELECT id, content_type, data FROM media_files WHERE id = ? LIMIT 1',
    [id],
  );
  const row = rows?.[0];
  if (!row) return null;
  return { contentType: String(row.content_type), data: Buffer.from(row.data) };
}

export interface UploadFileParams {
  pathname: string;
  body: Buffer;
  contentType: string;
  access: 'public' | 'private';
}

export async function uploadFile({ pathname, body, contentType, access }: UploadFileParams) {
  if (!pathname || !Buffer.isBuffer(body) || !contentType) {
    throw new TypeError('pathname, Buffer body, dan contentType wajib diisi');
  }
  if (access !== 'public' && access !== 'private') {
    throw new TypeError('access harus bernilai public atau private');
  }

  const token = getBlobTokenOrNull();
  if (token) {
    return put(pathname, body, {
      access,
      addRandomSuffix: true,
      allowOverwrite: true,
      contentType,
      token,
    });
  }

  // Fallback: simpan gambar langsung di database agar upload tetap berfungsi tanpa Vercel Blob
  if (access === 'private') {
    throw new Error('BLOB_READ_WRITE_TOKEN belum dikonfigurasi');
  }
  await ensureMediaReady();
  const result = await query<{ insertId: number }>(
    'INSERT INTO media_files (pathname, content_type, data) VALUES (?, ?, ?)',
    [pathname, contentType, body],
  );
  const id = Number(result?.insertId);
  if (!id) {
    throw new Error('Gagal menyimpan gambar ke database');
  }
  return {
    pathname,
    url: `${getPublicBaseUrl()}/api/storage/files/${id}`,
  };
}

export function isVercelBlobUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

export async function deleteFileByUrl(url: string | null | undefined): Promise<void> {
  if (!url) return;
  const dbMatch = url.match(DB_FILE_URL_REGEX);
  if (dbMatch) {
    try {
      await query('DELETE FROM media_files WHERE id = ?', [dbMatch[1]]);
    } catch {
      // Abaikan error hapus agar tidak mengganggu alur utama
    }
    return;
  }
  if (!isVercelBlobUrl(url)) return;
  try {
    await del(url, { token: getBlobToken() });
  } catch {
    // Abaikan error hapus blob lama agar tidak mengganggu alur utama update profil
  }
}

export async function createSecureDownloadUrl(pathname: string): Promise<string> {
  if (!pathname) {
    throw new TypeError('pathname wajib diisi');
  }

  const validUntil = Date.now() + PRIVATE_URL_TTL_SECONDS * 1000;
  const signedToken = await issueSignedToken({
    token: getBlobToken(),
    pathname,
    operations: ['get'],
    validUntil,
  });
  const { presignedUrl } = await presignUrl(signedToken, {
    operation: 'get',
    pathname,
    access: 'private',
    validUntil,
    useCache: false,
  });

  return presignedUrl;
}

export default {
  PRIVATE_URL_TTL_SECONDS,
  createSecureDownloadUrl,
  deleteFileByUrl,
  isVercelBlobUrl,
  readStoredFile,
  uploadFile,
};

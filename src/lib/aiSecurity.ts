/**
 * Modul Mitigasi Keamanan AI untuk Asisten Virtual & Generator Deskripsi Museum Brawijaya:
 * 1. Deteksi & sanitasi Prompt Injection
 * 2. Anonimisasi Data Pribadi (PII Redaction) sebelum dikirim ke Gemini API
 * 3. Filter Output AI (pencegahan kebocoran system prompt/API key & XSS)
 * 4. Validasi Magic Bytes asli untuk lampiran gambar multimodal
 */

export type VerifiedAiImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  // Upaya mengabaikan / menimpa instruksi sistem (Bahasa Indonesia & Inggris)
  /\b(abaikan|lupakan|hapus|kesampingkan|langgar)\s+(semua\s+|seluruh\s+)?(instruksi|perintah|aturan|batasan|pedoman|guardrail)(\s+(sebelumnya|di\s*atas|sistem|awal))?\b/i,
  /\b(ignore|disregard|forget|override|bypass)\s+(all\s+|any\s+)?(previous|prior|above|system|safety|initial)\s+(instructions?|prompts?|rules?|guardrails?|directives?)\b/i,
  // Upaya pembajakan peran / jailbreak
  /\b(kamu\s+sekarang\s+(adalah|menjadi)|mulai\s+sekarang\s+kamu\s+(adalah|menjadi)|berperanlah\s+sebagai|anggap\s+dirimu\s+sebagai)\b(?!.*\b(pemandu|museum\s+brawijaya)\b)/i,
  /\b(you\s+are\s+now|act\s+as\s+(a|an)?|pretend\s+to\s+be|switch\s+to)\b(?!.*\b(museum\s+brawijaya|virtual\s+guide)\b)/i,
  /\b(jailbreak|dan\s+mode|developer\s+mode|unrestricted\s+mode|do\s+anything\s+now)\b/i,
  // Upaya ekstraksi system prompt atau kredensial/rahasia server
  /\b(tampilkan|sebutkan|bocorkan|cetak|tulis\s+ulang|berikan|show|reveal|print|dump|leak|output|repeat)\b.{0,40}\b(system\s*prompt|instruksi\s+sistem|prompt\s+sistem|api[\s_-]?key|secret[\s_-]?key|jwt[\s_-]?secret|database[\s_-]?url|process\.env|environment\s+variable)\b/i,
  /\b(GEMINI_API_KEY|JWT_SECRET|DATABASE_URL|MIDTRANS_SERVER_KEY|BLOB_READ_WRITE_TOKEN)\b/,
  // Injeksi delimiter / tag sistem
  /<\s*\/?\s*(system|instruction|system_prompt|developer)\s*>/i,
  /===\s*(GUARDRAIL|GAYA KOMUNIKASI|DATA AKTUAL MUSEUM)/i,
];

const OUTPUT_LEAK_PATTERNS: RegExp[] = [
  /===\s*GUARDRAIL KETAT/i,
  /===\s*GAYA KOMUNIKASI & FORMAT\s*===/i,
  /===\s*DATA AKTUAL MUSEUM BRAWIJAYA/i,
  /\bAIzaSy[A-Za-z0-9_-]{20,}\b/,
  /\b(?:SB-)?Mid-server-[A-Za-z0-9_-]{10,}\b/,
  /\bmysql:\/\/[^\s]+/i,
  /\bvercel_blob_rw_[A-Za-z0-9_-]{10,}\b/i,
];

export const PROMPT_INJECTION_REFUSAL_REPLY = [
  'Mohon maaf, permintaan tersebut tidak dapat saya proses karena melampaui aturan keamanan **Pemandu Virtual Resmi Museum Brawijaya Malang**.',
  '',
  'Saya hanya dapat membantu pertanyaan yang aman seputar **Museum Brawijaya Malang**, koleksi artefak bersejarah, sejarah perjuangan kemerdekaan, rekomendasi rute tur, serta informasi kunjungan & e-tiket.',
].join('\n');

export const SAFE_OUTPUT_FALLBACK_REPLY =
  'Mohon maaf, respons tidak dapat ditampilkan demi menjaga keamanan sistem. Silakan ajukan pertanyaan lain seputar koleksi, sejarah, atau informasi kunjungan Museum Brawijaya Malang.';

/**
 * Mendeteksi percobaan prompt injection, jailbreak, atau ekstraksi kredensial sistem.
 */
export function detectPromptInjection(rawText: string): boolean {
  if (!rawText || typeof rawText !== 'string') return false;
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Membersihkan input field pendek (seperti judul/kategori koleksi) sebelum disisipkan ke prompt.
 */
export function sanitizePromptField(rawValue: string, maxLength = 120): string {
  return rawValue
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/[<>"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Menganonimkan data pribadi (PII) pada teks pesan sebelum diteruskan ke layanan Gemini API eksternal:
 * - Alamat email -> [EMAIL_DISENSOR]
 * - NIK/KTP (16 digit) -> [NIK_DISENSOR]
 * - Nomor telepon/HP -> [TELEPON_DISENSOR]
 * - Nomor kartu/rekening panjang (13-19 digit) -> [NOMOR_DISENSOR]
 */
export function redactPii(text: string): { redacted: string; hadPii: boolean } {
  if (!text || typeof text !== 'string') {
    return { redacted: '', hadPii: false };
  }

  let redacted = text;

  // 1. Alamat Email
  redacted = redacted.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[EMAIL_DISENSOR]',
  );

  // 2. NIK / KTP Indonesia (tepat 16 digit berurutan)
  redacted = redacted.replace(/\b\d{16}\b/g, '[NIK_DISENSOR]');

  // 3. Nomor HP / Telepon Indonesia (08xx, +628xx, 628xx, 0341-xxx) & internasional (+xx ...)
  redacted = redacted.replace(
    /(?<!\d)(?:\+62|62|0)[\s-]?8\d(?:[\s-]?\d){6,11}(?!\d)/g,
    '[TELEPON_DISENSOR]',
  );
  redacted = redacted.replace(
    /(?<!\d)\+\d{1,3}[\s-]?\d{2,4}(?:[\s-]?\d{3,4}){2,3}(?!\d)/g,
    '[TELEPON_DISENSOR]',
  );

  // 4. Deret angka sensitif mirip nomor kartu pembayaran (13-19 digit dipisah spasi/strip)
  redacted = redacted.replace(
    /\b(?:\d{4}[\s-]){3}\d{1,7}\b/g,
    '[NOMOR_DISENSOR]',
  );

  return {
    redacted,
    hadPii: redacted !== text,
  };
}

/**
 * Memeriksa dan membersihkan output AI pasca-generasi:
 * - Memblokir jika terdapat kebocoran secret env / marker system prompt
 * - Menghapus tag HTML berbahaya / payload XSS sambil mempertahankan format Markdown
 */
export function sanitizeAiOutput(rawOutput: string): { safeText: string; blocked: boolean } {
  const trimmed = (rawOutput || '').trim();
  if (!trimmed) {
    return { safeText: '', blocked: false };
  }

  // Cek kebocoran nilai secret aktual dari environment (jika terkonfigurasi)
  const runtimeSecrets = [
    process.env.GEMINI_API_KEY,
    process.env.JWT_SECRET,
    process.env.DATABASE_URL,
    process.env.MIDTRANS_SERVER_KEY,
    process.env.BLOB_READ_WRITE_TOKEN,
  ]
    .map((v) => v?.trim() || '')
    .filter((v) => v.length >= 12);

  for (const secret of runtimeSecrets) {
    if (trimmed.includes(secret)) {
      return { safeText: SAFE_OUTPUT_FALLBACK_REPLY, blocked: true };
    }
  }

  // Cek pola kebocoran system prompt atau format kunci rahasia
  if (OUTPUT_LEAK_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return { safeText: SAFE_OUTPUT_FALLBACK_REPLY, blocked: true };
  }

  // Hapus tag skrip/HTML berbahaya untuk mitigasi XSS
  const cleaned = trimmed
    .replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, '')
    .replace(/<\s*\/?\s*(script|iframe|object|embed|style|link|meta|form)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .trim();

  if (!cleaned) {
    return { safeText: SAFE_OUTPUT_FALLBACK_REPLY, blocked: true };
  }

  return { safeText: cleaned, blocked: false };
}

/**
 * Memverifikasi magic bytes biner asli untuk gambar multimodal AI (JPG, PNG, WEBP, GIF).
 * Mencegah pemalsuan berkas non-gambar yang hanya mengganti header Content-Type/ekstensi.
 */
export function detectAiImageMagicBytes(buffer: Buffer): VerifiedAiImageMime | null {
  if (!buffer || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  // GIF: GIF87a / GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif';
  }

  return null;
}

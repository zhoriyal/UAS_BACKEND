import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { initializeDatabase, pool, query } from '../src/database';

const prisma = new PrismaClient();

async function main() {
  const username = 'admin@museum.com';
  const password = process.env.ADMIN_INITIAL_PASSWORD || 'admin123';

  const passwordHash = await bcrypt.hash(password, 10);
  await prisma.admin.upsert({
    where: { username },
    update: {
      passwordHash,
      nama: 'Administrator',
      role: 'SUPERADMIN',
    },
    create: {
      username,
      passwordHash,
      nama: 'Administrator',
      role: 'SUPERADMIN',
    },
  });

  console.log(`Akun admin ${username} berhasil disiapkan.`);

  await initializeDatabase();

  const [[koleksi], [categories], [ulasan], [pengumuman], [faq], [jam]] = await Promise.all([
    query<any[]>('SELECT COUNT(*) AS c FROM koleksi'),
    query<any[]>('SELECT COUNT(*) AS c FROM ticket_categories'),
    query<any[]>('SELECT COUNT(*) AS c FROM ulasan'),
    query<any[]>('SELECT COUNT(*) AS c FROM pengumuman'),
    query<any[]>('SELECT COUNT(*) AS c FROM faq'),
    query<any[]>('SELECT COUNT(*) AS c FROM jam_operasional'),
  ]);

  console.log('Ringkasan isi database:', {
    koleksi: Number(koleksi?.c ?? 0),
    ticket_categories: Number(categories?.c ?? 0),
    ulasan: Number(ulasan?.c ?? 0),
    pengumuman: Number(pengumuman?.c ?? 0),
    faq: Number(faq?.c ?? 0),
    jam_operasional: Number(jam?.c ?? 0),
  });
}

main()
  .catch((e) => {
    console.error('Error saat seeding:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    if (pool && typeof pool.end === 'function') {
      await pool.end().catch(() => {});
    }
  });

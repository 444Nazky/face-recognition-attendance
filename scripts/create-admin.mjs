#!/usr/bin/env node
// Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_ROLE=super_admin node scripts/create-admin.mjs
import { createOrUpdateAdmin } from '../server/phase2/auth.js';

const email = process.env.ADMIN_EMAIL || process.argv[2];
const password = process.env.ADMIN_PASSWORD || process.argv[3];
const role = process.env.ADMIN_ROLE || process.argv[4] || 'super_admin';
const resetPassword = process.env.ADMIN_RESET === 'true' || process.argv.includes('--reset');
if (!email || (!password && !process.argv.includes('--role-only'))) {
  console.error('Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... [ADMIN_ROLE=super_admin] [ADMIN_RESET=true] node scripts/create-admin.mjs');
  process.exit(1);
}
const admin = createOrUpdateAdmin({ email, password, role, resetPassword });
console.log(JSON.stringify({ ok: true, admin }));

import { getSupabaseAdmin } from '../config/supabase.js';
import { env } from '../config/env.js';

const REQUIRED_TABLES = [
  'profiles',
  'password_reset_tokens',
  'research_sessions',
  'uploaded_documents',
  'document_chunks',
  'research_questions',
  'research_sources',
  'research_claims',
  'claim_evidence',
  'research_reports',
  'agent_logs',
  'conversations',
];

async function verify() {
  const supabase = getSupabaseAdmin();
  console.log(`Checking Supabase connection at ${env.SUPABASE_URL}...`);

  let allOk = true;
  for (const table of REQUIRED_TABLES) {
    const { error } = await supabase.from(table).select('*', { count: 'exact', head: true });
    if (error) {
      console.error(`  [MISSING/ERROR] table "${table}": ${error.message}`);
      allOk = false;
    } else {
      console.log(`  [OK] table "${table}"`);
    }
  }

  const { data: buckets, error: bucketErr } = await supabase.storage.listBuckets();
  if (bucketErr) {
    console.error(`  [ERROR] storage buckets check: ${bucketErr.message}`);
    allOk = false;
  } else {
    const found = (buckets || []).some((b) => b.id === env.SUPABASE_STORAGE_BUCKET);
    if (found) {
      console.log(`  [OK] storage bucket "${env.SUPABASE_STORAGE_BUCKET}"`);
    } else {
      console.error(`  [MISSING] storage bucket "${env.SUPABASE_STORAGE_BUCKET}"`);
      allOk = false;
    }
  }

  if (!allOk) {
    console.error('\nRun supabase/schema.sql in your Supabase SQL Editor or via psql/Supabase CLI, then re-run this check.');
    process.exit(1);
  }

  console.log('\nSupabase database, all 12 tables, and storage bucket are connected and ready.');
}

verify().catch((err) => {
  console.error('Supabase verification failed:', err.message);
  process.exit(1);
});


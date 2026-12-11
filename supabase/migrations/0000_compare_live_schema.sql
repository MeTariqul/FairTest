-- FairTest Phase 0 Pre-Flight Read-Only Inspection Script
-- Run this in your live Supabase Dashboard -> SQL Editor (READ-ONLY).
-- Compare its output against supabase/schema.sql before applying 0001_phase0_security_hardening.sql.

-- 1. Columns & data types on public tables
select
  table_name,
  ordinal_position,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema = 'public'
order by table_name, ordinal_position;

-- 2. Active Row-Level Security policies
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- 3. SECURITY DEFINER functions & current EXECUTE grants (check for PUBLIC / anon exposure)
select
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as args,
  p.prosecdef as is_security_definer,
  p.proconfig as function_config,
  has_function_privilege('public', p.oid, 'EXECUTE') as public_can_execute,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
order by p.proname;

-- 4. Triggers on public tables
select
  event_object_table as table_name,
  trigger_name,
  event_manipulation,
  action_timing,
  action_statement
from information_schema.triggers
where trigger_schema = 'public'
order by event_object_table, trigger_name;

-- 5. Installed extensions (check pgcrypto, pg_cron)
select extname, extversion
from pg_extension
order by extname;

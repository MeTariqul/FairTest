-- Fix: Cascade delete user data and add audit log chain integrity
-- Run this in Supabase SQL Editor (for Supabase) or apply to SQLite backend

-- 1. Add foreign key constraints with CASCADE DELETE where appropriate
-- (Already exists for profiles.id -> auth.users.id CASCADE)

-- 2. Add cascade for audit_logs.actor_id -> auth.users.id SET NULL (already SET NULL)
-- But we need to handle orphaned audit logs better

-- 3. Create a trigger to maintain audit log chain integrity
-- This prevents race conditions by making hash computation atomic

-- First, let's add a function to compute audit hash in SQL (requires hashlib extension, not available in standard SQLite)
-- So we'll handle this in Python with proper locking instead

-- 4. Add a table to track audit log chain state atomically
CREATE TABLE IF NOT EXISTS audit_log_chain_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_entry_hash TEXT NOT NULL DEFAULT ('0' || repeat('0', 63)),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Initialize the chain state
INSERT OR IGNORE INTO audit_log_chain_state (id, last_entry_hash, updated_at)
VALUES (1, '0' || repeat('0', 63), datetime('now'));

-- 5. Add a trigger to auto-update chain state (requires compute_audit_hash in SQL - not possible without extension)
-- So we'll handle this in Python with proper DB_LOCK

-- 6. Add admin_invitations table (if not exists)
CREATE TABLE IF NOT EXISTS admin_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    invited_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    invited_by_name TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
    accepted_at TIMESTAMPTZ,
    accepted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_invitations_token_idx ON admin_invitations (token);
CREATE INDEX IF NOT EXISTS admin_invitations_email_idx ON admin_invitations (email);
CREATE INDEX IF NOT EXISTS admin_invitations_status_idx ON admin_invitations (status);
CREATE INDEX IF NOT EXISTS admin_invitations_invited_by_idx ON admin_invitations (invited_by);

-- RLS policies for admin_invitations
ALTER TABLE admin_invitations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "admins_can_view_invitations" ON admin_invitations
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
  );

CREATE POLICY "admins_can_create_invitations" ON admin_invitations
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
  );

CREATE POLICY "admins_can_update_invitations" ON admin_invitations
  FOR UPDATE USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
  );

-- Public can read invitation by token (for accepting) - need to pass token via claim
CREATE POLICY "public_can_read_invitation_by_token" ON admin_invitations
  FOR SELECT USING (
    token = (current_setting('request.jwt.claims', true)::jsonb->>'invite_token')
  );

-- 7. Add user_data_cleanup function for admin deletion
-- This will be called from Python when deleting a user
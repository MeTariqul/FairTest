-- Fix: Cascade delete user data and add audit log chain integrity
-- Run this in Supabase SQL Editor (for Supabase/PostgreSQL)

-- 1. Create a table to track audit log chain state atomically
CREATE TABLE IF NOT EXISTS audit_log_chain_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_entry_hash TEXT NOT NULL DEFAULT ('0' || repeat('0', 63)),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Initialize the chain state
INSERT INTO audit_log_chain_state (id, last_entry_hash, updated_at)
VALUES (1, '0' || repeat('0', 63), NOW())
ON CONFLICT (id) DO NOTHING;

-- 2. Add user_data_cleanup function for admin deletion
-- This will be called from Python when deleting a user
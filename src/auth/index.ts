import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES_IN = '7d';
const VERIFY_TOKEN_EXPIRES = '24h';
const RESET_TOKEN_EXPIRES = '1h';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAdmin = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'teacher' | 'student';
  email_verified: boolean;
  face_registered: boolean;
  created_at: string;
}

export interface TokenPayload {
  sub: string;
  email: string;
  role: string;
  iat: number;
  exp: number;
}

function generateToken(payload: Omit<TokenPayload, 'iat' | 'exp'>): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function verifyToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as TokenPayload;
  } catch {
    return null;
  }
}

async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

function generateSecureToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

async function sendEmail(to: string, subject: string, message: string): Promise<boolean> {
  if (!supabaseAdmin) return false;
  try {
    const baseUrl = process.env.VITE_APP_URL || 'https://www.fairtest.tech';
    const res = await fetch(`${baseUrl}/api/mail/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: [to], subject, message, category: 'account_notice', priority: 'high', deliveryMode: 'individual' }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function registerUser(data: { name: string; email: string; password: string; role?: 'student' | 'teacher' }): Promise<{ user: AuthUser; verifyToken: string }> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  const cleanEmail = data.email.trim().toLowerCase();
  const cleanName = data.name.trim();
  const role = data.role === 'teacher' ? 'teacher' : 'student';

  // Check if user exists
  const { data: existing } = await supabaseAdmin.from('profiles').select('id').eq('id', cleanEmail).maybeSingle();
  if (existing) throw new Error('Account already exists');

  // Hash password
  const passwordHash = await hashPassword(data.password);
  const verifyToken = generateSecureToken();
  const now = new Date().toISOString();

  // Create user in profiles (using email as id for simplicity, or use UUID)
  const userId = crypto.randomUUID();

  const { error } = await supabaseAdmin.from('profiles').insert({
    id: userId,
    name: cleanName,
    role,
    email_verified: false,
    password_hash: passwordHash,
    verify_token: verifyToken,
    verify_token_expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    created_at: now,
    updated_at: now,
  });

  if (error) throw new Error(error.message);

  // Send verification email
  const verifyUrl = `${process.env.VITE_APP_URL || 'https://www.fairtest.tech'}/verify-email?token=${verifyToken}`;
  await sendEmail(cleanEmail, 'Verify your FairTest account', `Welcome to FairTest!\n\nClick to verify your email:\n${verifyUrl}\n\nExpires in 24 hours.`);

  const user: AuthUser = {
    id: userId,
    email: cleanEmail,
    name: cleanName,
    role,
    email_verified: false,
    face_registered: false,
    created_at: now,
  };

  return { user, verifyToken };
}

export async function verifyEmail(token: string): Promise<{ user: AuthUser }> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  const { data: user, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('verify_token', token)
    .gt('verify_token_expires', new Date().toISOString())
    .maybeSingle();

  if (error || !user) throw new Error('Invalid or expired verification token');

  const { error: updateErr } = await supabaseAdmin
    .from('profiles')
    .update({ email_verified: true, verify_token: null, verify_token_expires: null, updated_at: new Date().toISOString() })
    .eq('id', user.id);

  if (updateErr) throw new Error(updateErr.message);

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      email_verified: true,
      face_registered: user.face_registered,
      created_at: user.created_at,
    },
  };
}

export async function loginUser(email: string, password: string): Promise<{ user: AuthUser; token: string }> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  const cleanEmail = email.trim().toLowerCase();

  const { data: user, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', cleanEmail)
    .maybeSingle();

  if (error || !user) throw new Error('Invalid credentials');

  const valid = await verifyPassword(password, user.password_hash || '');
  if (!valid) throw new Error('Invalid credentials');

  if (!user.email_verified) throw new Error('Please verify your email first');

  const token = generateToken({
    sub: user.id,
    email: user.email,
    role: user.role,
  });

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      email_verified: user.email_verified,
      face_registered: user.face_registered,
      created_at: user.created_at,
    },
    token,
  };
}

export async function requestPasswordReset(email: string): Promise<void> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  const cleanEmail = email.trim().toLowerCase();

  const { data: user } = await supabaseAdmin
    .from('profiles')
    .select('id, name')
    .eq('id', cleanEmail)
    .maybeSingle();

  // Always return success (don't reveal if email exists)
  if (!user) return;

  const resetToken = generateSecureToken();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  await supabaseAdmin
    .from('profiles')
    .update({ reset_token: resetToken, reset_token_expires: expiresAt, updated_at: new Date().toISOString() })
    .eq('id', user.id);

  const resetUrl = `${process.env.VITE_APP_URL || 'https://www.fairtest.tech'}/reset-password?token=${resetToken}`;
  await sendEmail(cleanEmail, 'Reset your FairTest password', `Hi ${user.name},\n\nClick to reset your password:\n${resetUrl}\n\nExpires in 1 hour.\n\nIf you didn't request this, ignore this email.`);
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  if (newPassword.length < 8) throw new Error('Password must be at least 8 characters');

  const { data: user, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('reset_token', token)
    .gt('reset_token_expires', new Date().toISOString())
    .maybeSingle();

  if (error || !user) throw new Error('Invalid or expired reset token');

  const passwordHash = await hashPassword(newPassword);

  await supabaseAdmin
    .from('profiles')
    .update({ password_hash: passwordHash, reset_token: null, reset_token_expires: null, updated_at: new Date().toISOString() })
    .eq('id', user.id);
}

export async function resendVerification(email: string): Promise<void> {
  if (!supabaseAdmin) throw new Error('Database not configured');

  const cleanEmail = email.trim().toLowerCase();

  const { data: user } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', cleanEmail)
    .eq('email_verified', false)
    .maybeSingle();

  if (!user) return; // Silent success

  const verifyToken = generateSecureToken();
  await supabaseAdmin
    .from('profiles')
    .update({ verify_token: verifyToken, verify_token_expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })
    .eq('id', user.id);

  const verifyUrl = `${process.env.VITE_APP_URL || 'https://www.fairtest.tech'}/verify-email?token=${verifyToken}`;
  await sendEmail(cleanEmail, 'Verify your FairTest account', `Click to verify:\n${verifyUrl}\n\nExpires in 24 hours.`);
}

export function authMiddleware(token: string | null): TokenPayload | null {
  if (!token) return null;
  return verifyToken(token);
}

export function requireAuth(token: string | null): TokenPayload {
  const payload = authMiddleware(token);
  if (!payload) throw new Error('Authentication required');
  return payload;
}

export function requireRole(token: string | null, roles: string[]): TokenPayload {
  const payload = requireAuth(token);
  if (!roles.includes(payload.role)) throw new Error('Insufficient permissions');
  return payload;
}
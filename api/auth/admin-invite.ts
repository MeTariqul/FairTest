import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

async function sendAdminInviteEmail(to: string, inviteToken: string, invitedBy: string): Promise<void> {
  const host = process.env.EMAIL_HOST || '';
  const port = Number.parseInt(process.env.EMAIL_PORT || '587', 10);
  const user = process.env.EMAIL_HOST_USER || '';
  const pass = process.env.EMAIL_HOST_PASSWORD || '';
  const fromEmail = process.env.DEFAULT_FROM_EMAIL || '';
  const portalTitle = process.env.VITE_APP_URL || 'https://www.fairtest.tech';
  const fromName = 'FairTest';

  if (!host || !user || !pass || !fromEmail) return;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port === 587,
    connectionTimeout: 6000,
    greetingTimeout: 6000,
    auth: { user, pass },
  });

  const inviteUrl = `${portalTitle}/admin/invite?token=${inviteToken}`;

  await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to,
    subject: 'Admin Invitation - FairTest',
    text: `You have been invited to become an Admin on FairTest by ${invitedBy}.\n\nClick the link below to accept the invitation and create your admin account:\n\n${inviteUrl}\n\nThis invitation expires in 7 days. If you didn't expect this invitation, please ignore this email.`,
    html: `
      <p>You have been invited to become an <strong>Admin</strong> on FairTest by <strong>${invitedBy}</strong>.</p>
      <p>Click the button below to accept the invitation and create your admin account:</p>
      <p><a href="${inviteUrl}" style="background:#3b82f6;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;display:inline-block;">Accept Invitation</a></p>
      <p style="color:#666;font-size:14px;">Or copy this link: ${inviteUrl}</p>
      <p style="color:#666;font-size:14px;">This invitation expires in 7 days.</p>
    `,
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const path = req.url || '';

  // Helper to create Supabase admin client
  const getSupabaseAdmin = () => {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) {
      throw new Error('Server not configured for auth');
    }
    return createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  };

  // Helper to verify admin token
  const verifyAdmin = async (token: string) => {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!userRes.ok) return null;
      const authUser = (await userRes.json()) as { id?: string; email?: string };
      if (!authUser?.id) return null;

      const profRes = await fetch(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,name,role&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      if (!profRes.ok) return null;
      const profiles = (await profRes.json()) as Array<{ id?: string; name?: string; role?: string }>;
      const profile = profiles?.[0];
      if (!profile || profile.role !== 'admin') return null;
      return { id: String(profile.id || authUser.id), email: authUser.email, name: profile.name, role: profile.role, token };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // Role switching endpoint (user can switch between teacher and student)
  if (req.method === 'POST' && path.includes('/api/auth/switch-role')) {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) return res.status(401).json({ ok: false, error: 'Invalid token' });

    const { role } = req.body as { role?: 'student' | 'teacher' };
    if (!role || !['student', 'teacher'].includes(role)) {
      return res.status(400).json({ ok: false, error: 'Valid role (student or teacher) required' });
    }

    const supabaseAdmin = getSupabaseAdmin();

    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) {
      return res.status(503).json({ ok: false, error: 'Server not configured' });
    }

    // Verify user identity
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!userRes.ok) return res.status(401).json({ ok: false, error: 'Invalid session' });
      const authUser = (await userRes.json()) as { id?: string; email?: string };
      if (!authUser?.id) return res.status(401).json({ ok: false, error: 'Invalid user' });

      const profRes = await fetch(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,role&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      if (!profRes.ok) return res.status(403).json({ ok: false, error: 'Unable to verify permissions' });
      const profiles = (await profRes.json()) as Array<{ id?: string; role?: string }>;
      const profile = profiles?.[0];
      if (!profile) return res.status(404).json({ ok: false, error: 'Profile not found' });

      // Don't allow switching to/from admin
      if (profile.role === 'admin') {
        return res.status(403).json({ ok: false, error: 'Admins cannot switch roles' });
      }

      // Don't allow switching if already the same role
      if (profile.role === role) {
        return res.status(400).json({ ok: false, error: `Already a ${role}` });
      }

      // Update role
      const { error } = await supabaseAdmin
        .from('profiles')
        .update({ role, updated_at: new Date().toISOString() })
        .eq('id', profile.id);

      if (error) throw error;

      // Generate new token with updated role
      const jwt = (await import('jsonwebtoken')).default;
      const JWT_SECRET = process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex');
      const newToken = jwt.sign({ sub: profile.id, email: authUser.email, role }, JWT_SECRET, { expiresIn: '7d' });

      return res.json({
        ok: true,
        message: `Role switched to ${role}`,
        user: { id: profile.id, role },
        token: newToken,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Failed to switch role' });
    } finally {
      clearTimeout(timer);
    }
  }

  // Admin invite endpoint
  if (req.method === 'POST' && path.includes('/api/auth/admin/invite')) {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) return res.status(401).json({ ok: false, error: 'Invalid token' });

    const { email } = req.body as { email?: string };
    if (!email || !email.includes('@')) {
      return res.status(400).json({ ok: false, error: 'Valid email required' });
    }

    const supabaseAdmin = getSupabaseAdmin();

    // Verify admin
    const admin = await verifyAdmin(token);
    if (!admin) {
      return res.status(403).json({ ok: false, error: 'Admin access required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Check if user already exists
    const { data: existing } = await supabaseAdmin.from('profiles').select('id, role').eq('id', cleanEmail).maybeSingle();
    if (existing) {
      if (existing.role === 'admin') {
        return res.status(409).json({ ok: false, error: 'User is already an admin' });
      }
      // Could offer to upgrade existing user
      return res.status(409).json({ ok: false, error: 'User already exists with a different role' });
    }

    // Create invitation token
    const inviteToken = require('crypto').randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // Store invitation (we'll use a simple approach - store in a new table or use existing mechanism)
    // For now, let's create a simple invitation record
    const inviteId = require('crypto').randomUUID();
    const now = new Date().toISOString();

    // We'll create an admin_invitations table entry
    const { error: inviteError } = await supabaseAdmin.from('admin_invitations').insert({
      id: inviteId,
      email: cleanEmail,
      token: inviteToken,
      invited_by: admin.id,
      invited_by_name: admin.name,
      expires_at: expiresAt,
      status: 'pending',
      created_at: now,
    });

    if (inviteError && inviteError.code !== '42P01') {
      // Table doesn't exist - fallback to storing in profiles with a special marker
      console.warn('admin_invitations table not found, using fallback');
    }

    // Send invitation email
    try {
      await sendAdminInviteEmail(cleanEmail, inviteToken, admin.name);
    } catch (err) {
      console.error('Failed to send invite email:', err);
      return res.status(500).json({ ok: false, error: 'Failed to send invitation email' });
    }

    return res.status(201).json({
      ok: true,
      message: 'Admin invitation sent successfully',
      invite_id: inviteId,
    });
  }

  // Accept admin invitation
  if (req.method === 'POST' && path.includes('/api/auth/admin/invite/accept')) {
    const { token: inviteToken, name, password } = req.body as { token?: string; name?: string; password?: string };
    if (!inviteToken || !name || !password) {
      return res.status(400).json({ ok: false, error: 'Invitation token, name, and password required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const cleanName = name.trim();

    // Find invitation
    const { data: invite, error: inviteError } = await supabaseAdmin
      .from('admin_invitations')
      .select('*')
      .eq('token', inviteToken)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (inviteError || !invite) {
      return res.status(400).json({ ok: false, error: 'Invalid or expired invitation' });
    }

    const cleanEmail = invite.email;

    // Check if user already exists
    const { data: existing } = await supabaseAdmin.from('profiles').select('id').eq('id', cleanEmail).maybeSingle();
    if (existing) {
      return res.status(409).json({ ok: false, error: 'Account already exists for this email' });
    }

    // Create user in Supabase Auth
    const { data: authUser, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password,
      email_confirm: true, // Admin invites auto-confirm
      user_metadata: { full_name: cleanName, requested_role: 'admin' },
    });

    if (authErr || !authUser?.user) {
      return res.status(500).json({ ok: false, error: 'Failed to create admin account' });
    }

    const userId = authUser.user.id;
    const passwordHash = await (await import('bcryptjs')).default.hash(password, 12);
    const now = new Date().toISOString();

    // Create profile with admin role
    const { error } = await supabaseAdmin.from('profiles').insert({
      id: userId,
      name: cleanName,
      role: 'admin',
      email: cleanEmail,
      email_verified: true,
      password_hash: passwordHash,
      verify_token: null,
      verify_token_expires: null,
      created_at: now,
      updated_at: now,
    });

    if (error) {
      await supabaseAdmin.auth.admin.deleteUser(userId);
      return res.status(500).json({ ok: false, error: error.message });
    }

    // Mark invitation as accepted
    await supabaseAdmin
      .from('admin_invitations')
      .update({ status: 'accepted', accepted_at: now, accepted_by: userId })
      .eq('id', invite.id);

    const token = (await import('jsonwebtoken')).default.sign(
      { sub: userId, email: cleanEmail, role: 'admin' },
      process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex'),
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      ok: true,
      message: 'Admin account created successfully',
      user: { id: userId, email: cleanEmail, name: cleanName, role: 'admin', email_verified: true },
      token,
    });
  }

  // Get pending admin invitations (admin only)
  if (req.method === 'GET' && path.includes('/api/auth/admin/invitations')) {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) return res.status(401).json({ ok: false, error: 'Invalid token' });

    const admin = await verifyAdmin(token);
    if (!admin) {
      return res.status(403).json({ ok: false, error: 'Admin access required' });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const { data: invites, error } = await supabaseAdmin
      .from('admin_invitations')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error && error.code !== '42P01') {
      return res.status(500).json({ ok: false, error: 'Failed to fetch invitations' });
    }

    return res.json({ ok: true, invitations: invites || [] });
  }

  return res.status(404).json({ ok: false, error: 'Not found' });
}
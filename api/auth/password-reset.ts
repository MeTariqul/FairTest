import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return res.status(401).json({ ok: false, error: 'Authentication required' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  }

  const { email } = req.body as { email?: string };
  const cleanEmail = email?.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return res.status(400).json({ ok: false, error: 'Valid email required' });
  }

  // Initialize Supabase admin client with service role key
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    return res.status(503).json({ ok: false, error: 'Server not configured for password reset' });
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    // Generate recovery link using admin API
    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: 'recovery',
      email: cleanEmail,
    });

    if (linkErr || !linkData?.properties?.action_link) {
      console.error('Failed to generate recovery link:', linkErr);
      return res.status(500).json({ ok: false, error: 'Failed to generate reset link' });
    }

    const resetLink = linkData.properties.action_link;
    const baseUrl = process.env.VITE_APP_URL || 'https://fairtest.example.com';
    // Replace the redirect URL to point to our frontend reset-password page
    const finalResetLink = resetLink.replace(/\/auth\/v1\/verify/, '/reset-password');

    // Send via internal SMTP API (call the mail/send endpoint internally)
    // We'll use the existing mail logic by calling the send endpoint
    const mailRes = await fetch(`${baseUrl}/api/mail/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        to: [cleanEmail],
        subject: 'Reset your FairTest password',
        message: `You requested a password reset for your FairTest account.\n\nClick the link below to set a new password:\n\n${finalResetLink}\n\nThis link expires in 1 hour. If you didn't request this, please ignore this email.`,
        category: 'account_notice',
        priority: 'high',
        deliveryMode: 'individual',
      }),
    });

    if (!mailRes.ok) {
      const mailErr = await mailRes.json().catch(() => ({ message: 'Mail send failed' }));
      console.error('Failed to send reset email:', mailErr);
      return res.status(500).json({ ok: false, error: 'Failed to send reset email' });
    }

    return res.status(200).json({ ok: true, message: 'Password reset email sent' });
  } catch (err) {
    console.error('Password reset error:', err);
    return res.status(500).json({ ok: false, error: 'Internal server error' });
  }
}
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { registerUser, verifyEmail, loginUser, requestPasswordReset, resetPassword, resendVerification } from '../../src/auth/index.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const path = req.url || '';

  try {
    if (req.method === 'POST' && path.includes('/register')) {
      const { name, email, password, role } = req.body as { name?: string; email?: string; password?: string; role?: 'student' | 'teacher' };
      if (!name || !email || !password) {
        return res.status(400).json({ ok: false, error: 'name, email, password required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
      }
      const result = await registerUser({ name, email, password, role });
      return res.status(201).json({ ok: true, user: result.user, message: 'Check your email to verify your account' });
    }

    if (req.method === 'POST' && path.includes('/login')) {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        return res.status(400).json({ ok: false, error: 'email and password required' });
      }
      const result = await loginUser(email, password);
      return res.status(200).json({ ok: true, user: result.user, token: result.token });
    }

    if (req.method === 'POST' && path.includes('/password-reset')) {
      const { email } = req.body as { email?: string };
      if (!email) {
        return res.status(400).json({ ok: false, error: 'email required' });
      }
      await requestPasswordReset(email);
      return res.status(200).json({ ok: true, message: 'If account exists, reset email sent' });
    }

    if (req.method === 'POST' && path.includes('/password-reset/confirm')) {
      const { token, password } = req.body as { token?: string; password?: string };
      if (!token || !password) {
        return res.status(400).json({ ok: false, error: 'token and password required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
      }
      await resetPassword(token, password);
      return res.status(200).json({ ok: true, message: 'Password reset successful' });
    }

    if (req.method === 'POST' && path.includes('/verify-email')) {
      const { token } = req.body as { token?: string };
      if (!token) {
        return res.status(400).json({ ok: false, error: 'token required' });
      }
      const result = await verifyEmail(token);
      return res.status(200).json({ ok: true, user: result.user, message: 'Email verified successfully' });
    }

    if (req.method === 'POST' && path.includes('/resend-verification')) {
      const { email } = req.body as { email?: string };
      if (!email) {
        return res.status(400).json({ ok: false, error: 'email required' });
      }
      await resendVerification(email);
      return res.status(200).json({ ok: true, message: 'If unverified account exists, verification email sent' });
    }

    if (req.method === 'GET' && path.includes('/verify-email')) {
      const token = req.query.token as string;
      if (!token) {
        return res.status(400).json({ ok: false, error: 'token required' });
      }
      const result = await verifyEmail(token);
      return res.status(200).json({ ok: true, user: result.user, message: 'Email verified successfully' });
    }

    return res.status(404).json({ ok: false, error: 'Not found' });
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}
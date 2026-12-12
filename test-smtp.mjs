import 'dotenv/config';
import nodemailer from 'nodemailer';

const host = process.env.EMAIL_HOST || '';
const port = Number.parseInt(process.env.EMAIL_PORT || '587', 10);
const user = process.env.EMAIL_HOST_USER || '';
const pass = process.env.EMAIL_HOST_PASSWORD || '';
const fromEmail = process.env.DEFAULT_FROM_EMAIL || '';

console.log('SMTP Config:');
console.log('  Host:', host);
console.log('  Port:', port);
console.log('  User:', user);
console.log('  Pass length:', pass.length);
console.log('  From Email:', fromEmail);
console.log('  Pass starts with:', pass.substring(0, 10));

const transporter = nodemailer.createTransport({
  host,
  port,
  secure: port === 465,
  requireTLS: port === 587,
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  auth: { user, pass },
});

async function test() {
  try {
    await transporter.verify();
    console.log('✅ SMTP connection verified successfully!');
    
    // Send test email
    const info = await transporter.sendMail({
      from: `FairTest <${fromEmail}>`,
      to: user, // send to the SMTP user as test
      subject: 'Test Email from FairTest',
      text: 'This is a test email from FairTest local server.',
      html: '<p>This is a test email from FairTest local server.</p>',
    });
    console.log('✅ Test email sent:', info.messageId);
  } catch (err) {
    console.error('❌ SMTP Error:', err.message);
    if (err.code) console.error('  Code:', err.code);
    if (err.response) console.error('  Response:', err.response);
  }
}

test();
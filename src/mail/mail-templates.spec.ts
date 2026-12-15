import {
  passwordChangedEmail,
  passwordResetEmail,
  verificationEmail,
} from '../modules/auth/verification-email.consumer';
import { checkMailTemplates, renderMailTemplate } from './mail-templates';

describe('renderMailTemplate', () => {
  const values = {
    name: 'Mohamed Ali',
    code: '0427',
    expiresInMinutes: 3,
    year: 2026,
  };

  it('fills every placeholder in the HTML template', async () => {
    const html = await renderMailTemplate('verification-code.html', values);
    expect(html).toContain('Hi Mohamed Ali,');
    expect(html).toMatch(/>\s*0427\s*</); // the big code box
    expect(html).toContain('<strong>3 minutes</strong>');
    expect(html).toContain('&copy; 2026 DOCURA');
    expect(html).toContain('Book appointments with doctors and clinics');
    expect(html).toContain('call 123 for an ambulance');
    expect(html).not.toMatch(/{{|}}/);
  });

  it('escapes values in HTML so a name cannot inject markup', async () => {
    const html = await renderMailTemplate('verification-code.html', {
      ...values,
      name: '<img src=x onerror="alert(1)"> & Co',
    });
    expect(html).toContain(
      'Hi &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Co,',
    );
    expect(html).not.toContain('<img');
  });

  it('keeps values as they are in the plain-text template', async () => {
    const text = await renderMailTemplate('verification-code.txt', {
      ...values,
      name: 'Tom & Jerry',
    });
    expect(text).toContain('Hi Tom & Jerry,');
    expect(text).toContain('Your DOCURA verification code is 0427.');
    expect(text).not.toMatch(/{{|}}/);
  });

  it('the startup check passes when the templates are there', async () => {
    await expect(checkMailTemplates()).resolves.toBeUndefined();
  });

  it('throws when a placeholder has no value', async () => {
    await expect(
      renderMailTemplate('verification-code.html', { name: 'x', code: '1' }),
    ).rejects.toThrow(
      'Mail template verification-code.html needs a value for {{expiresInMinutes}}',
    );
  });
});

describe('verificationEmail', () => {
  it('builds the subject, HTML and text versions with the 3-minute expiry', async () => {
    const mail = await verificationEmail('sara@example.com', 'Sara', '9081');
    expect(mail.to).toBe('sara@example.com');
    expect(mail.subject).toBe('Your DOCURA verification code');
    expect(mail.html).toMatch(/>\s*9081\s*</);
    expect(mail.html).toContain('<strong>3 minutes</strong>');
    expect(mail.text).toContain('Your DOCURA verification code is 9081.');
    expect(mail.text).toContain('It expires in 3 minutes');
  });
});

describe('passwordResetEmail', () => {
  it('sends the reset code with its own subject and wording', async () => {
    const mail = await passwordResetEmail('sara@example.com', 'Sara', '5512');
    expect(mail.subject).toBe('Reset your DOCURA password');
    expect(mail.html).toMatch(/>\s*5512\s*</);
    expect(mail.html).toContain('Your password reset code');
    expect(mail.html).toContain('<strong>3 minutes</strong>');
    expect(mail.html).not.toMatch(/{{|}}/);
    expect(mail.text).toContain('Your DOCURA password reset code is 5512.');
    expect(mail.text).toContain('your password stays the same');
    expect(mail.text).not.toMatch(/{{|}}/);
  });
});

describe('passwordChangedEmail', () => {
  it('shows when the password changed in Cairo time and how to react', async () => {
    // 12:05 UTC is 14:05 in Cairo (UTC+2 in December).
    const mail = await passwordChangedEmail(
      'sara@example.com',
      'Sara <b>',
      '2026-12-13T12:05:00.000Z',
    );
    expect(mail.subject).toBe('Your DOCURA password was changed');
    expect(mail.html).toContain(
      '<strong>13 Dec 2026, 14:05 (Cairo time)</strong>',
    );
    expect(mail.html).toContain('Hi Sara &lt;b&gt;,');
    expect(mail.html).toContain('Forget Password?');
    expect(mail.html).not.toMatch(/{{|}}/);
    expect(mail.text).toContain(
      'Your DOCURA password was changed on 13 Dec 2026, 14:05 (Cairo time).',
    );
    expect(mail.text).toContain('we signed you out on every device');
  });
});

export const ALLOWED_EMAIL_DOMAIN = '@vvce.ac.in';
export const PRINCIPAL_EMAIL = 'principal@vvce.ac.in';
export const DEAN_EMAIL = 'dean@vvce.ac.in';
export const BLOCKED_PERSONAL_EMAIL_MESSAGE =
  'You are not a student/faculty of VVCE. Please use your VVCE PRN or college email.';

export interface PasswordStrengthResult {
  valid: boolean;
  checks: {
    length: boolean;
    upper: boolean;
    lower: boolean;
    number: boolean;
    symbol: boolean;
  };
  error: string | null;
}

export function checkStrongPassword(password: string): PasswordStrengthResult {
  const pwd = password || '';
  const checks = {
    length: pwd.length >= 8,
    upper: /[A-Z]/.test(pwd),
    lower: /[a-z]/.test(pwd),
    number: /[0-9]/.test(pwd),
    symbol: /[^A-Za-z0-9\s]/.test(pwd),
  };

  if (!checks.length) {
    return { valid: false, checks, error: 'Password must be at least 8 characters long.' };
  }
  if (!checks.upper) {
    return { valid: false, checks, error: 'Password must include at least one uppercase letter (A-Z).' };
  }
  if (!checks.lower) {
    return { valid: false, checks, error: 'Password must include at least one lowercase letter (a-z).' };
  }
  if (!checks.number) {
    return { valid: false, checks, error: 'Password must include at least one number (0-9).' };
  }
  if (!checks.symbol) {
    return { valid: false, checks, error: 'Password must include at least one symbol (e.g. @, #, $, !).' };
  }
  return { valid: true, checks, error: null };
}

function secureRandomIndex(max: number): number {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0xffffffff / max) * max;
    let val = 0;
    do {
      window.crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= limit);
    return val % max;
  }
  return Math.floor(Math.random() * max);
}

export function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*!';
  const all = upper + lower + digits + symbols;
  const targetLen = Math.max(10, length);

  const chars: string[] = [
    upper[secureRandomIndex(upper.length)],
    lower[secureRandomIndex(lower.length)],
    digits[secureRandomIndex(digits.length)],
    symbols[secureRandomIndex(symbols.length)],
  ];
  while (chars.length < targetLen) {
    chars.push(all[secureRandomIndex(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = secureRandomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function isAllowedCollegeEmail(email: string): boolean {
  const clean = email.trim().toLowerCase();
  if (!clean.includes('@')) return false;
  const [local, domain, ...rest] = clean.split('@');
  if (rest.length > 0 || !local) return false;
  return domain === 'vvce.ac.in';
}

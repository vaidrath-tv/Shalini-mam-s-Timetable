import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_PROFILE_PHOTO_BYTES,
  computeProfileCompletion,
  toPrivateProfilePayload,
  validateProfilePhotoDataUrl,
  validateProfileUpdatePayload,
} from '../profileService.ts';
import { toAuthenticatedUser } from '../auth.ts';
import type { users } from '../../db/schema.ts';

// Minimal valid 1x1 PNG (starts with PNG magic bytes 89 50 4E 47 0D 0A 1A 0A)
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

// Minimal JPEG header bytes (FF D8 FF E0)
const VALID_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_JPEG_DATA_URL = `data:image/jpeg;base64,${VALID_JPEG_BYTES.toString('base64')}`;

function makeMockUserRow(overrides: Partial<typeof users.$inferSelect> = {}): typeof users.$inferSelect {
  return {
    id: 1,
    uid: null,
    prn: null,
    employeeId: 'VVCE-PRIN-001',
    email: 'principal@vvce.ac.in',
    fullName: 'Dr. Principal Name',
    dob: '1970-05-12',
    fatherName: 'Sri Father Name',
    guardianName: null,
    guardianPhone: null,
    role: 'SUPER_ADMIN',
    passwordHash: 'hashed-secret',
    tempPasswordExpiresAt: null,
    mustResetPassword: false,
    departmentId: null,
    joiningYear: null,
    yearOfStudy: null,
    academicReviewStatus: null,
    semester: null,
    sectionId: null,
    labBatch: null,
    academicYear: '2026-27',
    avatarUrl: null,
    profilePhotoData: VALID_PNG_DATA_URL,
    gender: 'Male',
    personalEmail: 'principal.personal@example.com',
    address: 'Gokulam 3rd Stage, Mysuru',
    bloodGroup: 'O+',
    emergencyContact: 'Family Member +91 9876543210',
    qualification: 'Ph.D., M.Tech',
    specialization: 'Computer Science & Engineering',
    experienceYears: 24.5,
    joiningDate: '2010-08-01',
    bio: 'Academic leader focused on engineering excellence.',
    accountStatus: 'ACTIVE',
    disabledReason: null,
    disabledEffectiveDate: null,
    tokenVersion: 1,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lastLoginAt: new Date('2026-12-20T09:00:00Z'),
    preferences: { phone: '+91 9845012345', designation: 'Principal' },
    isDemo: false,
    active: true,
    createdAt: new Date('2025-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Principal Profile Validation', () => {
  it('accepts valid full Principal profile payload including all optional fields', () => {
    const res = validateProfileUpdatePayload(
      {
        fullName: 'Dr. B. Sadashive Gowda',
        designation: 'Principal & Professor',
        dob: '1968-04-15',
        gender: 'male',
        fatherName: 'Basave Gowda',
        phone: '+91 98450 12345',
        personalEmail: 'PERSONAL@EXAMPLE.COM',
        address: 'Vijayanagar, Mysuru, Karnataka',
        bloodGroup: 'b+',
        emergencyContact: 'Spouse (+91 98450 99999)',
        qualification: 'Ph.D. (Mechanical)',
        specialization: 'Thermal Engineering',
        experienceYears: '28.5',
        joiningDate: '2004-06-01',
        bio: 'Leading VVCE Mysuru toward academic excellence.',
        profilePhotoData: VALID_JPEG_DATA_URL,
      },
      true
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.userUpdates.fullName).toBe('Dr. B. Sadashive Gowda');
    expect(res.userUpdates.gender).toBe('Male');
    expect(res.userUpdates.personalEmail).toBe('personal@example.com');
    expect(res.userUpdates.bloodGroup).toBe('B+');
    expect(res.userUpdates.experienceYears).toBe(28.5);
    expect(res.userUpdates.profilePhotoData).toBe(VALID_JPEG_DATA_URL);
    expect(res.prefUpdates.phone).toBe('+91 98450 12345');
    expect(res.prefUpdates.designation).toBe('Principal & Professor');
  });

  it('clears optional fields to null when blank strings are sent', () => {
    const res = validateProfileUpdatePayload(
      {
        dob: '',
        gender: '',
        personalEmail: '   ',
        address: '',
        bloodGroup: null,
        emergencyContact: '',
        experienceYears: '',
        joiningDate: '',
        bio: '',
        profilePhotoData: null,
      },
      true
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.userUpdates.dob).toBeNull();
    expect(res.userUpdates.gender).toBeNull();
    expect(res.userUpdates.personalEmail).toBeNull();
    expect(res.userUpdates.bloodGroup).toBeNull();
    expect(res.userUpdates.experienceYears).toBeNull();
    expect(res.userUpdates.profilePhotoData).toBeNull();
  });

  it.each([
    ['role', 'STUDENT'],
    ['email', 'hacker@vvce.ac.in'],
    ['employeeId', 'NEW-EMP-99'],
    ['prn', '4VV99CS001'],
    ['id', 999],
    ['accountStatus', 'SUSPENDED'],
    ['active', false],
    ['mustResetPassword', false],
    ['tokenVersion', 99],
    ['avatarUrl', 'https://evil.example/x.png'],
  ])('rejects attempts to modify immutable field %s', (field, value) => {
    const res = validateProfileUpdatePayload({ [field]: value }, true);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(400);
    expect(res.error).toContain('Read-only');
  });

  it('rejects extended personal fields and photo upload for non-Principal staff', () => {
    const res = validateProfileUpdatePayload(
      { personalEmail: 'staff@example.com', profilePhotoData: VALID_PNG_DATA_URL },
      false
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(403);
  });

  it('still allows non-Principal staff to update phone and designation', () => {
    const res = validateProfileUpdatePayload(
      { phone: '+91 9876543210', designation: 'Professor' },
      false
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prefUpdates).toEqual({ phone: '+91 9876543210', designation: 'Professor' });
  });

  it('rejects invalid personal email, blood group, dates, experience years, bio, and phone', () => {
    expect(validateProfileUpdatePayload({ personalEmail: 'not-an-email' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ phone: '12345' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ bloodGroup: 'Z+' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ gender: 'UnknownChoice' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ dob: '2024-02-30' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ dob: '2099-01-01' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ experienceYears: -2 }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ experienceYears: 85 }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ bio: 'x'.repeat(501) }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ emergencyContact: 'no phone digits' }, true).ok).toBe(false);
    expect(validateProfileUpdatePayload({ unknownField: 'test' }, true).ok).toBe(false);
  });
});

describe('Profile Photo Validation (JPG/PNG, max 1 MB, magic bytes)', () => {
  it('accepts valid PNG and JPEG data URLs and null removal', () => {
    expect(validateProfilePhotoDataUrl(VALID_PNG_DATA_URL)).toEqual({
      ok: true,
      value: VALID_PNG_DATA_URL,
    });
    expect(validateProfilePhotoDataUrl(VALID_JPEG_DATA_URL)).toEqual({
      ok: true,
      value: VALID_JPEG_DATA_URL,
    });
    expect(validateProfilePhotoDataUrl(null)).toEqual({ ok: true, value: null });
    expect(validateProfilePhotoDataUrl('')).toEqual({ ok: true, value: null });
  });

  it('rejects SVG, GIF, spoofed magic bytes, MIME mismatch, and oversized images', () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
    expect(validateProfilePhotoDataUrl(svg).ok).toBe(false);

    const gif = `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`;
    expect(validateProfilePhotoDataUrl(gif).ok).toBe(false);

    const spoofedPng = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    expect(validateProfilePhotoDataUrl(spoofedPng).ok).toBe(false);

    const mimeMismatch = `data:image/jpeg;base64,${VALID_PNG_BYTES.toString('base64')}`;
    expect(validateProfilePhotoDataUrl(mimeMismatch).ok).toBe(false);

    const oversized = Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 10, 0x11);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;
    const oversizedUrl = `data:image/jpeg;base64,${oversized.toString('base64')}`;
    const res = validateProfilePhotoDataUrl(oversizedUrl);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('1 MB');
    }
  });
});

describe('Privacy & Campus AI Isolation', () => {
  it('excludes private personal fields and photo data from toAuthenticatedUser', () => {
    const row = makeMockUserRow();
    const authUser = toAuthenticatedUser(row) as unknown as Record<string, unknown>;

    for (const privateKey of [
      'profilePhotoData',
      'personalEmail',
      'address',
      'bloodGroup',
      'emergencyContact',
      'gender',
      'qualification',
      'specialization',
      'experienceYears',
      'joiningDate',
      'bio',
    ]) {
      expect(authUser).not.toHaveProperty(privateKey);
    }

    const ownProfile = toPrivateProfilePayload(row);
    expect(ownProfile.personalEmail).toBe('principal.personal@example.com');
    expect(ownProfile.profilePhotoData).toBe(VALID_PNG_DATA_URL);
    expect(ownProfile.completion.percentage).toBe(100);
    expect(ownProfile.completion.completed).toBe(16);
    expect(ownProfile.completion.total).toBe(16);
  });

  it('computes partial profile completion accurately', () => {
    const stats = computeProfileCompletion({
      fullName: 'Dr. Principal',
      phone: '+91 9876543210',
      bio: 'Short bio',
    });
    expect(stats.completed).toBe(3);
    expect(stats.total).toBe(16);
    expect(stats.percentage).toBe(19);
  });

  it('does not expose private profile columns in Campus AI context or directory routes', () => {
    const geminiSource = fs.readFileSync(path.resolve('src/server/gemini.ts'), 'utf8');
    const dirSource = fs.readFileSync(path.resolve('src/server/campusDirectoryRoutes.ts'), 'utf8');
    const privateColumns = [
      'profilePhotoData',
      'personalEmail',
      'bloodGroup',
      'emergencyContact',
    ];
    for (const col of privateColumns) {
      expect(geminiSource).not.toContain(col);
      expect(dirSource).not.toContain(col);
    }
  });
});

import type { users } from '../db/schema.ts';
import type { AccountStatus, UserProfileDetails, UserRole } from '../types.ts';

export const MAX_PROFILE_PHOTO_BYTES = 1_048_576; // 1 MB decoded binary limit

export const BLOOD_GROUP_OPTIONS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export const GENDER_OPTIONS = ['Male', 'Female', 'Non-Binary', 'Prefer not to say'] as const;

export const IMMUTABLE_PROFILE_KEYS = new Set([
  'id',
  'uid',
  'role',
  'authorizedRoles',
  'email',
  'employeeId',
  'prn',
  'accountStatus',
  'active',
  'isDemo',
  'mustResetPassword',
  'passwordHash',
  'tokenVersion',
  'departmentId',
  'sectionId',
  'semester',
  'labBatch',
  'academicYear',
  'failedLoginAttempts',
  'lockedUntil',
  'tempPasswordExpiresAt',
  'lastLoginAt',
  'createdAt',
  'disabledReason',
  'disabledEffectiveDate',
  'preferences',
  'avatarUrl',
]);

export const PRINCIPAL_EDITABLE_KEYS = new Set([
  'fullName',
  'dob',
  'gender',
  'fatherName',
  'personalEmail',
  'address',
  'bloodGroup',
  'emergencyContact',
  'qualification',
  'specialization',
  'experienceYears',
  'joiningDate',
  'bio',
  'profilePhotoData',
]);

export const STAFF_EDITABLE_KEYS = new Set(['phone', 'designation']);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_CHAR_REGEX = /^[+()\-\s\d]+$/;
const DATA_URL_REGEX = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function validateProfilePhotoDataUrl(
  input: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null || input === '') {
    return { ok: true, value: null };
  }
  if (typeof input !== 'string') {
    return { ok: false, error: 'Profile photo must be a valid JPG or PNG image.' };
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  const match = DATA_URL_REGEX.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Only JPG and PNG profile photos are allowed.' };
  }

  const declaredSubtype = match[1];
  const base64Payload = match[2];

  // Quick length guard before allocating buffer
  const estimatedBytes = Math.ceil((base64Payload.length * 3) / 4);
  if (estimatedBytes > MAX_PROFILE_PHOTO_BYTES + 4) {
    return { ok: false, error: 'Profile photo must be 1 MB or smaller.' };
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64Payload, 'base64');
  } catch {
    return { ok: false, error: 'Profile photo data is corrupted.' };
  }

  if (buffer.length === 0) {
    return { ok: false, error: 'Profile photo file is empty.' };
  }
  if (buffer.length > MAX_PROFILE_PHOTO_BYTES) {
    return { ok: false, error: 'Profile photo must be 1 MB or smaller.' };
  }

  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_MAGIC);

  if (declaredSubtype === 'jpeg' && !isJpeg) {
    return { ok: false, error: 'Uploaded file is not a valid JPEG image.' };
  }
  if (declaredSubtype === 'png' && !isPng) {
    return { ok: false, error: 'Uploaded file is not a valid PNG image.' };
  }

  return { ok: true, value: `data:image/${declaredSubtype};base64,${base64Payload}` };
}

function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [yStr, mStr, dStr] = raw.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeOptionalString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed ? trimmed : null;
}

export type ProfileValidationResult =
  | {
      ok: true;
      userUpdates: Partial<typeof users.$inferInsert>;
      prefUpdates: { phone?: string | null; designation?: string | null };
      updatedFields: string[];
    }
  | {
      ok: false;
      status: 400 | 403;
      error: string;
    };

export function validateProfileUpdatePayload(body: unknown, isPrincipal: boolean): ProfileValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Invalid profile update payload.' };
  }

  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);

  const attemptedImmutable = keys.filter((k) => IMMUTABLE_PROFILE_KEYS.has(k));
  if (attemptedImmutable.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Read-only institutional fields cannot be modified: ${attemptedImmutable.join(', ')}.`,
    };
  }

  const unknownKeys = keys.filter(
    (k) => !STAFF_EDITABLE_KEYS.has(k) && !PRINCIPAL_EDITABLE_KEYS.has(k)
  );
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported profile field(s): ${unknownKeys.join(', ')}.`,
    };
  }

  const principalKeysAttempted = keys.filter((k) => PRINCIPAL_EDITABLE_KEYS.has(k));
  if (!isPrincipal && principalKeysAttempted.length > 0) {
    return {
      ok: false,
      status: 403,
      error: 'Only the Principal account can directly edit extended personal details and profile photo.',
    };
  }

  const userUpdates: Partial<typeof users.$inferInsert> = {};
  const prefUpdates: { phone?: string | null; designation?: string | null } = {};
  const updatedFields: string[] = [];

  if ('phone' in record) {
    if (record.phone !== null && typeof record.phone !== 'string') {
      return { ok: false, status: 400, error: 'Phone number must be text.' };
    }
    const cleaned = normalizeOptionalString(record.phone);
    if (cleaned) {
      if (cleaned.length > 20 || !PHONE_CHAR_REGEX.test(cleaned)) {
        return { ok: false, status: 400, error: 'Phone number contains invalid characters.' };
      }
      const digits = cleaned.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        return { ok: false, status: 400, error: 'Phone number must contain 10 to 15 digits.' };
      }
    }
    prefUpdates.phone = cleaned;
    updatedFields.push('phone');
  }

  if ('designation' in record) {
    if (record.designation !== null && typeof record.designation !== 'string') {
      return { ok: false, status: 400, error: 'Designation must be text.' };
    }
    const cleaned = normalizeOptionalString(record.designation);
    if (cleaned && cleaned.length > 80) {
      return { ok: false, status: 400, error: 'Designation must be 80 characters or fewer.' };
    }
    prefUpdates.designation = cleaned;
    updatedFields.push('designation');
  }

  if (isPrincipal) {
    if ('fullName' in record) {
      if (typeof record.fullName !== 'string') {
        return { ok: false, status: 400, error: 'Full name must be text.' };
      }
      const cleaned = record.fullName.trim().replace(/\s+/g, ' ');
      if (cleaned.length < 2 || cleaned.length > 120) {
        return { ok: false, status: 400, error: 'Full name must be between 2 and 120 characters.' };
      }
      userUpdates.fullName = cleaned;
      updatedFields.push('fullName');
    }

    if ('dob' in record) {
      if (record.dob !== null && typeof record.dob !== 'string') {
        return { ok: false, status: 400, error: 'Date of birth must be formatted as YYYY-MM-DD.' };
      }
      const cleaned = normalizeOptionalString(record.dob);
      if (cleaned) {
        if (!isValidIsoDate(cleaned)) {
          return { ok: false, status: 400, error: 'Enter a valid date of birth (YYYY-MM-DD).' };
        }
        const year = Number(cleaned.slice(0, 4));
        const todayIso = new Date().toISOString().slice(0, 10);
        if (year < 1920 || cleaned > todayIso) {
          return { ok: false, status: 400, error: 'Date of birth must be between 1920 and today.' };
        }
      }
      userUpdates.dob = cleaned;
      updatedFields.push('dob');
    }

    if ('gender' in record) {
      if (record.gender !== null && typeof record.gender !== 'string') {
        return { ok: false, status: 400, error: 'Gender must be text.' };
      }
      const cleaned = normalizeOptionalString(record.gender);
      if (cleaned) {
        const matched = GENDER_OPTIONS.find((opt) => opt.toLowerCase() === cleaned.toLowerCase());
        if (!matched) {
          return {
            ok: false,
            status: 400,
            error: `Gender must be one of: ${GENDER_OPTIONS.join(', ')}.`,
          };
        }
        userUpdates.gender = matched;
      } else {
        userUpdates.gender = null;
      }
      updatedFields.push('gender');
    }

    if ('fatherName' in record) {
      if (record.fatherName !== null && typeof record.fatherName !== 'string') {
        return { ok: false, status: 400, error: "Father's name must be text." };
      }
      const cleaned = normalizeOptionalString(record.fatherName);
      if (cleaned && cleaned.length > 120) {
        return { ok: false, status: 400, error: "Father's name must be 120 characters or fewer." };
      }
      userUpdates.fatherName = cleaned;
      updatedFields.push('fatherName');
    }

    if ('personalEmail' in record) {
      if (record.personalEmail !== null && typeof record.personalEmail !== 'string') {
        return { ok: false, status: 400, error: 'Personal email must be text.' };
      }
      const cleaned = normalizeOptionalString(record.personalEmail);
      if (cleaned) {
        if (cleaned.length > 160 || !EMAIL_REGEX.test(cleaned)) {
          return { ok: false, status: 400, error: 'Enter a valid personal email address.' };
        }
        userUpdates.personalEmail = cleaned.toLowerCase();
      } else {
        userUpdates.personalEmail = null;
      }
      updatedFields.push('personalEmail');
    }

    if ('address' in record) {
      if (record.address !== null && typeof record.address !== 'string') {
        return { ok: false, status: 400, error: 'Address must be text.' };
      }
      const cleaned = normalizeOptionalString(record.address);
      if (cleaned && cleaned.length > 400) {
        return { ok: false, status: 400, error: 'Address must be 400 characters or fewer.' };
      }
      userUpdates.address = cleaned;
      updatedFields.push('address');
    }

    if ('bloodGroup' in record) {
      if (record.bloodGroup !== null && typeof record.bloodGroup !== 'string') {
        return { ok: false, status: 400, error: 'Blood group must be text.' };
      }
      const cleaned = normalizeOptionalString(record.bloodGroup);
      if (cleaned) {
        const normalized = cleaned.toUpperCase().replace(/\s+/g, '');
        if (!(BLOOD_GROUP_OPTIONS as readonly string[]).includes(normalized)) {
          return {
            ok: false,
            status: 400,
            error: `Blood group must be one of: ${BLOOD_GROUP_OPTIONS.join(', ')}.`,
          };
        }
        userUpdates.bloodGroup = normalized;
      } else {
        userUpdates.bloodGroup = null;
      }
      updatedFields.push('bloodGroup');
    }

    if ('emergencyContact' in record) {
      if (record.emergencyContact !== null && typeof record.emergencyContact !== 'string') {
        return { ok: false, status: 400, error: 'Emergency contact must be text.' };
      }
      const cleaned = normalizeOptionalString(record.emergencyContact);
      if (cleaned) {
        if (cleaned.length > 120) {
          return { ok: false, status: 400, error: 'Emergency contact must be 120 characters or fewer.' };
        }
        const digits = cleaned.replace(/\D/g, '');
        if (digits.length < 10 || digits.length > 15) {
          return {
            ok: false,
            status: 400,
            error: 'Emergency contact must include a valid 10 to 15 digit phone number.',
          };
        }
      }
      userUpdates.emergencyContact = cleaned;
      updatedFields.push('emergencyContact');
    }

    if ('qualification' in record) {
      if (record.qualification !== null && typeof record.qualification !== 'string') {
        return { ok: false, status: 400, error: 'Qualification must be text.' };
      }
      const cleaned = normalizeOptionalString(record.qualification);
      if (cleaned && cleaned.length > 160) {
        return { ok: false, status: 400, error: 'Qualification must be 160 characters or fewer.' };
      }
      userUpdates.qualification = cleaned;
      updatedFields.push('qualification');
    }

    if ('specialization' in record) {
      if (record.specialization !== null && typeof record.specialization !== 'string') {
        return { ok: false, status: 400, error: 'Specialisation must be text.' };
      }
      const cleaned = normalizeOptionalString(record.specialization);
      if (cleaned && cleaned.length > 160) {
        return { ok: false, status: 400, error: 'Specialisation must be 160 characters or fewer.' };
      }
      userUpdates.specialization = cleaned;
      updatedFields.push('specialization');
    }

    if ('experienceYears' in record) {
      const rawExp = record.experienceYears;
      if (rawExp === null || rawExp === '') {
        userUpdates.experienceYears = null;
      } else {
        const parsed = typeof rawExp === 'number' ? rawExp : typeof rawExp === 'string' ? Number(rawExp.trim()) : NaN;
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 70) {
          return {
            ok: false,
            status: 400,
            error: 'Years of experience must be a number between 0 and 70.',
          };
        }
        userUpdates.experienceYears = Math.round(parsed * 10) / 10;
      }
      updatedFields.push('experienceYears');
    }

    if ('joiningDate' in record) {
      if (record.joiningDate !== null && typeof record.joiningDate !== 'string') {
        return { ok: false, status: 400, error: 'Joining date must be formatted as YYYY-MM-DD.' };
      }
      const cleaned = normalizeOptionalString(record.joiningDate);
      if (cleaned) {
        if (!isValidIsoDate(cleaned)) {
          return { ok: false, status: 400, error: 'Enter a valid joining date (YYYY-MM-DD).' };
        }
        const year = Number(cleaned.slice(0, 4));
        const maxDate = new Date();
        maxDate.setUTCFullYear(maxDate.getUTCFullYear() + 1);
        if (year < 1950 || cleaned > maxDate.toISOString().slice(0, 10)) {
          return { ok: false, status: 400, error: 'Joining date is out of the valid range.' };
        }
      }
      userUpdates.joiningDate = cleaned;
      updatedFields.push('joiningDate');
    }

    if ('bio' in record) {
      if (record.bio !== null && typeof record.bio !== 'string') {
        return { ok: false, status: 400, error: 'Short bio must be text.' };
      }
      const cleaned = normalizeOptionalString(record.bio);
      if (cleaned && cleaned.length > 500) {
        return { ok: false, status: 400, error: 'Short bio must be 500 characters or fewer.' };
      }
      userUpdates.bio = cleaned;
      updatedFields.push('bio');
    }

    if ('profilePhotoData' in record) {
      const photoRes = validateProfilePhotoDataUrl(record.profilePhotoData);
      if (!photoRes.ok) {
        return { ok: false, status: 400, error: photoRes.error };
      }
      userUpdates.profilePhotoData = photoRes.value;
      updatedFields.push('profilePhotoData');
    }
  }

  return { ok: true, userUpdates, prefUpdates, updatedFields };
}

export function computeProfileCompletion(profile: {
  fullName?: string | null;
  designation?: string | null;
  dob?: string | null;
  gender?: string | null;
  fatherName?: string | null;
  phone?: string | null;
  personalEmail?: string | null;
  address?: string | null;
  bloodGroup?: string | null;
  emergencyContact?: string | null;
  qualification?: string | null;
  specialization?: string | null;
  experienceYears?: number | null;
  joiningDate?: string | null;
  bio?: string | null;
  profilePhotoData?: string | null;
}): { completed: number; total: number; percentage: number } {
  const checks = [
    Boolean(profile.fullName && profile.fullName.trim()),
    Boolean(profile.designation && profile.designation.trim()),
    Boolean(profile.dob && profile.dob.trim()),
    Boolean(profile.gender && profile.gender.trim()),
    Boolean(profile.fatherName && profile.fatherName.trim()),
    Boolean(profile.phone && profile.phone.trim()),
    Boolean(profile.personalEmail && profile.personalEmail.trim()),
    Boolean(profile.address && profile.address.trim()),
    Boolean(profile.bloodGroup && profile.bloodGroup.trim()),
    Boolean(profile.emergencyContact && profile.emergencyContact.trim()),
    Boolean(profile.qualification && profile.qualification.trim()),
    Boolean(profile.specialization && profile.specialization.trim()),
    profile.experienceYears !== null && profile.experienceYears !== undefined,
    Boolean(profile.joiningDate && profile.joiningDate.trim()),
    Boolean(profile.bio && profile.bio.trim()),
    Boolean(profile.profilePhotoData && profile.profilePhotoData.trim()),
  ];
  const completed = checks.filter(Boolean).length;
  const total = checks.length;
  return {
    completed,
    total,
    percentage: Math.round((completed / total) * 100),
  };
}

export function toPrivateProfilePayload(row: typeof users.$inferSelect): UserProfileDetails {
  const rawPrefs = (row.preferences as Record<string, unknown>) || {};
  const phone = typeof rawPrefs.phone === 'string' && rawPrefs.phone.trim() ? rawPrefs.phone.trim() : null;
  const designation =
    typeof rawPrefs.designation === 'string' && rawPrefs.designation.trim()
      ? rawPrefs.designation.trim()
      : null;

  const base = {
    id: row.id,
    email: row.email,
    employeeId: row.employeeId ?? null,
    prn: row.prn ?? null,
    role: row.role as UserRole,
    accountStatus: ((row.accountStatus as AccountStatus) || (row.active ? 'ACTIVE' : 'DISABLED')),
    lastLoginAt: row.lastLoginAt ? new Date(row.lastLoginAt).toISOString() : null,
    academicYear: row.academicYear ?? '2026-27',
    departmentId: row.departmentId ?? null,
    sectionId: row.sectionId ?? null,
    fullName: row.fullName,
    designation,
    dob: row.dob ?? null,
    gender: row.gender ?? null,
    fatherName: row.fatherName ?? null,
    phone,
    personalEmail: row.personalEmail ?? null,
    address: row.address ?? null,
    bloodGroup: row.bloodGroup ?? null,
    emergencyContact: row.emergencyContact ?? null,
    qualification: row.qualification ?? null,
    specialization: row.specialization ?? null,
    experienceYears: row.experienceYears ?? null,
    joiningDate: row.joiningDate ?? null,
    bio: row.bio ?? null,
    profilePhotoData: row.profilePhotoData ?? null,
  };

  return {
    ...base,
    completion: computeProfileCompletion(base),
  };
}

import { desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { academicYears, departments, promotionRuns, sections, studentAcademicRecords, users } from '../db/schema.ts';
import {
  computeStudentAcademicAssignment,
  normalizeAcademicTerm,
  parseAcademicYearStart,
  parseStudentPrnOrEmail,
  type AcademicOverrideField,
  type AcademicReviewStatus,
  type AcademicTerm,
  type StudentAcademicAssignmentMeta,
} from '../lib/studentYear.ts';

export interface ActiveAcademicPeriod {
  id: number | null;
  label: string;
  startYear: number | null;
  term: AcademicTerm;
}

/**
 * Reads the current academic year & term configured in the app (`academic_years` where `is_current = true`).
 * Never uses the calendar year (e.g. January 2027 inside academic year 2026-27 still uses startYear 2026).
 */
export async function getActiveAcademicPeriod(): Promise<ActiveAcademicPeriod> {
  const rows = await db
    .select()
    .from(academicYears)
    .orderBy(desc(academicYears.isCurrent), desc(academicYears.startDate), desc(academicYears.id));
  const current = rows.find((r) => r.isCurrent) || rows[0] || null;
  if (!current) {
    return {
      id: null,
      label: '',
      startYear: null,
      term: 'ODD',
    };
  }
  return {
    id: current.id,
    label: current.label,
    startYear: parseAcademicYearStart(current.label),
    term: normalizeAcademicTerm(current.currentTerm),
  };
}

/**
 * Returns true if the student has already been processed/promoted into the target academic year
 * by Semester Promotion, so auto-recalculation never double-promotes them.
 */
export function isStudentAlreadyPromotedForPeriod(params: {
  studentUserId: number;
  currentAcademicYearLabel: string;
  academicAssignment?: StudentAcademicAssignmentMeta | null;
  appliedPromotionRuns: Array<{
    id: number;
    nextAcademicYear: string;
    academicYear: string;
    status: string;
    studentSnapshots: Array<{ userId: number; outcome: string; after?: { academicYear?: string | null; semester?: number | null } }>;
  }>;
  records: Array<{
    studentUserId: number;
    academicYear: string;
    outcome: string;
    promotionRunId: number | null;
  }>;
}): { alreadyPromoted: boolean; promotionRunId: number | null; reason: string | null } {
  const targetLabel = params.currentAcademicYearLabel.trim();
  if (!targetLabel) {
    return { alreadyPromoted: false, promotionRunId: null, reason: null };
  }

  if (
    params.academicAssignment?.lastPromotedAcademicYear &&
    params.academicAssignment.lastPromotedAcademicYear.trim() === targetLabel
  ) {
    return {
      alreadyPromoted: true,
      promotionRunId: params.academicAssignment.lastPromotionRunId ?? null,
      reason: `Already promoted for ${targetLabel} via Semester Promotion.`,
    };
  }

  for (const run of params.appliedPromotionRuns) {
    if (run.status !== 'APPLIED') continue;
    if (run.nextAcademicYear.trim() !== targetLabel) continue;
    const snap = (Array.isArray(run.studentSnapshots) ? run.studentSnapshots : []).find(
      (s) => s.userId === params.studentUserId
    );
    if (
      snap &&
      (snap.outcome === 'PROMOTED' ||
        snap.outcome === 'PROMOTED_WITH_BACKLOGS' ||
        snap.outcome === 'DETAINED' ||
        snap.outcome === 'GRADUATED')
    ) {
      return {
        alreadyPromoted: true,
        promotionRunId: run.id,
        reason: `Already processed by Semester Promotion #${run.id} for ${targetLabel} (${snap.outcome.replace(/_/g, ' ')}).`,
      };
    }
  }

  const promotedRecord = params.records.find(
    (r) =>
      r.studentUserId === params.studentUserId &&
      r.academicYear.trim() === targetLabel &&
      r.promotionRunId != null &&
      ['PROMOTED', 'PROMOTED_WITH_BACKLOGS', 'DETAINED', 'GRADUATED'].includes(r.outcome)
  );
  if (promotedRecord) {
    return {
      alreadyPromoted: true,
      promotionRunId: promotedRecord.promotionRunId,
      reason: `Already has Semester Promotion record for ${targetLabel}.`,
    };
  }

  return { alreadyPromoted: false, promotionRunId: null, reason: null };
}

export type RecalcAction =
  | 'UPDATE'
  | 'NO_CHANGE'
  | 'OVERRIDDEN'
  | 'ALREADY_PROMOTED'
  | 'COMPLETION_REVIEW'
  | 'ADMIN_REVIEW'
  | 'UNPARSED';

export interface RecalcPreviewItem {
  userId: number;
  fullName: string;
  prn: string | null;
  email: string;
  role: string;
  joiningYear: number | null;
  currentYearOfStudy: number | null;
  currentSemester: number | null;
  currentDepartmentId: number | null;
  currentDepartmentCode: string | null;
  currentSectionId: number | null;
  currentSectionLabel: string | null;
  currentAcademicYear: string | null;
  nextYearOfStudy: number | null;
  nextSemester: number | null;
  nextDepartmentId: number | null;
  nextDepartmentCode: string | null;
  status: AcademicReviewStatus;
  action: RecalcAction;
  needsSection: boolean;
  reason: string | null;
  changedFields: string[];
}

export interface RecalcPreviewResponse {
  academicYear: ActiveAcademicPeriod;
  summary: {
    totalStudents: number;
    toUpdate: number;
    noChange: number;
    overridden: number;
    alreadyPromoted: number;
    completionReview: number;
    adminReview: number;
    unparsed: number;
    needsSection: number;
  };
  items: RecalcPreviewItem[];
}

export async function buildStudentRecalculationPreview(options?: {
  departmentId?: number | null;
  overrideTerm?: AcademicTerm;
}): Promise<RecalcPreviewResponse> {
  const period = await getActiveAcademicPeriod();
  const effectivePeriod: ActiveAcademicPeriod = options?.overrideTerm
    ? { ...period, term: normalizeAcademicTerm(options.overrideTerm) }
    : period;

  const [studentRows, allDepts, allSections, allRuns, allRecords] = await Promise.all([
    db
      .select()
      .from(users)
      .where(inArray(users.role, ['STUDENT', 'CR'])),
    db.select().from(departments),
    db.select().from(sections),
    db.select().from(promotionRuns).where(eq(promotionRuns.status, 'APPLIED')),
    db.select().from(studentAcademicRecords),
  ]);

  const deptById = new Map(allDepts.map((d) => [d.id, d]));
  const deptByCode = new Map(allDepts.map((d) => [d.code.trim().toUpperCase(), d]));
  const secById = new Map(allSections.map((s) => [s.id, s]));

  const filteredStudents = studentRows.filter((u) => {
    if (options?.departmentId && u.departmentId !== options.departmentId) return false;
    return true;
  });

  const items: RecalcPreviewItem[] = filteredStudents
    .sort((a, b) => (a.prn || a.email).localeCompare(b.prn || b.email))
    .map((u) => {
      const prefs = (u.preferences as Record<string, unknown>) || {};
      const assignMeta = (prefs.academicAssignment as StudentAcademicAssignmentMeta | undefined) || null;
      const parsed = parseStudentPrnOrEmail({ email: u.email, prn: u.prn });
      const existingJoiningYear =
        u.joiningYear ??
        (typeof prefs.joiningYear === 'number' && Number.isFinite(prefs.joiningYear) ? prefs.joiningYear : null) ??
        parsed.joiningYear;
      const parsedDeptId =
        parsed.matched && parsed.departmentCode
          ? deptByCode.get(parsed.departmentCode.toUpperCase())?.id ?? null
          : null;

      const curDept = u.departmentId ? deptById.get(u.departmentId) : null;
      const curSec = u.sectionId ? secById.get(u.sectionId) : null;
      const curSecLabel = curSec ? `Sem ${curSec.semester} - Sec ${curSec.name}` : null;

      const computed = computeStudentAcademicAssignment({
        joiningYear: existingJoiningYear,
        currentAcademicYearStart: effectivePeriod.startYear,
        currentTerm: effectivePeriod.term,
        existingOverride: assignMeta,
        existingYearOfStudy: u.yearOfStudy ?? (u.semester ? Math.ceil(u.semester / 2) : null),
        existingSemester: u.semester,
        existingDepartmentId: u.departmentId,
        existingSectionId: u.sectionId,
        parsedDepartmentId: parsedDeptId,
      });

      const nextDept = computed.departmentId ? deptById.get(computed.departmentId) : null;

      if (computed.status === 'OVERRIDDEN') {
        return {
          userId: u.id,
          fullName: u.fullName,
          prn: u.prn,
          email: u.email,
          role: u.role,
          joiningYear: existingJoiningYear,
          currentYearOfStudy: u.yearOfStudy ?? null,
          currentSemester: u.semester ?? null,
          currentDepartmentId: u.departmentId ?? null,
          currentDepartmentCode: curDept?.code ?? null,
          currentSectionId: u.sectionId ?? null,
          currentSectionLabel: curSecLabel,
          currentAcademicYear: u.academicYear ?? null,
          nextYearOfStudy: computed.yearOfStudy,
          nextSemester: computed.semester,
          nextDepartmentId: computed.departmentId,
          nextDepartmentCode: nextDept?.code ?? null,
          status: 'OVERRIDDEN',
          action: 'OVERRIDDEN',
          needsSection: computed.needsSection,
          reason: computed.reviewReason,
          changedFields: [],
        };
      }

      const promoCheck = isStudentAlreadyPromotedForPeriod({
        studentUserId: u.id,
        currentAcademicYearLabel: effectivePeriod.label,
        academicAssignment: assignMeta,
        appliedPromotionRuns: allRuns,
        records: allRecords,
      });

      if (promoCheck.alreadyPromoted) {
        return {
          userId: u.id,
          fullName: u.fullName,
          prn: u.prn,
          email: u.email,
          role: u.role,
          joiningYear: existingJoiningYear,
          currentYearOfStudy: u.yearOfStudy ?? null,
          currentSemester: u.semester ?? null,
          currentDepartmentId: u.departmentId ?? null,
          currentDepartmentCode: curDept?.code ?? null,
          currentSectionId: u.sectionId ?? null,
          currentSectionLabel: curSecLabel,
          currentAcademicYear: u.academicYear ?? null,
          nextYearOfStudy: u.yearOfStudy ?? (u.semester ? Math.ceil(u.semester / 2) : null),
          nextSemester: u.semester ?? null,
          nextDepartmentId: u.departmentId ?? null,
          nextDepartmentCode: curDept?.code ?? null,
          status: (u.academicReviewStatus as AcademicReviewStatus) || 'VALID',
          action: 'ALREADY_PROMOTED',
          needsSection: u.sectionId == null,
          reason: promoCheck.reason,
          changedFields: [],
        };
      }

      if (
        computed.status === 'COMPLETION_REVIEW' ||
        computed.status === 'ADMIN_REVIEW' ||
        computed.status === 'UNPARSED'
      ) {
        const statusChanged = u.academicReviewStatus !== computed.status || u.joiningYear !== existingJoiningYear;
        return {
          userId: u.id,
          fullName: u.fullName,
          prn: u.prn,
          email: u.email,
          role: u.role,
          joiningYear: existingJoiningYear,
          currentYearOfStudy: u.yearOfStudy ?? null,
          currentSemester: u.semester ?? null,
          currentDepartmentId: u.departmentId ?? null,
          currentDepartmentCode: curDept?.code ?? null,
          currentSectionId: u.sectionId ?? null,
          currentSectionLabel: curSecLabel,
          currentAcademicYear: u.academicYear ?? null,
          nextYearOfStudy: computed.yearOfStudy,
          nextSemester: computed.semester,
          nextDepartmentId: computed.departmentId,
          nextDepartmentCode: nextDept?.code ?? null,
          status: computed.status,
          action: computed.status,
          needsSection: computed.needsSection,
          reason: computed.reviewReason,
          changedFields: statusChanged ? ['academicReviewStatus'] : [],
        };
      }

      const changedFields: string[] = [];
      if (u.joiningYear !== existingJoiningYear && existingJoiningYear != null) changedFields.push('joiningYear');
      if (u.yearOfStudy !== computed.yearOfStudy) changedFields.push('yearOfStudy');
      if (u.semester !== computed.semester) changedFields.push('semester');
      if (u.departmentId !== computed.departmentId && computed.departmentId != null) changedFields.push('departmentId');
      if (effectivePeriod.label && u.academicYear !== effectivePeriod.label) changedFields.push('academicYear');
      if (u.academicReviewStatus !== 'VALID') changedFields.push('academicReviewStatus');

      return {
        userId: u.id,
        fullName: u.fullName,
        prn: u.prn,
        email: u.email,
        role: u.role,
        joiningYear: existingJoiningYear,
        currentYearOfStudy: u.yearOfStudy ?? null,
        currentSemester: u.semester ?? null,
        currentDepartmentId: u.departmentId ?? null,
        currentDepartmentCode: curDept?.code ?? null,
        currentSectionId: u.sectionId ?? null,
        currentSectionLabel: curSecLabel,
        currentAcademicYear: u.academicYear ?? null,
        nextYearOfStudy: computed.yearOfStudy,
        nextSemester: computed.semester,
        nextDepartmentId: computed.departmentId,
        nextDepartmentCode: nextDept?.code ?? null,
        status: 'VALID',
        action: changedFields.length > 0 ? 'UPDATE' : 'NO_CHANGE',
        needsSection: computed.needsSection,
        reason: computed.needsSection ? 'Section not assigned — will remain blank until admin assigns it.' : null,
        changedFields,
      };
    });

  return {
    academicYear: effectivePeriod,
    summary: {
      totalStudents: items.length,
      toUpdate: items.filter((i) => i.action === 'UPDATE').length,
      noChange: items.filter((i) => i.action === 'NO_CHANGE').length,
      overridden: items.filter((i) => i.action === 'OVERRIDDEN').length,
      alreadyPromoted: items.filter((i) => i.action === 'ALREADY_PROMOTED').length,
      completionReview: items.filter((i) => i.action === 'COMPLETION_REVIEW').length,
      adminReview: items.filter((i) => i.action === 'ADMIN_REVIEW').length,
      unparsed: items.filter((i) => i.action === 'UNPARSED').length,
      needsSection: items.filter((i) => i.needsSection).length,
    },
    items,
  };
}

export async function applyStudentRecalculation(options?: {
  departmentId?: number | null;
  overrideTerm?: AcademicTerm;
}): Promise<{
  academicYear: ActiveAcademicPeriod;
  updatedCount: number;
  flaggedCount: number;
  skippedOverridden: number;
  skippedAlreadyPromoted: number;
  preview: RecalcPreviewResponse;
}> {
  const preview = await buildStudentRecalculationPreview(options);
  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  let flaggedCount = 0;

  const targetIds = preview.items
    .filter((i) => i.action === 'UPDATE' || (i.changedFields.length > 0 && ['COMPLETION_REVIEW', 'ADMIN_REVIEW', 'UNPARSED'].includes(i.action)))
    .map((i) => i.userId);

  const existingRows =
    targetIds.length > 0 ? await db.select().from(users).where(inArray(users.id, targetIds)) : [];
  const rowMap = new Map(existingRows.map((r) => [r.id, r]));

  for (const item of preview.items) {
    if (item.action === 'OVERRIDDEN' || item.action === 'ALREADY_PROMOTED' || item.action === 'NO_CHANGE') {
      continue;
    }
    const existing = rowMap.get(item.userId);
    if (!existing) continue;

    const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
    const prevAssign = (existingPrefs.academicAssignment as StudentAcademicAssignmentMeta | undefined) || {};
    // Double safety: never overwrite an override even if DB changed between preview & apply
    if (prevAssign.manualOverride === true) continue;

    if (item.action === 'UPDATE') {
      const nextPrefs: Record<string, unknown> = {
        ...existingPrefs,
        ...(item.joiningYear != null ? { joiningYear: item.joiningYear } : {}),
        academicAssignment: {
          ...prevAssign,
          manualOverride: false,
          lastAssignedAcademicYear: preview.academicYear.label || existing.academicYear,
          lastAssignedTerm: preview.academicYear.term,
          reviewReason: null,
          updatedAt: nowIso,
        },
      };

      await db
        .update(users)
        .set({
          joiningYear: item.joiningYear,
          yearOfStudy: item.nextYearOfStudy,
          semester: item.nextSemester,
          ...(item.nextDepartmentId != null ? { departmentId: item.nextDepartmentId } : {}),
          ...(preview.academicYear.label ? { academicYear: preview.academicYear.label } : {}),
          academicReviewStatus: 'VALID',
          preferences: nextPrefs,
        })
        .where(eq(users.id, existing.id));
      updatedCount += 1;
    } else if (
      ['COMPLETION_REVIEW', 'ADMIN_REVIEW', 'UNPARSED'].includes(item.action) &&
      item.changedFields.length > 0
    ) {
      const nextPrefs: Record<string, unknown> = {
        ...existingPrefs,
        ...(item.joiningYear != null ? { joiningYear: item.joiningYear } : {}),
        academicAssignment: {
          ...prevAssign,
          reviewReason: item.reason,
          updatedAt: nowIso,
        },
      };
      // NEVER delete accounts for COMPLETION_REVIEW / ADMIN_REVIEW / UNPARSED
      await db
        .update(users)
        .set({
          ...(item.joiningYear != null ? { joiningYear: item.joiningYear } : {}),
          academicReviewStatus: item.status,
          preferences: nextPrefs,
        })
        .where(eq(users.id, existing.id));
      flaggedCount += 1;
    }
  }

  return {
    academicYear: preview.academicYear,
    updatedCount,
    flaggedCount,
    skippedOverridden: preview.summary.overridden,
    skippedAlreadyPromoted: preview.summary.alreadyPromoted,
    preview,
  };
}

export function buildOverrideFieldsList(params: {
  yearOfStudy?: number | null;
  semester?: number | null;
  departmentId?: number | null;
  sectionId?: number | null;
}): AcademicOverrideField[] {
  const fields: AcademicOverrideField[] = [];
  if (params.yearOfStudy !== undefined) fields.push('year');
  if (params.semester !== undefined) fields.push('semester');
  if (params.departmentId !== undefined) fields.push('branch');
  if (params.sectionId !== undefined) fields.push('section');
  return fields;
}

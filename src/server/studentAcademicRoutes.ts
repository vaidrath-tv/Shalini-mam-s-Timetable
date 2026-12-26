import { Router, type Response } from 'express';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs, departments, sections, users } from '../db/schema.ts';
import { ADMIN_ROLES, TOP_ADMIN_ROLES, requireAuth, requireRoles, type AuthRequest } from './auth.ts';
import {
  applyStudentRecalculation,
  buildOverrideFieldsList,
  buildStudentRecalculationPreview,
  getActiveAcademicPeriod,
} from './studentAcademicService.ts';
import {
  computeStudentAcademicAssignment,
  normalizeAcademicTerm,
  parseStudentPrnOrEmail,
  type AcademicTerm,
  type StudentAcademicAssignmentMeta,
} from '../lib/studentYear.ts';

const router = Router();

async function writeAcademicAudit(params: {
  actor?: AuthRequest['authUser'];
  action: string;
  entityType: string;
  entityId?: number | string | null;
  summary: string;
}) {
  try {
    await db.insert(auditLogs).values({
      actorId: params.actor?.id ?? null,
      actorEmail: params.actor?.email ?? 'system',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      summary: params.summary,
    });
  } catch {
    // non-fatal audit log failure
  }
}

// ============================================================================
// 1. AUTO-ASSIGN / RECALCULATE YEAR OF STUDY (PREVIEW + APPLY)
// ============================================================================

async function handleRecalcPreview(req: AuthRequest, res: Response) {
  try {
    const actor = req.authUser!;
    const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
    const reqDeptId = req.body?.departmentId ?? req.query?.departmentId;
    const deptFilter = !isTopAdmin && actor.departmentId
      ? actor.departmentId
      : reqDeptId
      ? Number(reqDeptId)
      : null;
    const rawTerm = req.body?.term ?? req.query?.term;
    const overrideTerm: AcademicTerm | undefined = rawTerm ? normalizeAcademicTerm(String(rawTerm)) : undefined;

    const preview = await buildStudentRecalculationPreview({
      departmentId: deptFilter && Number.isInteger(deptFilter) && deptFilter > 0 ? deptFilter : null,
      overrideTerm,
    });

    res.json(preview);
  } catch (err) {
    console.error('Student year recalculation preview error:', err);
    res.status(500).json({ error: 'Unable to generate student year-of-study preview.' });
  }
}

router.get(
  '/admin/students/academic-recalculate/preview',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  handleRecalcPreview
);
router.post(
  '/admin/students/academic-recalculate/preview',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  handleRecalcPreview
);

router.post(
  '/admin/students/academic-recalculate/apply',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const isTopAdmin = TOP_ADMIN_ROLES.includes(actor.role);
      const reqDeptId = req.body?.departmentId;
      const deptFilter = !isTopAdmin && actor.departmentId
        ? actor.departmentId
        : reqDeptId
        ? Number(reqDeptId)
        : null;
      const overrideTerm: AcademicTerm | undefined = req.body?.term
        ? normalizeAcademicTerm(String(req.body.term))
        : undefined;

      const result = await applyStudentRecalculation({
        departmentId: deptFilter && Number.isInteger(deptFilter) && deptFilter > 0 ? deptFilter : null,
        overrideTerm,
      });

      await writeAcademicAudit({
        actor,
        action: 'RECALCULATE_STUDENT_YEARS',
        entityType: 'academic_year',
        entityId: result.academicYear.id,
        summary: `Recalculated student years for ${result.academicYear.label} (${result.academicYear.term} term): ${result.updatedCount} updated, ${result.flaggedCount} flagged for review, ${result.skippedOverridden} overrides preserved, ${result.skippedAlreadyPromoted} already promoted skipped.`,
      });

      res.json({
        academicYear: result.academicYear,
        updatedCount: result.updatedCount,
        flaggedCount: result.flaggedCount,
        skippedOverridden: result.skippedOverridden,
        skippedAlreadyPromoted: result.skippedAlreadyPromoted,
        summary: result.preview.summary,
      });
    } catch (err) {
      console.error('Student year recalculation apply error:', err);
      res.status(500).json({ error: 'Unable to apply student year-of-study recalculation.' });
    }
  }
);

// ============================================================================
// 2. MANUAL OVERRIDE & RESET TO AUTOMATIC (lateral entry, transfer, year-back, branch change)
// ============================================================================

router.patch(
  '/admin/students/:id/academic-override',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid student ID.' });
      }

      const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Student account not found.' });
      if (existing.role !== 'STUDENT' && existing.role !== 'CR') {
        return res.status(400).json({ error: 'Academic year overrides apply only to Student and CR accounts.' });
      }
      if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && existing.departmentId && existing.departmentId !== actor.departmentId) {
        return res.status(403).json({ error: 'You can only override students in your own department.' });
      }

      const { yearOfStudy, semester, departmentId, sectionId, reason } = req.body || {};
      const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
      if (!cleanReason) {
        return res.status(400).json({ error: 'A reason is required for manual overrides (e.g. Lateral entry, Transfer, Year-back, Branch change).' });
      }

      const updateSet: Record<string, unknown> = {};
      if (yearOfStudy !== undefined && yearOfStudy !== null && yearOfStudy !== '') {
        const y = Number(yearOfStudy);
        if (!Number.isInteger(y) || y < 1 || y > 6) {
          return res.status(400).json({ error: 'Year of study must be an integer between 1 and 6.' });
        }
        updateSet.yearOfStudy = y;
      }
      if (semester !== undefined && semester !== null && semester !== '') {
        const sem = Number(semester);
        if (!Number.isInteger(sem) || sem < 1 || sem > 8) {
          return res.status(400).json({ error: 'Semester must be an integer between 1 and 8.' });
        }
        updateSet.semester = sem;
      }
      if (departmentId !== undefined) {
        if (departmentId === null || departmentId === '') {
          updateSet.departmentId = null;
        } else {
          const dId = Number(departmentId);
          const [dept] = await db.select({ id: departments.id }).from(departments).where(eq(departments.id, dId)).limit(1);
          if (!dept) return res.status(400).json({ error: 'Selected branch/department does not exist.' });
          updateSet.departmentId = dId;
        }
      }
      if (sectionId !== undefined) {
        if (sectionId === null || sectionId === '') {
          updateSet.sectionId = null;
        } else {
          const sId = Number(sectionId);
          const [sec] = await db.select().from(sections).where(eq(sections.id, sId)).limit(1);
          if (!sec) return res.status(400).json({ error: 'Selected section does not exist.' });
          updateSet.sectionId = sId;
        }
      }

      const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
      const prevAssign = (existingPrefs.academicAssignment as StudentAcademicAssignmentMeta | undefined) || {};
      const nextFields = new Set(prevAssign.overrideFields || []);
      for (const f of buildOverrideFieldsList({
        yearOfStudy: updateSet.yearOfStudy as number | undefined,
        semester: updateSet.semester as number | undefined,
        departmentId: updateSet.departmentId as number | null | undefined,
        sectionId: updateSet.sectionId as number | null | undefined,
      })) {
        nextFields.add(f);
      }

      const nowIso = new Date().toISOString();
      updateSet.academicReviewStatus = 'OVERRIDDEN';
      updateSet.preferences = {
        ...existingPrefs,
        adminEdited: true,
        academicAssignment: {
          ...prevAssign,
          manualOverride: true,
          overrideFields: Array.from(nextFields),
          overrideReason: cleanReason,
          overriddenBy: actor.id,
          overriddenAt: nowIso,
          reviewReason: cleanReason,
          updatedAt: nowIso,
        },
      };

      const [updated] = await db.update(users).set(updateSet).where(eq(users.id, id)).returning();

      await writeAcademicAudit({
        actor,
        action: 'OVERRIDE_STUDENT_ACADEMIC',
        entityType: 'user',
        entityId: id,
        summary: `Applied manual academic override for ${existing.prn || existing.email}: ${cleanReason} (fields: ${Array.from(nextFields).join(', ')}).`,
      });

      res.json({
        updated: true,
        user: {
          id: updated.id,
          yearOfStudy: updated.yearOfStudy,
          semester: updated.semester,
          departmentId: updated.departmentId,
          sectionId: updated.sectionId,
          academicReviewStatus: updated.academicReviewStatus,
          academicAssignment: (updated.preferences as Record<string, unknown>)?.academicAssignment || null,
        },
      });
    } catch (err) {
      console.error('Override student academic error:', err);
      res.status(500).json({ error: 'Unable to apply manual override.' });
    }
  }
);

router.post(
  '/admin/students/:id/academic-reset',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid student ID.' });
      }

      const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      if (!existing) return res.status(404).json({ error: 'Student account not found.' });
      if (existing.role !== 'STUDENT' && existing.role !== 'CR') {
        return res.status(400).json({ error: 'Academic reset applies only to Student and CR accounts.' });
      }
      if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && existing.departmentId && existing.departmentId !== actor.departmentId) {
        return res.status(403).json({ error: 'You can only reset students in your own department.' });
      }

      const [period, allDepts] = await Promise.all([
        getActiveAcademicPeriod(),
        db.select().from(departments),
      ]);
      const deptByCode = new Map(allDepts.map((d) => [d.code.trim().toUpperCase(), d.id]));
      const existingPrefs = ((existing.preferences as Record<string, unknown>) || {});
      const parsed = parseStudentPrnOrEmail({ email: existing.email, prn: existing.prn });
      const joiningYear =
        parsed.joiningYear ??
        existing.joiningYear ??
        (typeof existingPrefs.joiningYear === 'number' ? existingPrefs.joiningYear : null);
      const parsedDeptId =
        parsed.matched && parsed.departmentCode ? deptByCode.get(parsed.departmentCode.toUpperCase()) ?? null : null;

      const computed = computeStudentAcademicAssignment({
        joiningYear,
        currentAcademicYearStart: period.startYear,
        currentTerm: period.term,
        existingOverride: null,
        existingDepartmentId: parsedDeptId ?? existing.departmentId,
        existingSectionId: existing.sectionId, // never clear or guess section silently
        parsedDepartmentId: parsedDeptId,
      });

      const nowIso = new Date().toISOString();
      const nextPrefs: Record<string, unknown> = {
        ...existingPrefs,
        ...(joiningYear != null ? { joiningYear } : {}),
        academicAssignment: {
          manualOverride: false,
          overrideFields: [],
          overrideReason: null,
          overriddenBy: null,
          overriddenAt: null,
          lastAssignedAcademicYear: period.label || existing.academicYear,
          lastAssignedTerm: period.term,
          reviewReason: computed.reviewReason,
          updatedAt: nowIso,
        },
      };

      const [updated] = await db
        .update(users)
        .set({
          joiningYear,
          yearOfStudy: computed.yearOfStudy,
          semester: computed.semester,
          ...(parsedDeptId != null ? { departmentId: parsedDeptId } : {}),
          ...(period.label ? { academicYear: period.label } : {}),
          academicReviewStatus: computed.status,
          preferences: nextPrefs,
        })
        .where(eq(users.id, id))
        .returning();

      await writeAcademicAudit({
        actor,
        action: 'RESET_STUDENT_ACADEMIC_AUTO',
        entityType: 'user',
        entityId: id,
        summary: `Reset ${existing.prn || existing.email} to automatic year/semester calculation (${period.label} ${period.term} → ${computed.status}, Year ${computed.yearOfStudy ?? '—'}, Sem ${computed.semester ?? '—'}).`,
      });

      res.json({
        reset: true,
        user: {
          id: updated.id,
          joiningYear: updated.joiningYear,
          yearOfStudy: updated.yearOfStudy,
          semester: updated.semester,
          departmentId: updated.departmentId,
          sectionId: updated.sectionId,
          academicYear: updated.academicYear,
          academicReviewStatus: updated.academicReviewStatus,
          academicAssignment: (updated.preferences as Record<string, unknown>)?.academicAssignment || null,
        },
      });
    } catch (err) {
      console.error('Reset student academic error:', err);
      res.status(500).json({ error: 'Unable to reset student academic assignment to automatic.' });
    }
  }
);

// ============================================================================
// 3. BULK SECTION ASSIGNMENT (MULTI-SELECT & CSV)
// ============================================================================

router.post(
  '/admin/students/bulk-assign-section',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const studentIds: number[] = Array.isArray(req.body?.studentIds)
        ? Array.from(
            new Set<number>(
              req.body.studentIds
                .map((x: unknown) => Number(x))
                .filter((n: number): n is number => Number.isInteger(n) && n > 0)
            )
          )
        : [];
      const sectionId = Number(req.body?.sectionId);
      const allowOverwrite = req.body?.confirmOverwrite !== false;

      if (studentIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one student.' });
      }
      if (!Number.isInteger(sectionId) || sectionId <= 0) {
        return res.status(400).json({ error: 'Choose a valid target section.' });
      }

      const [targetSec] = await db.select().from(sections).where(eq(sections.id, sectionId)).limit(1);
      if (!targetSec) return res.status(404).json({ error: 'Target section not found.' });

      if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && targetSec.departmentId !== actor.departmentId) {
        return res.status(403).json({ error: 'You can only assign students to sections in your own department.' });
      }

      const rows = await db
        .select()
        .from(users)
        .where(inArray(users.id, studentIds));

      let assignedCount = 0;
      let skippedCount = 0;
      const errors: string[] = [];

      for (const stu of rows) {
        if (stu.role !== 'STUDENT' && stu.role !== 'CR') {
          skippedCount += 1;
          errors.push(`${stu.fullName}: skipped (not a student account).`);
          continue;
        }
        if (stu.sectionId && stu.sectionId !== sectionId && !allowOverwrite) {
          skippedCount += 1;
          continue;
        }
        if (!TOP_ADMIN_ROLES.includes(actor.role) && actor.departmentId && stu.departmentId && stu.departmentId !== actor.departmentId) {
          skippedCount += 1;
          errors.push(`${stu.fullName}: skipped (belongs to another department).`);
          continue;
        }
        await db
          .update(users)
          .set({
            sectionId: targetSec.id,
            departmentId: stu.departmentId ?? targetSec.departmentId,
            semester: stu.semester ?? targetSec.semester,
            yearOfStudy: stu.yearOfStudy ?? Math.ceil((stu.semester ?? targetSec.semester) / 2),
          })
          .where(eq(users.id, stu.id));
        assignedCount += 1;
      }

      await writeAcademicAudit({
        actor,
        action: 'BULK_ASSIGN_SECTION',
        entityType: 'section',
        entityId: targetSec.id,
        summary: `Assigned ${assignedCount} student(s) to Sem ${targetSec.semester} - Sec ${targetSec.name} (${skippedCount} skipped).`,
      });

      res.json({
        assignedCount,
        skippedCount,
        section: targetSec,
        errors,
      });
    } catch (err) {
      console.error('Bulk assign section error:', err);
      res.status(500).json({ error: 'Unable to assign section to selected students.' });
    }
  }
);

interface SectionCsvMatchedRow {
  row: number;
  identifier: string;
  studentId: number;
  fullName: string;
  prn: string | null;
  email: string;
  currentSectionLabel: string | null;
  targetSectionId: number;
  targetSectionLabel: string;
  isOverwrite: boolean;
}

async function validateSectionCsvRows(params: {
  rows: Array<Record<string, unknown>>;
  actor: AuthRequest['authUser'] & {};
}) {
  const [allStudents, allSections, allDepts] = await Promise.all([
    db.select().from(users).where(inArray(users.role, ['STUDENT', 'CR'])),
    db.select().from(sections),
    db.select().from(departments),
  ]);

  const deptById = new Map(allDepts.map((d) => [d.id, d]));
  const deptByCode = new Map(allDepts.map((d) => [d.code.trim().toUpperCase(), d]));
  const secById = new Map(allSections.map((s) => [s.id, s]));
  const stuByEmail = new Map(allStudents.map((u) => [u.email.trim().toLowerCase(), u]));
  const stuByPrn = new Map(
    allStudents
      .filter((u) => u.prn && u.prn.trim())
      .map((u) => [u.prn!.trim().replace(/\s+/g, '').toLowerCase(), u])
  );

  const validRows: SectionCsvMatchedRow[] = [];
  const rowErrors: Array<{ row: number; identifier: string; reason: string }> = [];
  const isTopAdmin = TOP_ADMIN_ROLES.includes(params.actor.role);

  params.rows.forEach((raw, idx) => {
    const rowNum = idx + 1;
    const rawEmail = String(raw.email || raw.Email || raw['College Email'] || '').trim().toLowerCase();
    const rawPrn = String(raw.prn || raw.PRN || raw.usn || raw.USN || '').trim().replace(/\s+/g, '').toLowerCase();
    const identifier = rawPrn || rawEmail;

    if (!identifier) {
      rowErrors.push({ row: rowNum, identifier: '—', reason: 'Missing PRN or college email.' });
      return;
    }

    const stu = (rawEmail ? stuByEmail.get(rawEmail) : undefined) || (rawPrn ? stuByPrn.get(rawPrn) : undefined);
    if (!stu) {
      rowErrors.push({ row: rowNum, identifier, reason: 'No matching Student/CR account found.' });
      return;
    }

    if (!isTopAdmin && params.actor.departmentId && stu.departmentId && stu.departmentId !== params.actor.departmentId) {
      rowErrors.push({ row: rowNum, identifier, reason: 'Student belongs to another department.' });
      return;
    }

    const rawSecId = raw.sectionId ?? raw['Section ID'];
    const rawSecName = String(raw.section || raw.Section || raw.sectionName || raw['Section Name'] || '').trim();
    const rawDeptCode = String(raw.branch || raw.department || raw.Department || raw.Branch || '').trim().toUpperCase();
    const rawSem = raw.semester ?? raw.Semester;

    let targetSec: (typeof allSections)[number] | undefined;
    if (rawSecId && Number(rawSecId) > 0) {
      targetSec = secById.get(Number(rawSecId));
    } else if (rawSecName) {
      const targetDeptId = rawDeptCode ? deptByCode.get(rawDeptCode)?.id ?? null : stu.departmentId;
      const targetSem = rawSem ? Number(rawSem) : stu.semester;
      targetSec = allSections.find((s) => {
        if (s.name.trim().toLowerCase() !== rawSecName.toLowerCase()) return false;
        if (targetDeptId && s.departmentId !== targetDeptId) return false;
        if (targetSem && s.semester !== targetSem) return false;
        return true;
      });
    }

    if (!targetSec) {
      rowErrors.push({
        row: rowNum,
        identifier,
        reason: `Section "${rawSecName || rawSecId || ''}" not found for branch/semester. Never guessed automatically.`,
      });
      return;
    }

    if (!isTopAdmin && params.actor.departmentId && targetSec.departmentId !== params.actor.departmentId) {
      rowErrors.push({ row: rowNum, identifier, reason: 'Target section belongs to another department.' });
      return;
    }

    const curSec = stu.sectionId ? secById.get(stu.sectionId) : null;
    const curDept = curSec ? deptById.get(curSec.departmentId) : null;
    const targetDept = deptById.get(targetSec.departmentId);

    validRows.push({
      row: rowNum,
      identifier,
      studentId: stu.id,
      fullName: stu.fullName,
      prn: stu.prn,
      email: stu.email,
      currentSectionLabel: curSec ? `${curDept?.code || ''} Sem ${curSec.semester} - Sec ${curSec.name}`.trim() : null,
      targetSectionId: targetSec.id,
      targetSectionLabel: `${targetDept?.code || ''} Sem ${targetSec.semester} - Sec ${targetSec.name}`.trim(),
      isOverwrite: Boolean(stu.sectionId && stu.sectionId !== targetSec.id),
    });
  });

  return {
    validRows,
    rowErrors,
    overwriteCount: validRows.filter((r) => r.isOverwrite).length,
    totalRows: params.rows.length,
  };
}

router.post(
  '/admin/students/bulk-assign-section-csv/preview',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length === 0) {
        return res.status(400).json({ error: 'Upload or paste at least one CSV row.' });
      }
      const result = await validateSectionCsvRows({ rows, actor: req.authUser! });
      res.json(result);
    } catch (err) {
      console.error('Bulk section CSV preview error:', err);
      res.status(500).json({ error: 'Unable to validate CSV rows.' });
    }
  }
);

router.post(
  '/admin/students/bulk-assign-section-csv/apply',
  requireAuth,
  requireRoles(...ADMIN_ROLES),
  async (req: AuthRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const confirmOverwrite = req.body?.confirmOverwrite === true;
      if (rows.length === 0) {
        return res.status(400).json({ error: 'No CSV rows supplied.' });
      }

      const validation = await validateSectionCsvRows({ rows, actor });
      let assignedCount = 0;
      let skippedOverwriteCount = 0;

      for (const item of validation.validRows) {
        if (item.isOverwrite && !confirmOverwrite) {
          skippedOverwriteCount += 1;
          continue;
        }
        await db
          .update(users)
          .set({ sectionId: item.targetSectionId })
          .where(eq(users.id, item.studentId));
        assignedCount += 1;
      }

      await writeAcademicAudit({
        actor,
        action: 'BULK_ASSIGN_SECTION_CSV',
        entityType: 'section',
        summary: `CSV section assignment: ${assignedCount} assigned, ${skippedOverwriteCount} overwrites skipped, ${validation.rowErrors.length} error row(s).`,
      });

      res.json({
        assignedCount,
        skippedOverwriteCount,
        errorCount: validation.rowErrors.length,
        rowErrors: validation.rowErrors,
      });
    } catch (err) {
      console.error('Bulk section CSV apply error:', err);
      res.status(500).json({ error: 'Unable to apply CSV section assignments.' });
    }
  }
);

export default router;

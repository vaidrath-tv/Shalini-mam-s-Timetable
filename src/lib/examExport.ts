import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import writeXlsxFile, { type SheetData } from 'write-excel-file/browser';
import type {
  ExamBlockSummaryItem,
  ExamScheduleItem,
  ExamSeatAllocationRoom,
  ExamSeatSlipItem,
} from '../types';

function safeSlug(text: string): string {
  return String(text || 'exam')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

export function exportSeatingPlanPdf(
  exam: Pick<
    ExamScheduleItem,
    'title' | 'testLabel' | 'examType' | 'examDate' | 'session' | 'startTime' | 'endTime' | 'departmentCode' | 'semester' | 'instructions'
  >,
  allocations: ExamSeatAllocationRoom[],
  blockSummary: ExamBlockSummaryItem[]
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  // Navy header band
  doc.setFillColor(15, 41, 74);
  doc.rect(0, 0, 210, 26, 'F');
  doc.setFillColor(200, 138, 30);
  doc.rect(0, 26, 210, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text('VIDYAVARDHAKA COLLEGE OF ENGINEERING, MYSURU', 14, 11);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text('VVCE SmartCampus · Official Examination Seating Plan', 14, 18);

  // Exam details
  doc.setTextColor(15, 41, 74);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text(exam.title || `${exam.testLabel} (${exam.examType})`, 14, 36);

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  const metaLine = [
    `Type: ${exam.examType}`,
    exam.departmentCode ? `Dept: ${exam.departmentCode}` : '',
    exam.semester ? `Semester: ${exam.semester}` : '',
    `Date: ${exam.examDate}`,
    `Session: ${exam.session} (${exam.startTime} - ${exam.endTime})`,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(metaLine, 14, 42);

  let yPos = 49;

  // Overall Block Summary
  if (blockSummary.length > 0) {
    doc.setTextColor(15, 41, 74);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.text('Block Allocation Summary', 14, yPos);
    yPos += 2;

    autoTable(doc, {
      startY: yPos,
      head: [['Block / Building', 'Room Range', 'Rooms Used', 'Total Seats Allocated']],
      body: blockSummary.map((b) => [b.building, b.roomRange, String(b.roomCount), String(b.totalSeats)]),
      headStyles: { fillColor: [15, 41, 74], textColor: 255, fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5, textColor: [30, 41, 59] },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      margin: { left: 14, right: 14 },
    });
    yPos = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? yPos + 20) + 8;
  }

  // Room-wise Seating & PRN Ranges
  doc.setTextColor(15, 41, 74);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text('Room-Wise Seating & PRN Range Plan', 14, yPos);
  yPos += 2;

  autoTable(doc, {
    startY: yPos,
    head: [['Block', 'Floor', 'Room', 'Seats Used', 'PRN Range (From - To)', 'Sections', 'Invigilator']],
    body: allocations.map((sa) => [
      sa.building,
      sa.floor || '—',
      sa.roomNumber,
      `${sa.allocatedSeats} / ${sa.capacity}`,
      sa.prnFrom && sa.prnTo ? `${sa.prnFrom} to ${sa.prnTo}` : '—',
      (sa.sections || []).join(', '),
      sa.invigilatorName || 'TBA',
    ]),
    headStyles: { fillColor: [15, 41, 74], textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8, textColor: [30, 41, 59] },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    margin: { left: 14, right: 14 },
  });

  if (exam.instructions?.trim()) {
    const finalY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 180) + 8;
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 41, 74);
    doc.text('Exam Instructions:', 14, finalY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    const wrapped = doc.splitTextToSize(exam.instructions.trim(), 182);
    doc.text(wrapped, 14, finalY + 5);
  }

  doc.save(`vvce_seating_plan_${safeSlug(exam.testLabel)}_${exam.examDate}.pdf`);
}

/**
 * Large-format printable Notice-Board Room Allotment Chart (landscape A4)
 * Shows Block, Floor, Room, PRN Range, Student Count, Sections — designed for campus notice boards.
 */
export function exportNoticeBoardChartPdf(
  exam: Pick<
    ExamScheduleItem,
    'title' | 'testLabel' | 'examType' | 'examDate' | 'session' | 'startTime' | 'endTime' | 'departmentCode' | 'semester'
  >,
  allocations: ExamSeatAllocationRoom[],
  blockSummary: ExamBlockSummaryItem[]
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  // Banner
  doc.setFillColor(15, 41, 74);
  doc.rect(0, 0, 297, 28, 'F');
  doc.setFillColor(200, 138, 30);
  doc.rect(0, 28, 297, 2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('VIDYAVARDHAKA COLLEGE OF ENGINEERING, MYSURU', 148.5, 11, { align: 'center' });
  doc.setFontSize(11);
  doc.text('EXAMINATION ROOM ALLOTMENT NOTICE BOARD CHART', 148.5, 19, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const sub = [
    exam.title || `${exam.examType} — ${exam.testLabel}`,
    exam.departmentCode ? `Dept: ${exam.departmentCode}` : '',
    exam.semester ? `Sem ${exam.semester}` : '',
    `Date: ${exam.examDate}`,
    `${exam.session} (${exam.startTime} – ${exam.endTime})`,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(sub, 148.5, 25, { align: 'center' });

  let yPos = 36;
  if (blockSummary.length > 0) {
    doc.setTextColor(15, 41, 74);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    const summaryText = blockSummary
      .map((b) => `${b.building}: ${b.roomRange} (${b.totalSeats} students)`)
      .join('   •   ');
    doc.text(summaryText, 14, yPos);
    yPos += 6;
  }

  autoTable(doc, {
    startY: yPos,
    head: [['S.No', 'Block / Building', 'Floor', 'Room No.', 'PRN / USN Range (From – To)', 'Students', 'Sections', 'Note']],
    body: allocations.map((sa, idx) => [
      String(idx + 1),
      sa.building,
      sa.floor || '—',
      sa.roomNumber,
      sa.prnFrom && sa.prnTo ? `${sa.prnFrom}  –  ${sa.prnTo}` : '—',
      String(sa.allocatedSeats),
      (sa.sections || []).join(', ') || '—',
      sa.outsidePreferredBlock ? 'Overflow Block' : '',
    ]),
    headStyles: { fillColor: [15, 41, 74], textColor: 255, fontSize: 10, fontStyle: 'bold' },
    bodyStyles: { fontSize: 10, textColor: [15, 23, 42], cellPadding: 3 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 14, halign: 'center' },
      3: { fontStyle: 'bold', halign: 'center' },
      5: { fontStyle: 'bold', halign: 'center' },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 170) + 12;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    'Candidates must occupy their allotted seats at least 15 minutes before the commencement of examination with valid VVCE ID Card.',
    14,
    Math.min(198, finalY)
  );
  doc.setFont('helvetica', 'bold');
  doc.text('Chief Superintendent / Controller of Examinations', 283, Math.min(198, finalY), { align: 'right' });

  doc.save(`vvce_notice_board_chart_${safeSlug(exam.testLabel)}_${exam.examDate}.pdf`);
}

/**
 * Room-Wise Printable Seating & Signature Lists (one dedicated A4 page per exam room)
 * Used by invigilators inside each exam room.
 */
export function exportRoomWiseSeatingListsPdf(
  exam: Pick<
    ExamScheduleItem,
    'title' | 'testLabel' | 'examType' | 'examDate' | 'session' | 'startTime' | 'endTime' | 'departmentCode' | 'semester'
  >,
  allocations: ExamSeatAllocationRoom[],
  slips: ExamSeatSlipItem[]
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const slipsByRoomKey = new Map<string, ExamSeatSlipItem[]>();
  for (const s of slips) {
    const key = s.roomId ? `id:${s.roomId}` : `rm:${s.building}:${s.roomNumber}`;
    const arr = slipsByRoomKey.get(key) || [];
    arr.push(s);
    slipsByRoomKey.set(key, arr);
  }

  const roomsToPrint =
    allocations.length > 0
      ? allocations
      : [...slipsByRoomKey.entries()].map(([, list]) => ({
          roomId: list[0]?.roomId || 0,
          roomNumber: list[0]?.roomNumber || 'TBA',
          building: list[0]?.building || 'Academic Block',
          floor: list[0]?.floor,
          capacity: list.length,
          allocatedSeats: list.length,
          sections: [],
          invigilatorName: list[0]?.invigilatorName || 'TBA',
          prnFrom: list[0]?.prn || null,
          prnTo: list[list.length - 1]?.prn || null,
        }));

  roomsToPrint.forEach((alloc, pageIdx) => {
    if (pageIdx > 0) doc.addPage();

    const keyById = `id:${alloc.roomId}`;
    const keyByName = `rm:${alloc.building}:${alloc.roomNumber}`;
    const roomSlips = (slipsByRoomKey.get(keyById) || slipsByRoomKey.get(keyByName) || []).sort(
      (a, b) => a.seatIndex - b.seatIndex
    );

    // Header bar
    doc.setFillColor(15, 41, 74);
    doc.rect(0, 0, 210, 24, 'F');
    doc.setFillColor(200, 138, 30);
    doc.rect(0, 24, 210, 1.5, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('VIDYAVARDHAKA COLLEGE OF ENGINEERING, MYSURU', 14, 10);
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'normal');
    doc.text(`Room-Wise Examination Seating Sheet  ·  ${alloc.building}${alloc.floor ? ` (${alloc.floor})` : ''}  ·  Room ${alloc.roomNumber}`, 14, 17.5);

    doc.setTextColor(15, 41, 74);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(exam.title || `${exam.examType} — ${exam.testLabel}`, 14, 33);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      `Date: ${exam.examDate}   |   Session: ${exam.session} (${exam.startTime}–${exam.endTime})   |   Candidates: ${roomSlips.length || alloc.allocatedSeats}`,
      14,
      39
    );
    doc.text(
      `Block: ${alloc.building}   |   Floor: ${alloc.floor || '—'}   |   Room: ${alloc.roomNumber}   |   Invigilator: ${alloc.invigilatorName || 'TBA'}`,
      14,
      44.5
    );

    autoTable(doc, {
      startY: 49,
      head: [['Seat #', 'PRN / USN', 'Student Name', 'Section', 'Booklet No.', 'Candidate Signature']],
      body:
        roomSlips.length > 0
          ? roomSlips.map((s) => [s.seatNumber, s.prn, s.studentName, s.sectionName || '—', '', ''])
          : [['—', alloc.prnFrom && alloc.prnTo ? `${alloc.prnFrom} – ${alloc.prnTo}` : '—', 'Roster pending', (alloc.sections || []).join(', '), '', '']],
      headStyles: { fillColor: [15, 41, 74], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8, textColor: [15, 23, 42], minCellHeight: 6.5 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { cellWidth: 20, fontStyle: 'bold' },
        1: { cellWidth: 32, fontStyle: 'bold' },
        4: { cellWidth: 26 },
        5: { cellWidth: 34 },
      },
      margin: { left: 14, right: 14 },
    });

    const finalY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 240) + 10;
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    doc.text('Total Present: _________     Total Absent: _________', 14, Math.min(282, finalY));
    doc.text('Invigilator Signature: _______________________', 196, Math.min(282, finalY), { align: 'right' });
  });

  doc.save(`vvce_room_seating_lists_${safeSlug(exam.testLabel)}_${exam.examDate}.pdf`);
}

export function exportSeatSlipsPdf(
  exam: Pick<
    ExamScheduleItem,
    'title' | 'testLabel' | 'examType' | 'examDate' | 'session' | 'startTime' | 'endTime' | 'subjectCode' | 'subjectName' | 'instructions'
  >,
  slips: ExamSeatSlipItem[],
  fileSuffix = 'seat_slips'
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const cardsPerPage = 3;
  const cardHeight = 82;
  const marginX = 14;
  const cardWidth = 182;

  slips.forEach((slip, idx) => {
    const posInPage = idx % cardsPerPage;
    if (idx > 0 && posInPage === 0) {
      doc.addPage();
    }
    const topY = 12 + posInPage * (cardHeight + 8);

    // Outer card border
    doc.setDrawColor(15, 41, 74);
    doc.setLineWidth(0.5);
    doc.roundedRect(marginX, topY, cardWidth, cardHeight, 3, 3, 'S');

    // Navy card header
    doc.setFillColor(15, 41, 74);
    doc.rect(marginX, topY, cardWidth, 14, 'F');
    doc.setFillColor(200, 138, 30);
    doc.rect(marginX, topY + 14, cardWidth, 1.2, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('VVCE MYSURU · EXAMINATION SEAT SLIP', marginX + 4, topY + 6.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`${exam.examType} · ${exam.testLabel}`, marginX + 4, topY + 11.5);

    // Seat badge on right
    doc.setFillColor(200, 138, 30);
    doc.roundedRect(marginX + cardWidth - 46, topY + 3, 42, 8.5, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(`SEAT: ${slip.seatNumber}`, marginX + cardWidth - 43, topY + 8.5);

    // Card body
    const bodyY = topY + 21;
    const leftCol = marginX + 5;
    const rightCol = marginX + 96;

    const drawField = (x: number, y: number, label: string, value: string, boldVal = true) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(label, x, y);
      doc.setFont('helvetica', boldVal ? 'bold' : 'normal');
      doc.setFontSize(9);
      doc.setTextColor(15, 23, 42);
      doc.text(String(value || '—').slice(0, 46), x, y + 4.5);
    };

    const subjectLabel =
      slip.subjectCode || exam.subjectCode
        ? `${slip.subjectCode || exam.subjectCode} — ${slip.subjectName || exam.subjectName || exam.title}`
        : exam.title;

    const locationText = [
      slip.building,
      slip.floor ? slip.floor : null,
      `Room ${slip.roomNumber}`,
    ]
      .filter(Boolean)
      .join(' · ');

    drawField(leftCol, bodyY, 'STUDENT NAME', slip.studentName);
    drawField(rightCol, bodyY, 'PRN / USN', slip.prn);

    drawField(leftCol, bodyY + 13, 'SUBJECT', subjectLabel);
    drawField(rightCol, bodyY + 13, 'DATE & SESSION', `${exam.examDate} · ${exam.session}`);

    drawField(leftCol, bodyY + 26, 'TIME', `${exam.startTime} – ${exam.endTime}`);
    drawField(rightCol, bodyY + 26, 'BLOCK, FLOOR & ROOM', locationText);

    drawField(leftCol, bodyY + 39, 'SECTION', slip.sectionName || '—', false);
    drawField(rightCol, bodyY + 39, 'INVIGILATOR', slip.invigilatorName || 'TBA', false);

    // Footer instruction bar
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX + 4, topY + cardHeight - 10, marginX + cardWidth - 4, topY + cardHeight - 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    const instrText =
      exam.instructions?.trim() ||
      'Report 15 minutes before exam start time with your VVCE Student ID card. Electronic gadgets are strictly prohibited.';
    doc.text(`Instructions: ${instrText.slice(0, 115)}`, marginX + 5, topY + cardHeight - 4.5);
  });

  doc.save(`vvce_${safeSlug(exam.testLabel)}_${exam.examDate}_${fileSuffix}.pdf`);
}

export async function exportSeatingPlanAndSlipsExcel(
  exam: Pick<
    ExamScheduleItem,
    'title' | 'testLabel' | 'examType' | 'examDate' | 'session' | 'startTime' | 'endTime' | 'subjectCode' | 'subjectName'
  >,
  allocations: ExamSeatAllocationRoom[],
  blockSummary: ExamBlockSummaryItem[],
  slips: ExamSeatSlipItem[]
) {
  const summarySheet: SheetData = [
    [
      { value: 'Exam', fontWeight: 'bold' as const },
      { value: 'Date', fontWeight: 'bold' as const },
      { value: 'Session & Time', fontWeight: 'bold' as const },
      { value: 'Block / Building', fontWeight: 'bold' as const },
      { value: 'Room Range', fontWeight: 'bold' as const },
      { value: 'Rooms Used', fontWeight: 'bold' as const },
      { value: 'Total Seats Allocated', fontWeight: 'bold' as const },
    ],
    ...blockSummary.map((b) => [
      { type: String, value: exam.title },
      { type: String, value: exam.examDate },
      { type: String, value: `${exam.session} (${exam.startTime}-${exam.endTime})` },
      { type: String, value: b.building },
      { type: String, value: b.roomRange },
      { type: Number, value: Number(b.roomCount) },
      { type: Number, value: Number(b.totalSeats) },
    ]),
  ];

  const seatingSheet: SheetData = [
    [
      { value: 'Block / Building', fontWeight: 'bold' as const },
      { value: 'Floor', fontWeight: 'bold' as const },
      { value: 'Room', fontWeight: 'bold' as const },
      { value: 'Seats Used', fontWeight: 'bold' as const },
      { value: 'Exam Seat Cap', fontWeight: 'bold' as const },
      { value: 'PRN From', fontWeight: 'bold' as const },
      { value: 'PRN To', fontWeight: 'bold' as const },
      { value: 'Sections', fontWeight: 'bold' as const },
      { value: 'Invigilator', fontWeight: 'bold' as const },
    ],
    ...allocations.map((sa) => [
      { type: String, value: sa.building },
      { type: String, value: sa.floor || '—' },
      { type: String, value: sa.roomNumber },
      { type: Number, value: Number(sa.allocatedSeats) },
      { type: Number, value: Number(sa.capacity) },
      { type: String, value: sa.prnFrom || '—' },
      { type: String, value: sa.prnTo || '—' },
      { type: String, value: (sa.sections || []).join(', ') },
      { type: String, value: sa.invigilatorName || 'TBA' },
    ]),
  ];

  const slipsSheet: SheetData = [
    [
      { value: 'PRN / USN', fontWeight: 'bold' as const },
      { value: 'Student Name', fontWeight: 'bold' as const },
      { value: 'Section', fontWeight: 'bold' as const },
      { value: 'Subject', fontWeight: 'bold' as const },
      { value: 'Date', fontWeight: 'bold' as const },
      { value: 'Session', fontWeight: 'bold' as const },
      { value: 'Time', fontWeight: 'bold' as const },
      { value: 'Block', fontWeight: 'bold' as const },
      { value: 'Floor', fontWeight: 'bold' as const },
      { value: 'Room', fontWeight: 'bold' as const },
      { value: 'Seat Number', fontWeight: 'bold' as const },
      { value: 'Invigilator', fontWeight: 'bold' as const },
    ],
    ...slips.map((s) => [
      { type: String, value: s.prn },
      { type: String, value: s.studentName },
      { type: String, value: s.sectionName || '' },
      { type: String, value: `${s.subjectCode || exam.subjectCode || ''} ${s.subjectName || exam.subjectName || exam.title}`.trim() },
      { type: String, value: exam.examDate },
      { type: String, value: exam.session },
      { type: String, value: `${exam.startTime}-${exam.endTime}` },
      { type: String, value: s.building },
      { type: String, value: s.floor || '—' },
      { type: String, value: s.roomNumber },
      { type: String, value: s.seatNumber },
      { type: String, value: s.invigilatorName || 'TBA' },
    ]),
  ];

  await writeXlsxFile([
    { data: summarySheet, sheet: 'Block Summary' },
    { data: seatingSheet, sheet: 'Room Seating Plan' },
    { data: slipsSheet, sheet: 'Student Seat Slips' },
  ]).toFile(`vvce_exam_seating_${safeSlug(exam.testLabel)}_${exam.examDate}.xlsx`);
}

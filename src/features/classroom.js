/* ===========================================================================
 * GOOGLE CLASSROOM LINKS
 * ---------------------------------------------------------------------------
 * Per course-section Classroom URL storage and its editor modal.
 * ======================================================================== */

function getClassroomLink(courseCode, section) {
  if (!courseData) return '';
  const key = courseCode + '__' + section;
  if (courseData.classroomLinks && courseData.classroomLinks[key]) {
    const raw = courseData.classroomLinks[key];
    return (typeof sanitizeHttpUrl === 'function') ? sanitizeHttpUrl(raw) : raw;
  }
  return '';
}

function setClassroomLink(courseCode, section, url) {
  if (!courseData) return;
  if (!courseData.classroomLinks) courseData.classroomLinks = {};
  const key = courseCode + '__' + section;
  const trimmed = (url || '').trim();
  const cleanUrl = (typeof sanitizeHttpUrl === 'function') ? sanitizeHttpUrl(trimmed) : trimmed;
  if (cleanUrl) {
    courseData.classroomLinks[key] = cleanUrl;
  } else {
    delete courseData.classroomLinks[key];
  }
  saveAppState();
}

function openClassroomModal(courseCode, section) {
  document.getElementById('classroom-modal-course').value = courseCode;
  document.getElementById('classroom-modal-section').value = section;
  
  const currentLink = getClassroomLink(courseCode, section);
  document.getElementById('classroom-modal-url').value = currentLink;

  const sub = courseData.subjects ? courseData.subjects.find(s => s.code === courseCode) : null;
  const subTitle = sub ? sub.title : courseCode;
  const subtitleEl = document.getElementById('classroom-modal-subtitle');
  if (subtitleEl) {
    subtitleEl.innerText = `${courseCode} (${section}) • ${subTitle}`;
  }

  const removeBtn = document.getElementById('classroom-modal-remove-btn');
  if (removeBtn) {
    removeBtn.style.display = currentLink ? 'inline-block' : 'none';
  }

  document.getElementById('google-classroom-modal').classList.remove('hidden');
}

function closeClassroomModal() {
  document.getElementById('google-classroom-modal').classList.add('hidden');
}

function saveClassroomLink(e) {
  if (e) e.preventDefault();
  const courseCode = document.getElementById('classroom-modal-course').value;
  const section = document.getElementById('classroom-modal-section').value;
  let url = document.getElementById('classroom-modal-url').value.trim();

  if (url && !/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }

  const wasManageModalOpen = !document.getElementById('manage-courses-modal')?.classList.contains('hidden');
  setClassroomLink(courseCode, section, url);
  closeClassroomModal();
  renderMatrixTable();
  if (typeof renderWeeklyTimetable === 'function') renderWeeklyTimetable();
  if (typeof filterStudentTable === 'function') filterStudentTable();
  if (typeof renderGradebook === 'function') renderGradebook();
  if (wasManageModalOpen) openManageCoursesModal();
  showToast(url ? `Google Classroom link saved for ${courseCode} ${section}!` : `Classroom link removed for ${courseCode} ${section}.`);
}

function removeClassroomLink() {
  const courseCode = document.getElementById('classroom-modal-course').value;
  const section = document.getElementById('classroom-modal-section').value;
  const wasManageModalOpen = !document.getElementById('manage-courses-modal')?.classList.contains('hidden');
  setClassroomLink(courseCode, section, '');
  closeClassroomModal();
  renderMatrixTable();
  if (typeof renderWeeklyTimetable === 'function') renderWeeklyTimetable();
  if (typeof filterStudentTable === 'function') filterStudentTable();
  if (typeof renderGradebook === 'function') renderGradebook();
  if (wasManageModalOpen) openManageCoursesModal();
  showToast(`Classroom link removed for ${courseCode} ${section}.`);
}

function testClassroomLink() {
  let url = document.getElementById('classroom-modal-url').value.trim();
  if (!url) {
    showToast("Please enter a URL first.", "⚠️");
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/* ===========================================================================
 * GOOGLE CLASSROOM & CSV GRADEBOOK SCORES EXTRACTION & IMPORT
 * ---------------------------------------------------------------------------
 * Parses single-assignment exports, all-grades exports, and Google Forms quiz
 * CSVs, auto-matches students by Email, ID, or Name, and maps activities to
 * Gradebook sub-activities with a faculty preview and confirmation modal.
 * ======================================================================== */

let pendingClassroomScoresImport = null;

function normalizeActivityTitle(title) {
  if (!title) return '';
  return String(title)
    .replace(/\s*[\(\[]\s*\d+\s*(?:pts|points)?\s*[\)\]]/gi, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Matches a student ID from the roster against a ZipGrade ID.
 * Handles cases where ZipGrade strips leading zeros from the last 4 digits (e.g. 0257 -> 257).
 */
function matchZipGradeId(studentId, zipgradeId) {
  if (!studentId || zipgradeId === undefined || zipgradeId === null) return false;
  const sRaw = String(studentId).trim();
  const zipRaw = String(zipgradeId).trim();
  if (!zipRaw) return false;

  const zipDigits = zipRaw.replace(/\D/g, '');
  const sDigits = sRaw.replace(/\D/g, '');
  if (!zipDigits || !sDigits) return false;

  const zipNum = parseInt(zipDigits, 10);
  const zipPadded4 = zipDigits.padStart(4, '0');

  // 1. Direct equality of digits
  if (zipDigits === sDigits) return true;

  // 2. Check last 4 digits of student ID
  const sLast4 = sDigits.length >= 4 ? sDigits.slice(-4) : sDigits.padStart(4, '0');
  if (sLast4 === zipPadded4) return true;
  if (!isNaN(zipNum) && parseInt(sLast4, 10) === zipNum) return true;

  // 3. Suffix checks
  if (sDigits.endsWith(zipPadded4)) return true;
  if (sRaw.endsWith('-' + zipPadded4) || sRaw.endsWith('-' + zipDigits)) return true;

  return false;
}

function parseGoogleClassroomCSVContent(content, fileName = '') {
  if (!content || typeof content !== 'string') {
    throw new Error('CSV file content is empty or unreadable.');
  }

  const rawLines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (rawLines.length < 2) {
    throw new Error('The CSV file has no data rows to import.');
  }

  // Parse header line
  const headerParts = parseCSVLine(rawLines[0]);
  const headers = headerParts.map(h => (h || '').trim());
  const lowerHeaders = headers.map(h => h.toLowerCase());

  // -------------------------------------------------------------
  // ZIPGRADE EXAM EXPORT DETECTION
  // -------------------------------------------------------------
  const isZipGrade = lowerHeaders.some(h => h.includes('zipgrade') || h === 'zipgradeid') ||
    (lowerHeaders.includes('quizname') && lowerHeaders.includes('earnedpts'));

  if (isZipGrade) {
    const zipIdCol = lowerHeaders.findIndex(h => h.includes('zipgrade') || h === 'zipgradeid');
    const externalIdCol = lowerHeaders.findIndex(h => h.includes('externalid') || h === 'external id');
    const earnedPtsCol = lowerHeaders.findIndex(h => h === 'earnedpts' || h === 'earned points' || h.includes('earned'));
    const possiblePtsCol = lowerHeaders.findIndex(h => h === 'possiblepts' || h === 'possible points' || h.includes('possible'));
    const quizNameCol = lowerHeaders.findIndex(h => h === 'quizname' || h === 'quiz name');
    const firstCol = lowerHeaders.findIndex(h => h.includes('first name') || h === 'firstname');
    const lastCol = lowerHeaders.findIndex(h => h.includes('last name') || h === 'lastname');

    if (zipIdCol === -1 && externalIdCol === -1) {
      throw new Error('Could not find ZipGradeID or ExternalID column in this ZipGrade CSV.');
    }
    if (earnedPtsCol === -1) {
      throw new Error('Could not find EarnedPts (score) column in this ZipGrade CSV.');
    }

    const firstDataParts = parseCSVLine(rawLines[1]);
    let quizTitle = quizNameCol !== -1 ? (firstDataParts[quizNameCol] || '').trim() : '';
    if (!quizTitle) {
      quizTitle = fileName.replace(/export\.csv$/i, '').replace(/\.csv$/i, '').replace(/[-_]/g, ' ').trim();
    }
    let maxPoints = possiblePtsCol !== -1 ? parseFloat(firstDataParts[possiblePtsCol]) : null;
    if (isNaN(maxPoints) || !maxPoints) maxPoints = 30;

    const scoreColumns = [{
      colIdx: earnedPtsCol,
      originalHeader: quizTitle || 'EarnedPts',
      cleanName: quizTitle || 'Exam Score',
      maxPoints: maxPoints
    }];

    const parsedRows = [];
    for (let r = 1; r < rawLines.length; r++) {
      const parts = parseCSVLine(rawLines[r]);
      const zipgradeId = zipIdCol !== -1 ? (parts[zipIdCol] || '').trim() : '';
      const extId = externalIdCol !== -1 ? (parts[externalIdCol] || '').trim() : '';
      const first = firstCol !== -1 ? (parts[firstCol] || '').trim() : '';
      const last = lastCol !== -1 ? (parts[lastCol] || '').trim() : '';
      const rawEarned = (parts[earnedPtsCol] || '').trim();

      if (!zipgradeId && !extId && !last && !first) continue;

      const scores = {};
      const numEarned = parseFloat(rawEarned);
      if (!isNaN(numEarned)) {
        scores[earnedPtsCol] = numEarned;
      }

      parsedRows.push({
        zipgradeId,
        id: extId || zipgradeId,
        email: '',
        last,
        first,
        name: (first || last) ? `${first} ${last}`.trim() : '',
        scores,
        rawRowIndex: r
      });
    }

    return {
      headers,
      scoreColumns,
      format: 'zipgrade',
      formatLabel: 'ZipGrade Exam Export',
      parsedRows
    };
  }

  // Find identifier columns for standard / Classroom CSVs
  const emailCol = lowerHeaders.findIndex(h => h.includes('email') || h === 'username' || h === 'e-mail');
  const idCol = lowerHeaders.findIndex(h => h.includes('student id') || h === 'id' || h.includes('id number') || h.includes('student no'));
  const lastCol = lowerHeaders.findIndex(h => h.includes('last name') || h.includes('surname') || h.includes('family name'));
  const firstCol = lowerHeaders.findIndex(h => h.includes('first name') || h.includes('given name'));
  const nameCol = lowerHeaders.findIndex(h => h === 'name' || h === 'student' || h === 'full name' || h.includes('student name'));

  if (emailCol === -1 && idCol === -1 && lastCol === -1 && nameCol === -1) {
    throw new Error("Could not find any student identifier column (Email Address, Student ID, or Name) in this CSV.");
  }

  // Detect metadata rows (Points Possible / Class Average) in rows 1..3
  let startRowIdx = 1;
  const pointsPossibleMap = {};
  for (let r = 1; r < Math.min(4, rawLines.length); r++) {
    const parts = parseCSVLine(rawLines[r]);
    const firstCell = (parts[0] || '').trim().toLowerCase();
    const emailCell = emailCol !== -1 ? (parts[emailCol] || '').trim().toLowerCase() : '';
    
    if (firstCell.includes('points possible') || firstCell.includes('max points') || emailCell.includes('points possible')) {
      parts.forEach((val, cIdx) => {
        const num = parseFloat(val);
        if (!isNaN(num) && num > 0) pointsPossibleMap[cIdx] = num;
      });
      startRowIdx = Math.max(startRowIdx, r + 1);
    } else if (firstCell.includes('average') || firstCell.includes('class average') || emailCell.includes('average')) {
      startRowIdx = Math.max(startRowIdx, r + 1);
    }
  }

  // Dedicated Max Points column in single assignment CSV
  const maxPointsCol = lowerHeaders.findIndex(h => h === 'max points' || h === 'points possible');

  // Identify candidate score columns
  const scoreColumns = [];
  headers.forEach((h, colIdx) => {
    if (colIdx === emailCol || colIdx === idCol || colIdx === lastCol || colIdx === firstCol || colIdx === nameCol) return;
    const lh = h.toLowerCase();
    if (
      lh.includes('status') ||
      lh.includes('state') ||
      lh.includes('timestamp') ||
      lh.includes('comment') ||
      lh.includes('feedback') ||
      lh === 'section' ||
      lh === 'class'
    ) return;
    if (colIdx === maxPointsCol) return;

    let maxPoints = pointsPossibleMap[colIdx] || null;
    const headerMatch = h.match(/[\(\[]\s*(\d+)\s*(?:pts|points)?\s*[\)\]]/i);
    if (headerMatch) {
      maxPoints = parseFloat(headerMatch[1]);
    }

    scoreColumns.push({
      colIdx,
      originalHeader: h,
      cleanName: h.replace(/[\(\[].*?[\)\]]/g, '').trim(),
      maxPoints: maxPoints
    });
  });

  if (scoreColumns.length === 0) {
    throw new Error('No score or grade columns found in this CSV.');
  }

  // If single assignment and maxPointsCol exists, check rows for max points
  if (scoreColumns.length === 1 && maxPointsCol !== -1 && !scoreColumns[0].maxPoints) {
    for (let r = startRowIdx; r < rawLines.length; r++) {
      const parts = parseCSVLine(rawLines[r]);
      const mpVal = parseFloat(parts[maxPointsCol]);
      if (!isNaN(mpVal) && mpVal > 0) {
        scoreColumns[0].maxPoints = mpVal;
        break;
      }
    }
  }

  // Detect CSV format
  let format = 'standard-csv';
  let formatLabel = 'Spreadsheet Class Record';
  const isSingleClassroom = (emailCol !== -1 && (lowerHeaders.some(h => h.includes('submission status')) || lowerHeaders.includes('grade')));
  const isAllClassroom = (emailCol !== -1 && Object.keys(pointsPossibleMap).length > 0) || (emailCol !== -1 && lastCol !== -1 && scoreColumns.length > 1);
  const isGoogleForms = lowerHeaders.includes('timestamp') && lowerHeaders.includes('score');

  if (isGoogleForms) {
    format = 'google-forms';
    formatLabel = 'Google Forms Quiz Responses';
  } else if (isSingleClassroom) {
    format = 'google-classroom-single';
    formatLabel = 'Google Classroom (Single Assignment)';
  } else if (isAllClassroom) {
    format = 'google-classroom-all';
    formatLabel = 'Google Classroom (All Grades Export)';
  }

  // Parse student records
  const parsedRows = [];
  for (let r = startRowIdx; r < rawLines.length; r++) {
    const parts = parseCSVLine(rawLines[r]);
    const email = emailCol !== -1 ? (parts[emailCol] || '').trim().toLowerCase() : '';
    const id = idCol !== -1 ? (parts[idCol] || '').trim().toLowerCase() : '';
    const last = lastCol !== -1 ? (parts[lastCol] || '').trim() : '';
    const first = firstCol !== -1 ? (parts[firstCol] || '').trim() : '';
    const name = nameCol !== -1 ? (parts[nameCol] || '').trim() : '';

    if (!email && !id && !last && !name) continue;
    if (email === 'email address' || id === 'student id' || last === 'last name') continue;

    const scores = {};
    scoreColumns.forEach(sc => {
      const rawVal = (parts[sc.colIdx] || '').trim();
      if (!rawVal) return;
      const lowerVal = rawVal.toLowerCase();
      if (lowerVal === 'missing' || lowerVal === 'assigned' || lowerVal === 'excused' || lowerVal === '—' || lowerVal === '-') {
        return;
      }
      if (rawVal.includes('/')) {
        const slashParts = rawVal.split('/');
        const earned = parseFloat(slashParts[0]);
        const possible = parseFloat(slashParts[1]);
        if (!isNaN(earned)) {
          scores[sc.colIdx] = earned;
          if (!sc.maxPoints && !isNaN(possible) && possible > 0) {
            sc.maxPoints = possible;
          }
        }
      } else {
        const num = parseFloat(rawVal);
        if (!isNaN(num)) {
          scores[sc.colIdx] = num;
        }
      }
    });

    parsedRows.push({
      email,
      id,
      last,
      first,
      name,
      scores,
      rawRowIndex: r
    });
  }

  return {
    headers,
    scoreColumns,
    format,
    formatLabel,
    parsedRows
  };
}

function matchStudentsWithRoster(parsedRows, targetSection) {
  const sectionStudents = studentRoster.filter(s => !targetSection || s.section === targetSection);
  const matched = [];
  const unmatched = [];

  parsedRows.forEach(row => {
    let student = null;

    // 0. Match by ZipGradeID (last 4 digits of student ID, handling missing leading zeroes like 0257 -> 257)
    if (row.zipgradeId !== undefined && row.zipgradeId !== null && String(row.zipgradeId).trim() !== '') {
      student = sectionStudents.find(s => matchZipGradeId(s.id, row.zipgradeId));
    }

    // 1. Match by Email in target section
    if (!student && row.email) {
      student = sectionStudents.find(s => s.email && s.email.trim().toLowerCase() === row.email);
    }

    // 2. Match by Student ID in target section
    if (!student && row.id) {
      student = sectionStudents.find(s => s.id && s.id.trim().toLowerCase() === row.id);
    }

    // 3. Match by Name in target section
    if (!student) {
      if (row.last && row.first) {
        student = sectionStudents.find(s =>
          s.last && s.first &&
          s.last.trim().toLowerCase() === row.last.toLowerCase() &&
          s.first.trim().toLowerCase() === row.first.toLowerCase()
        );
      } else if (row.name) {
        const normName = row.name.toLowerCase().replace(/,/g, ' ');
        student = sectionStudents.find(s => {
          if (!s.last || !s.first) return false;
          return normName.includes(s.last.toLowerCase()) && normName.includes(s.first.toLowerCase());
        });
      }
    }

    // 4. Fallback: match across whole roster if not in target section
    let otherSectionNote = '';
    if (!student) {
      let anyStudent = null;
      if (row.zipgradeId !== undefined && row.zipgradeId !== null && String(row.zipgradeId).trim() !== '') {
        anyStudent = studentRoster.find(s => matchZipGradeId(s.id, row.zipgradeId));
      }
      if (!anyStudent && row.email) {
        anyStudent = studentRoster.find(s => s.email && s.email.trim().toLowerCase() === row.email);
      }
      if (!anyStudent && row.id) {
        anyStudent = studentRoster.find(s => s.id && s.id.trim().toLowerCase() === row.id);
      }
      if (!anyStudent && row.last && row.first) {
        anyStudent = studentRoster.find(s =>
          s.last && s.first &&
          s.last.trim().toLowerCase() === row.last.toLowerCase() &&
          s.first.trim().toLowerCase() === row.first.toLowerCase()
        );
      }
      if (anyStudent) {
        student = anyStudent;
        otherSectionNote = `(enrolled in ${anyStudent.section})`;
      }
    }

    if (student) {
      matched.push({
        student,
        row,
        scores: row.scores,
        otherSectionNote
      });
    } else {
      unmatched.push(row);
    }
  });

  return {
    matched,
    unmatched,
    totalSectionStudents: sectionStudents.length
  };
}

function autoMatchSubActivities(scoreColumns, targetSection, fileName = '') {
  const config = getGradingConfig(targetSection);
  const subActivities = [];
  (config.categories || []).forEach(cat => {
    (cat.subActivities || []).forEach(sub => {
      subActivities.push({
        id: sub.id,
        name: sub.name,
        catName: cat.name,
        catId: cat.id,
        maxScore: sub.maxScore || 100
      });
    });
  });

  const matchedSubIds = new Set();

  scoreColumns.forEach(sc => {
    let bestSubId = '';
    const normHeader = normalizeActivityTitle(sc.cleanName || sc.originalHeader);
    const normFile = normalizeActivityTitle(fileName);

    // 1. Exact normalized name match
    for (const sub of subActivities) {
      if (matchedSubIds.has(sub.id)) continue;
      const normSub = normalizeActivityTitle(sub.name);
      const normCatSub = normalizeActivityTitle(sub.catName + ' ' + sub.name);
      if (normHeader === normSub || normHeader === normCatSub) {
        bestSubId = sub.id;
        break;
      }
    }

    // 2. Generic "grade" or "score" column: match against filename
    if (!bestSubId && (normHeader === 'grade' || normHeader === 'score' || normHeader === 'total') && scoreColumns.length === 1) {
      for (const sub of subActivities) {
        if (matchedSubIds.has(sub.id)) continue;
        const normSub = normalizeActivityTitle(sub.name);
        if (normFile.includes(normSub)) {
          bestSubId = sub.id;
          break;
        }
      }
    }

    // 3. Substring / contains match
    if (!bestSubId) {
      for (const sub of subActivities) {
        if (matchedSubIds.has(sub.id)) continue;
        const normSub = normalizeActivityTitle(sub.name);
        if (normHeader.includes(normSub) || (normSub.length > 3 && normSub.includes(normHeader))) {
          bestSubId = sub.id;
          break;
        }
      }
    }

    // 4. Keyword heuristic (quiz, exam, midterm, prelim, final, lab, act)
    if (!bestSubId) {
      const keywords = ['quiz', 'exam', 'midterm', 'prelim', 'final', 'lab', 'act', 'project'];
      for (const kw of keywords) {
        if (normHeader.includes(kw) || (sc.originalHeader.toLowerCase().includes(kw))) {
          for (const sub of subActivities) {
            if (matchedSubIds.has(sub.id)) continue;
            if (sub.name.toLowerCase().includes(kw) || sub.catName.toLowerCase().includes(kw)) {
              bestSubId = sub.id;
              break;
            }
          }
          if (bestSubId) break;
        }
      }
    }

    // 5. If not matched, derive suggested new activity from filename (e.g. "Quiz 3" from "Quiz_3_Geotechnical_Engineering.csv")
    let newSubActivity = null;
    const cleanFileName = fileName.replace(/\.csv$/i, '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
    const numberMatch = cleanFileName.match(/\b(quiz|exam|lab|act|activity|problem set)\s*#?\s*(\d+)/i);
    let targetCatId = '';
    let suggestedTitle = '';

    if (numberMatch) {
      const typeStr = numberMatch[1].toLowerCase();
      const numStr = numberMatch[2];
      if (typeStr.startsWith('quiz')) {
        targetCatId = 'cat_quiz';
        suggestedTitle = `Quiz #${numStr}`;
      } else if (typeStr.startsWith('lab') || typeStr.startsWith('act')) {
        targetCatId = 'cat_lab';
        suggestedTitle = `Act #${numStr}`;
      } else if (typeStr.startsWith('exam')) {
        targetCatId = 'cat_p1';
        suggestedTitle = `Exam #${numStr}`;
      }
    } else if (cleanFileName && cleanFileName.toLowerCase() !== 'grades') {
      suggestedTitle = cleanFileName;
      if (cleanFileName.toLowerCase().includes('quiz')) targetCatId = 'cat_quiz';
      else if (cleanFileName.toLowerCase().includes('lab') || cleanFileName.toLowerCase().includes('act')) targetCatId = 'cat_lab';
      else if (cleanFileName.toLowerCase().includes('prelim') || cleanFileName.toLowerCase().includes('midterm')) targetCatId = 'cat_p1';
      else if (cleanFileName.toLowerCase().includes('final')) targetCatId = 'cat_fin';
    }

    if (targetCatId && suggestedTitle) {
      const catObj = (config.categories || []).find(c => c.id === targetCatId) || (config.categories || [])[0];
      if (catObj) {
        newSubActivity = {
          value: `__NEW__${catObj.id}__${suggestedTitle}`,
          name: suggestedTitle,
          catId: catObj.id,
          catName: catObj.name
        };
      }
    }

    sc.newSubActivity = newSubActivity;

    if (!bestSubId && newSubActivity) {
      bestSubId = newSubActivity.value;
    }

    if (bestSubId) {
      matchedSubIds.add(bestSubId);
      sc.matchedSubId = bestSubId;
    } else {
      sc.matchedSubId = '';
    }
  });

  return subActivities;
}

function processScoresCSVFile(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const content = e.target.result;
      const parsedData = parseGoogleClassroomCSVContent(content, file.name);

      const secSelect = document.getElementById('gradebook-section-select');
      const rawSection = secSelect ? secSelect.value : '';
      const scopeInfo = (typeof getGradebookScopeInfo === 'function' && rawSection) ? getGradebookScopeInfo(rawSection) : null;
      const targetSection = (scopeInfo && scopeInfo.isSubject) ? (scopeInfo.sections[0] || '') : rawSection;

      const matchResult = matchStudentsWithRoster(parsedData.parsedRows, targetSection);
      const subActivities = autoMatchSubActivities(parsedData.scoreColumns, targetSection, file.name);

      pendingClassroomScoresImport = {
        fileName: file.name,
        fileSize: file.size,
        parsedData,
        targetSection,
        subActivities,
        matchResult
      };

      openClassroomScoresImportModal(pendingClassroomScoresImport);
    } catch (err) {
      console.error(err);
      showToast(err.message || 'Error parsing score CSV.', '⚠️');
    }
  };
  reader.readAsText(file);
}

function openClassroomScoresImportModal(importData) {
  if (!importData) return;

  const modal = document.getElementById('classroom-scores-modal');
  if (!modal) return;

  const fileNameEl = document.getElementById('classroom-scores-file-name');
  if (fileNameEl) fileNameEl.innerText = importData.fileName;

  const formatBadgeEl = document.getElementById('classroom-scores-format-badge');
  if (formatBadgeEl) formatBadgeEl.innerText = importData.parsedData.formatLabel;

  // Populate Section Dropdown
  const sectionSelect = document.getElementById('classroom-scores-target-section-select');
  if (sectionSelect) {
    const allSections = [];
    (courseData.subjects || []).forEach(sub => {
      (sub.sections || []).forEach(sec => {
        allSections.push(sub.code + ' - ' + sec);
      });
    });

    sectionSelect.innerHTML = allSections.map(secKey => {
      const isSelected = secKey === importData.targetSection;
      return `<option value="${escapeHtml(secKey)}" ${isSelected ? 'selected' : ''}>Section: ${escapeHtml(secKey)}</option>`;
    }).join('');
  }

  renderClassroomImportSummaryUI();
  modal.classList.remove('hidden');
}

function renderClassroomImportSummaryUI() {
  if (!pendingClassroomScoresImport) return;
  const { matchResult, targetSection, subActivities, parsedData } = pendingClassroomScoresImport;

  const summaryEl = document.getElementById('classroom-scores-match-summary');
  if (summaryEl) {
    const matchedCount = matchResult.matched.length;
    const totalSec = matchResult.totalSectionStudents;
    const unmatchedCount = matchResult.unmatched.length;
    summaryEl.innerHTML = `
      <span class="font-bold">${matchedCount}</span> of <span class="font-bold">${totalSec}</span> students enrolled in <strong>${escapeHtml(targetSection)}</strong> matched.
      ${unmatchedCount > 0 ? `<span class="opacity-80">(${unmatchedCount} rows in CSV could not be matched)</span>` : ''}
    `;
  }

  const countBadge = document.getElementById('classroom-scores-student-count');
  if (countBadge) countBadge.innerText = String(matchResult.matched.length);

  // Student Preview List
  const previewList = document.getElementById('classroom-scores-student-preview-list');
  if (previewList) {
    let html = '';
    matchResult.matched.forEach(({ student, row, scores, otherSectionNote }) => {
      const scoreVals = Object.keys(scores).map(cIdx => scores[cIdx]).join(', ');
      const idLabel = student.id || student.email || '';
      const zipLabel = (row && row.zipgradeId) ? ` • ZipGrade ID: ${row.zipgradeId}` : '';
      html += `
        <div class="flex items-center justify-between py-1 border-b border-slate-200/50 dark:border-slate-800/50 text-[11px]">
          <span class="truncate max-w-[240px]">
            <strong>${escapeHtml(student.last)}, ${escapeHtml(student.first)}</strong>
            <span class="text-slate-400 text-[10px]">(${escapeHtml(idLabel)}${escapeHtml(zipLabel)})</span>
            ${otherSectionNote ? `<span class="text-amber-600 text-[9px] font-semibold">${escapeHtml(otherSectionNote)}</span>` : ''}
          </span>
          <span class="font-mono text-emerald-700 dark:text-emerald-400 font-bold shrink-0">
            Scores: [${escapeHtml(scoreVals || '—')}]
          </span>
        </div>
      `;
    });

    if (matchResult.unmatched.length > 0) {
      html += `<div class="pt-1.5 font-bold text-amber-700 dark:text-amber-400 text-[10px] uppercase">Unmatched Rows in CSV:</div>`;
      matchResult.unmatched.slice(0, 10).forEach(row => {
        const rowLabel = (row && row.zipgradeId)
          ? `ZipGrade ID: ${row.zipgradeId}`
          : (row.email || row.name || (row.last + ', ' + row.first) || 'Row ' + row.rawRowIndex);
        html += `
          <div class="flex items-center justify-between text-slate-400 text-[10px] italic py-0.5">
            <span class="truncate max-w-[240px]">${escapeHtml(rowLabel)}</span>
            <span>(not found in roster)</span>
          </div>
        `;
      });
      if (matchResult.unmatched.length > 10) {
        html += `<div class="text-[9px] text-slate-400 italic">...and ${matchResult.unmatched.length - 10} more unmatched</div>`;
      }
    }
    previewList.innerHTML = html || '<div class="text-slate-400 italic py-2 text-center">No students matched.</div>';
  }

  // Populate Activity Mapping Rows
  const mappingBody = document.getElementById('classroom-scores-mapping-body');
  if (mappingBody) {
    let rowsHtml = '';
    parsedData.scoreColumns.forEach((col) => {
      const samples = [];
      for (const m of matchResult.matched) {
        if (m.scores && m.scores[col.colIdx] !== undefined) {
          samples.push(m.scores[col.colIdx]);
          if (samples.length >= 3) break;
        }
      }
      const sampleText = samples.length > 0 ? samples.join(', ') + (col.maxPoints ? ` / ${col.maxPoints}` : '') : '—';

      const grouped = {};
      subActivities.forEach(sub => {
        if (!grouped[sub.catName]) grouped[sub.catName] = [];
        grouped[sub.catName].push(sub);
      });

      let optionsHtml = `<option value="">— Skip This Column (Do Not Import) —</option>`;

      if (col.newSubActivity) {
        const isNewSelected = col.matchedSubId === col.newSubActivity.value;
        optionsHtml += `<optgroup label="✨ Create New Sub-Activity">`;
        optionsHtml += `<option value="${escapeHtml(col.newSubActivity.value)}" ${isNewSelected ? 'selected' : ''}>` +
          `+ Create & Map to "${escapeHtml(col.newSubActivity.name)}" in ${escapeHtml(col.newSubActivity.catName)}` +
          `</option>`;
        optionsHtml += `</optgroup>`;
      }

      Object.keys(grouped).forEach(catName => {
        optionsHtml += `<optgroup label="Existing in ${escapeHtml(catName)}">`;
        grouped[catName].forEach(sub => {
          const isSelected = sub.id === col.matchedSubId;
          optionsHtml += `<option value="${escapeHtml(sub.id)}" ${isSelected ? 'selected' : ''}>${escapeHtml(sub.name)} (Max: ${sub.maxScore})</option>`;
        });
        optionsHtml += `</optgroup>`;
      });

      rowsHtml += `
        <tr class="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
          <td class="p-2.5">
            <div class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(col.cleanName || col.originalHeader)}</div>
            ${col.maxPoints ? `<div class="text-[10px] text-slate-500 font-mono">Classroom Points: ${col.maxPoints}</div>` : ''}
          </td>
          <td class="p-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
            ${escapeHtml(sampleText)}
          </td>
          <td class="p-2.5">
            <select data-col-idx="${col.colIdx}" class="classroom-col-map-select w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500">
              ${optionsHtml}
            </select>
          </td>
        </tr>
      `;
    });
    mappingBody.innerHTML = rowsHtml;
  }
}

function onClassroomTargetSectionChange(newSection) {
  if (!pendingClassroomScoresImport) return;
  pendingClassroomScoresImport.targetSection = newSection;
  pendingClassroomScoresImport.matchResult = matchStudentsWithRoster(pendingClassroomScoresImport.parsedData.parsedRows, newSection);
  pendingClassroomScoresImport.subActivities = autoMatchSubActivities(pendingClassroomScoresImport.parsedData.scoreColumns, newSection, pendingClassroomScoresImport.fileName);
  renderClassroomImportSummaryUI();
}

function closeClassroomScoresModal() {
  const modal = document.getElementById('classroom-scores-modal');
  if (modal) modal.classList.add('hidden');
  pendingClassroomScoresImport = null;
}

function confirmClassroomScoresImport() {
  if (!pendingClassroomScoresImport) {
    showToast('No import data available.', '⚠️');
    return;
  }

  const { matchResult, targetSection, parsedData } = pendingClassroomScoresImport;
  const selects = document.querySelectorAll('.classroom-col-map-select');
  const colMappings = {};
  let mappedCount = 0;

  if (!courseData.gradingConfigs) courseData.gradingConfigs = {};
  if (!courseData.gradingConfigs[targetSection]) {
    courseData.gradingConfigs[targetSection] = JSON.parse(JSON.stringify(getGradingConfig(targetSection)));
  }
  const sectionConfig = courseData.gradingConfigs[targetSection];

  selects.forEach(sel => {
    const colIdx = parseInt(sel.dataset.colIdx, 10);
    const subIdVal = sel.value;
    if (subIdVal) {
      if (subIdVal.startsWith('__NEW__')) {
        const parts = subIdVal.split('__');
        const catId = parts[2];
        const newName = parts[3] || 'New Activity';

        let cat = sectionConfig.categories.find(c => c.id === catId);
        if (!cat && sectionConfig.categories.length > 0) cat = sectionConfig.categories[0];
        if (cat) {
          if (!cat.subActivities) cat.subActivities = [];
          const newSubId = 'sub_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
          const colObj = parsedData.scoreColumns.find(c => c.colIdx === colIdx);
          const maxPoints = (colObj && colObj.maxPoints) ? colObj.maxPoints : 50;
          cat.subActivities.push({
            id: newSubId,
            name: newName,
            maxScore: maxPoints,
            weight: 0
          });
          autoBalanceSubActivities(cat);
          colMappings[colIdx] = newSubId;
          mappedCount++;
        }
      } else {
        colMappings[colIdx] = subIdVal;
        mappedCount++;
      }
    }
  });

  if (mappedCount === 0) {
    showToast('Please map at least one column to a Gradebook activity.', '⚠️');
    return;
  }

  let updatedCount = 0;

  matchResult.matched.forEach(({ student, scores }) => {
    ensureStudentScores(student, sectionConfig);
    let hasUpdated = false;

    Object.keys(colMappings).forEach(cIdx => {
      const subId = colMappings[cIdx];
      const val = scores[cIdx];
      if (val !== undefined && val !== null && !isNaN(val)) {
        student.scores[subId] = val;
        hasUpdated = true;
      }
    });

    if (hasUpdated) {
      updatedCount++;
    }
  });

  saveAppState(false);
  Render.after('grades');
  closeClassroomScoresModal();
  showToast(`Successfully imported scores for ${updatedCount} students into ${targetSection}!`, '✓');
}

function triggerGradebookImportScores() {
  const fileInput = document.getElementById('gradebook-direct-import-file');
  if (fileInput) {
    fileInput.value = '';
    fileInput.click();
  }
}

function initGradebookDragAndDrop() {
  const container = document.getElementById('tab-content-gradebook');
  if (!container) return;

  container.addEventListener('dragover', (e) => {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      container.classList.add('gradebook-drop-active');
    }
  });

  container.addEventListener('dragleave', (e) => {
    container.classList.remove('gradebook-drop-active');
  });

  container.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      container.classList.remove('gradebook-drop-active');
      const file = e.dataTransfer.files[0];
      if (file && file.name.toLowerCase().endsWith('.csv')) {
        processScoresCSVFile(file);
      } else {
        showToast('Please drop a CSV file exported from Google Classroom or ZipGrade.', '⚠️');
      }
    }
  });
}

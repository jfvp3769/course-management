/* ===========================================================================
 * STUDENT 360° PROFILE & CONSULTATION DRAWER
 * ---------------------------------------------------------------------------
 * Comprehensive student inspection drawer providing deep category breakdown,
 * section average comparisons, interactive "What-If" grade forecasting,
 * target grade solvers, and timestamped faculty consultation notes.
 * ======================================================================== */

let currentProfileStudentId = null;
let activeProfileTab = 'overview'; // 'overview' | 'whatif' | 'notes'
let whatIfSimulatedScores = {};
let whatIfSimulatedSubScores = {};

const NOTES_STORAGE_KEY = 'FACULTY_STUDENT_NOTES';

function getStoredStudentNotes() {
  try {
    const raw = localStorage.getItem(NOTES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function saveStoredStudentNotes(notesObj) {
  try {
    localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notesObj));
  } catch (err) {
    console.error('Failed to save student notes:', err);
  }
}

function getNotesForStudent(studentId) {
  const allNotes = getStoredStudentNotes();
  return Array.isArray(allNotes[studentId]) ? allNotes[studentId] : [];
}

function openStudentProfile(studentIdOrEvent, target, data) {
  let studentId = null;
  if (typeof studentIdOrEvent === 'string') {
    studentId = studentIdOrEvent;
  } else if (data && data.studentId) {
    studentId = data.studentId;
  } else if (target && target.dataset && target.dataset.studentId) {
    studentId = target.dataset.studentId;
  }

  if (!studentId && currentProfileStudentId) {
    studentId = currentProfileStudentId;
  }

  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const student = roster.find(s => s.id === studentId);
  if (!student) {
    showToast(`Student record for ID "${studentId}" not found.`, '⚠️');
    return;
  }

  currentProfileStudentId = student.id;
  whatIfSimulatedScores = {};
  whatIfSimulatedSubScores = {};

  const drawer = document.getElementById('student-profile-drawer');
  if (!drawer) return;

  renderStudentProfileContent();
  drawer.classList.remove('hidden');
}

function closeStudentProfile() {
  const drawer = document.getElementById('student-profile-drawer');
  if (drawer) drawer.classList.add('hidden');
}

function switchStudentProfileTab(e, target, data) {
  const tabName = (typeof e === 'string') ? e : (data ? data.tab : 'overview');
  activeProfileTab = tabName;
  renderStudentProfileContent();
}

function navigateStudentProfile(e, target, data) {
  const delta = (typeof e === 'number') ? e : parseInt(data.delta, 10);
  if (!currentProfileStudentId || isNaN(delta)) return;

  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const current = roster.find(s => s.id === currentProfileStudentId);
  if (!current) return;

  // Filter students in the same section
  const sectionStudents = roster.filter(s => s.section === current.section);
  const currentIdx = sectionStudents.findIndex(s => s.id === currentProfileStudentId);
  if (currentIdx === -1) return;

  let newIdx = currentIdx + delta;
  if (newIdx < 0) newIdx = sectionStudents.length - 1;
  if (newIdx >= sectionStudents.length) newIdx = 0;

  currentProfileStudentId = sectionStudents[newIdx].id;
  whatIfSimulatedScores = {};
  whatIfSimulatedSubScores = {};
  renderStudentProfileContent();
}

function renderStudentProfileContent() {
  const container = document.getElementById('student-profile-drawer-content');
  if (!container || !currentProfileStudentId) return;

  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const student = roster.find(s => s.id === currentProfileStudentId);
  if (!student) return;

  const sectionKey = student.section;
  const config = (typeof getGradingConfig === 'function') ? getGradingConfig(sectionKey) : DEFAULT_GRADING_CONFIG;
  const gradeResult = (typeof calculateStudentGrade === 'function')
    ? calculateStudentGrade(student, config, sectionKey)
    : { total: 0, categoryTotals: {}, msu: { grade: '—', status: 'Pending', class: '' } };

  // Calculate Section Benchmarks (Class Average overall & per category)
  const sectionRoster = roster.filter(s => s.section === sectionKey);
  let sectionTotalSum = 0;
  const sectionCatSums = {};
  config.categories.forEach(c => { sectionCatSums[c.id] = 0; });

  sectionRoster.forEach(s => {
    const res = (typeof calculateStudentGrade === 'function')
      ? calculateStudentGrade(s, config, sectionKey)
      : { total: 0, categoryTotals: {} };
    sectionTotalSum += (parseFloat(res.total) || 0);
    config.categories.forEach(c => {
      sectionCatSums[c.id] += (parseFloat(res.categoryTotals[c.id]) || 0);
    });
  });

  const sectionAvgTotal = sectionRoster.length > 0 ? (sectionTotalSum / sectionRoster.length) : 0;
  const sectionCatAvgs = {};
  config.categories.forEach(c => {
    sectionCatAvgs[c.id] = sectionRoster.length > 0 ? (sectionCatSums[c.id] / sectionRoster.length) : 0;
  });

  // Calculate Section Rank
  const sortedSection = [...sectionRoster].map(s => {
    const res = (typeof calculateStudentGrade === 'function')
      ? calculateStudentGrade(s, config, sectionKey)
      : { total: 0 };
    return { id: s.id, total: parseFloat(res.total) || 0 };
  }).sort((a, b) => b.total - a.total);

  const studentRank = sortedSection.findIndex(s => s.id === student.id) + 1;
  const totalInSec = sectionRoster.length;

  // Student Standing Status Details
  const numericGrade = parseFloat(gradeResult.msu.grade);
  const isAtRisk = (!isNaN(numericGrade) && numericGrade > 3.00) || gradeResult.msu.grade === '5.00' || gradeResult.msu.grade === 'INC';
  const statusColor = isAtRisk
    ? 'text-rose-700 bg-rose-50 dark:bg-rose-950/60 dark:text-rose-300 border-rose-300 dark:border-rose-800'
    : 'text-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800';

  const notesList = getNotesForStudent(student.id);

  container.innerHTML = `
    <!-- Top Executive Header & Profile Card -->
    <div class="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 shrink-0">
      <div class="flex items-start justify-between gap-3">
        
        <!-- Left: Avatar & Identity -->
        <div class="flex items-start gap-3.5 min-w-0">
          <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 to-msu-maroon text-white font-black text-lg flex items-center justify-center shrink-0 shadow-md select-none border-2 border-white dark:border-slate-800">
            ${escapeHtml((student.first || 'S').charAt(0))}${escapeHtml((student.last || 'T').charAt(0))}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight leading-tight truncate">
                ${escapeHtml(student.last)}, ${escapeHtml(student.first)}
              </h2>
              <span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                ${escapeHtml(student.id)}
              </span>
            </div>
            <div class="flex items-center gap-2 flex-wrap mt-1 text-xs">
              <span class="font-bold text-slate-600 dark:text-slate-400">
                ${escapeHtml(student.section || 'Unassigned')}
              </span>
              <span class="text-slate-300 dark:text-slate-600">•</span>
              <a href="mailto:${escapeHtml(student.email)}" class="text-blue-600 dark:text-blue-400 hover:underline font-mono text-[11px] flex items-center gap-1">
                <span>${escapeHtml(student.email || 'no-email@university.edu')}</span>
                <span class="text-[9px]">↗</span>
              </a>
            </div>
          </div>
        </div>

        <!-- Right: Actions & Student Navigator -->
        <div class="flex items-center gap-1.5 shrink-0">
          <div class="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-0.5 shadow-2xs mr-1">
            <button type="button" data-action="navigateStudentProfile" data-delta="-1" class="px-2 py-1 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded transition cursor-pointer" title="Previous student in section">
              ▲ Prev
            </button>
            <span class="text-slate-300 dark:text-slate-600">|</span>
            <button type="button" data-action="navigateStudentProfile" data-delta="1" class="px-2 py-1 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded transition cursor-pointer" title="Next student in section">
              ▼ Next
            </button>
          </div>
          <button type="button" data-action="closeStudentProfile" class="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center transition cursor-pointer" title="Close Profile (Esc)">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>

      </div>

      <!-- Standing KPI Cards Banner -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3.5 pt-3.5 border-t border-slate-200/80 dark:border-slate-800">
        <div class="p-2.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/80 shadow-2xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">Weighted Score</div>
          <div id="student-kpi-weighted-score" class="text-base font-black font-mono text-slate-900 dark:text-slate-100 mt-0.5">
            ${(parseFloat(gradeResult.total) || 0).toFixed(2)}%
          </div>
          <div id="student-kpi-weighted-sub" class="text-[10px] font-semibold text-slate-500 mt-0.5">
            Class Avg: ${sectionAvgTotal.toFixed(1)}%
          </div>
        </div>

        <div class="p-2.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/80 shadow-2xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">Official Grade</div>
          <div id="student-kpi-official-grade" class="text-base font-black font-mono text-slate-900 dark:text-slate-100 mt-0.5 flex items-center gap-1.5">
            <span>${gradeResult.msu.grade}</span>
            <span class="text-[10px] px-1.5 py-0.2 rounded font-bold border ${statusColor}">
              ${escapeHtml(gradeResult.msu.status || 'Active')}
            </span>
          </div>
          <div id="student-kpi-official-sub" class="text-[10px] font-semibold ${isAtRisk ? 'text-rose-600 font-bold' : 'text-emerald-600'} mt-0.5">
            ${isAtRisk ? 'Academic Warning' : 'Good Standing'}
          </div>
        </div>

        <div class="p-2.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/80 shadow-2xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">Section Rank</div>
          <div class="text-base font-black font-mono text-slate-900 dark:text-slate-100 mt-0.5">
            #${studentRank} <span class="text-xs font-semibold text-slate-400 font-sans">of ${totalInSec}</span>
          </div>
          <div class="text-[10px] font-semibold text-slate-500 mt-0.5">
            Top ${Math.round((studentRank / Math.max(1, totalInSec)) * 100)}% of cohort
          </div>
        </div>

        <div class="p-2.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/80 shadow-2xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">Consultation Log</div>
          <div class="text-base font-black font-mono text-slate-900 dark:text-slate-100 mt-0.5 flex items-center gap-1.5">
            <span>${notesList.length}</span>
            <span class="text-xs font-normal text-slate-400">Notes</span>
          </div>
          <div class="text-[10px] font-semibold text-blue-600 dark:text-blue-400 mt-0.5">
            ${notesList.length > 0 ? `Last: ${notesList[notesList.length - 1].date}` : 'No notes logged'}
          </div>
        </div>
      </div>

      <!-- Navigation Tabs Strip -->
      <div class="flex items-center gap-1 mt-4 bg-slate-200/70 dark:bg-slate-800/80 p-1 rounded-xl">
        <button type="button" data-action="switchStudentProfileTab" data-tab="overview" class="flex-1 py-1.5 text-xs font-bold rounded-lg transition text-center cursor-pointer ${activeProfileTab === 'overview' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'}">
          📊 Performance Breakdown
        </button>
        <button type="button" data-action="switchStudentProfileTab" data-tab="whatif" class="flex-1 py-1.5 text-xs font-bold rounded-lg transition text-center cursor-pointer ${activeProfileTab === 'whatif' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'}">
          🔮 "What-If" Calculator
        </button>
        <button type="button" data-action="switchStudentProfileTab" data-tab="notes" class="flex-1 py-1.5 text-xs font-bold rounded-lg transition text-center cursor-pointer ${activeProfileTab === 'notes' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'}">
          📝 Advising Log (${notesList.length})
        </button>
      </div>

    </div>

    <!-- Scrollable Drawer Body -->
    <div class="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
      ${renderActiveTabBody(student, config, gradeResult, sectionAvgTotal, sectionCatAvgs, notesList)}
    </div>
  `;
}

function renderActiveTabBody(student, config, gradeResult, sectionAvgTotal, sectionCatAvgs, notesList) {
  if (activeProfileTab === 'whatif') {
    return renderWhatIfCalculatorTab(student, config, gradeResult);
  } else if (activeProfileTab === 'notes') {
    return renderAdvisingNotesTab(student, notesList);
  }
  return renderOverviewBreakdownTab(student, config, gradeResult, sectionAvgTotal, sectionCatAvgs);
}

// ================= TAB 1: OVERVIEW & CATEGORY BREAKDOWN =================
function renderOverviewBreakdownTab(student, config, gradeResult, sectionAvgTotal, sectionCatAvgs) {
  return `
    <!-- Category Score Breakdown vs Section Average -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <span>📈</span>
          <span>Category Mastery vs. Class Average</span>
        </h3>
        <span class="text-[11px] text-slate-500 font-medium">Weighted Total: ${(parseFloat(gradeResult.total) || 0).toFixed(2)}%</span>
      </div>

      <div class="space-y-3">
        ${config.categories.map(cat => {
          const studentScore = parseFloat(gradeResult.categoryTotals[cat.id]) || 0;
          const classAvg = parseFloat(sectionCatAvgs[cat.id]) || 0;
          const diff = Math.round((studentScore - classAvg) * 10) / 10;
          const diffSign = diff > 0 ? `+${diff}%` : `${diff}%`;
          const diffColor = diff >= 0 ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200' : 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 border-rose-200';

          return `
            <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 shadow-2xs space-y-2">
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-2">
                  <span class="font-extrabold text-slate-900 dark:text-slate-100">${escapeHtml(cat.name)}</span>
                  <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    Weight: ${cat.weight}%
                  </span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="font-mono font-black text-slate-900 dark:text-slate-100">${studentScore.toFixed(1)}%</span>
                  <span class="text-[10px] font-bold px-1.5 py-0.5 rounded border ${diffColor}">
                    ${diffSign} vs Avg
                  </span>
                </div>
              </div>

              <!-- Double Progress Bar: Student vs Class Average -->
              <div class="space-y-1">
                <div class="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2.5 overflow-hidden border border-slate-200/80 dark:border-slate-700/80">
                  <div class="h-full rounded-full bg-indigo-600 dark:bg-indigo-500 transition-all duration-300" style="width: ${Math.min(100, Math.max(0, studentScore))}%"></div>
                </div>
                <div class="flex items-center justify-between text-[10px] text-slate-400">
                  <span>0%</span>
                  <span>Class Average: <strong class="text-slate-600 dark:text-slate-300 font-mono">${classAvg.toFixed(1)}%</strong></span>
                  <span>100%</span>
                </div>
              </div>

              <!-- Sub-activities Pills -->
              ${(cat.subActivities && cat.subActivities.length > 0) ? `
                <div class="pt-2 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  ${cat.subActivities.map(sub => {
                    const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
                    const val = (typeof getStudentScore === 'function') ? getStudentScore(student, sub.id, cat.id, maxScore) : 0;
                    const numVal = parseFloat(val);
                    const pct = maxScore > 0 ? Math.round((numVal / maxScore) * 100) : 0;
                    const isOver = !isNaN(numVal) && numVal > maxScore;
                    return `
                      <div class="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/60 text-[11px] flex items-center justify-between gap-1">
                        <span class="font-semibold text-slate-700 dark:text-slate-300 truncate" title="${escapeHtml(sub.name)}">${escapeHtml(sub.name)}</span>
                        <span class="font-mono font-bold shrink-0 ${isOver ? 'text-rose-600 font-black' : (pct >= 75 ? 'text-emerald-700 dark:text-emerald-400' : (pct >= 50 ? 'text-amber-600' : 'text-slate-500'))}">
                          ${val}/${maxScore}
                        </span>
                      </div>
                    `;
                  }).join('')}
                </div>
              ` : `
                <div class="text-[11px] text-slate-400 italic">No sub-activities configured under this category.</div>
              `}
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

// ================= TAB 2: "WHAT-IF" GRADE FORECAST & SOLVER =================
function renderWhatIfCalculatorTab(student, config, currentGradeResult) {
  // Prime simulated scores from current student performance if not set yet
  config.categories.forEach(cat => {
    const actualVal = parseFloat(currentGradeResult.categoryTotals[cat.id]) || 0;
    if (whatIfSimulatedScores[cat.id] === undefined) {
      whatIfSimulatedScores[cat.id] = actualVal;
    }
    if (cat.subActivities && cat.subActivities.length > 0) {
      cat.subActivities.forEach(sub => {
        const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
        const actualSub = (typeof getStudentScore === 'function')
          ? getStudentScore(student, sub.id, cat.id, maxScore)
          : 0;
        if (whatIfSimulatedSubScores[sub.id] === undefined) {
          whatIfSimulatedSubScores[sub.id] = actualSub;
        }
      });
    }
  });

  // Compute hypothetical weighted grade based on whatIfSimulatedScores
  let simWeightedPercent = 0;
  config.categories.forEach(cat => {
    const catWeight = parseFloat(cat.weight) || 0;
    const catPercent = (whatIfSimulatedScores[cat.id] !== undefined)
      ? parseFloat(whatIfSimulatedScores[cat.id]) || 0
      : (parseFloat(currentGradeResult.categoryTotals[cat.id]) || 0);
    simWeightedPercent += (catPercent * (catWeight / 100));
  });

  simWeightedPercent = Math.round(simWeightedPercent * 100) / 100;
  const simGradeObj = (typeof getInstitutionalGrade === 'function')
    ? getInstitutionalGrade(simWeightedPercent, null, student.section)
    : { grade: '—', status: 'Passed', class: '' };

  // Calculate target grade solver for 3.00 (Passing) and 2.00
  const passRequirementText = solveRequiredScoreForTarget(student, config, currentGradeResult, 75.0, '3.00 Passing');
  const honorsRequirementText = solveRequiredScoreForTarget(student, config, currentGradeResult, 87.0, '2.00 Good');
  const actualTotal = parseFloat(currentGradeResult.total) || 0;
  const totalDiff = Math.round((simWeightedPercent - actualTotal) * 100) / 100;
  const diffSign = totalDiff >= 0 ? `+${totalDiff.toFixed(2)}%` : `${totalDiff.toFixed(2)}%`;

  return `
    <div class="space-y-4">
      
      <!-- Interactive Forecast Result Banner (Sticky Pinned Cockpit) -->
      <div id="whatif-outcome-banner" class="sticky -top-4 sm:-top-5 z-20 -mx-4 sm:-mx-5 px-4 sm:px-5 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-indigo-200 dark:border-indigo-800/80 shadow-md space-y-1.5 transition-all">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-sm">🔮</span>
            <span class="text-xs font-black uppercase text-indigo-950 dark:text-indigo-200 tracking-wider truncate">
              Simulated Term Outcome
            </span>
            <span class="text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
              Live
            </span>
          </div>
          <button type="button" data-action="resetWhatIfSimulation" class="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-100 hover:underline cursor-pointer shrink-0">
            ↺ Reset to Actual Scores
          </button>
        </div>

        <div class="flex items-center justify-between gap-3 pt-0.5">
          <div class="flex items-baseline gap-2.5 flex-wrap">
            <div id="whatif-sim-percent" class="text-2xl sm:text-3xl font-black font-mono text-indigo-950 dark:text-indigo-100 tracking-tight leading-none">
              ${simWeightedPercent.toFixed(2)}%
            </div>
            <div id="whatif-sim-diff" class="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
              Actual: ${actualTotal.toFixed(2)}% (${diffSign})
            </div>
          </div>
          <div class="text-right shrink-0">
            <span id="whatif-sim-badge" class="inline-block px-3 py-1 rounded-lg text-xs sm:text-sm font-black font-mono border shadow-2xs ${simGradeObj.class}">
              Grade: ${simGradeObj.grade} (${simGradeObj.status})
            </span>
          </div>
        </div>
      </div>

      <!-- Target Grade Solver Advice Cards (Collapsible) -->
      <details class="group p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 shadow-2xs space-y-2" open>
        <summary class="text-xs font-extrabold text-slate-800 dark:text-slate-200 flex items-center justify-between cursor-pointer select-none">
          <span class="flex items-center gap-1.5">
            <span>🎯</span>
            <span>Target Score Advisory for Consultation</span>
          </span>
          <span class="text-[10px] text-slate-400 font-normal">Click to toggle</span>
        </summary>
        <div class="space-y-1.5 text-xs pt-1.5 border-t border-slate-200/60 dark:border-slate-800/60">
          <div id="whatif-advisory-pass" class="p-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700/80">
            ${passRequirementText}
          </div>
          <div id="whatif-advisory-honors" class="p-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700/80">
            ${honorsRequirementText}
          </div>
        </div>
      </details>

      <!-- Simulation Sliders Per Category & Granular Sub-Activities -->
      <div class="space-y-3">
        <div class="flex items-center justify-between text-xs">
          <span class="font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300">
            Adjust Hypothetical Category Scores:
          </span>
          <span class="text-[11px] text-slate-400">Smooth dragging &amp; live feedback</span>
        </div>

        <div class="space-y-3">
          ${config.categories.map(cat => {
            const actualVal = parseFloat(currentGradeResult.categoryTotals[cat.id]) || 0;
            const currentSimVal = (whatIfSimulatedScores[cat.id] !== undefined)
              ? parseFloat(whatIfSimulatedScores[cat.id])
              : actualVal;
            const hasSub = cat.subActivities && cat.subActivities.length > 0;

            return `
              <div id="whatif-cat-card-${cat.id}" class="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 shadow-2xs space-y-2.5">
                
                <!-- Category Title, Actual Score, Simulated Pill & Number Input -->
                <div class="flex items-center justify-between text-xs gap-2">
                  <div class="min-w-0">
                    <span class="font-extrabold text-slate-900 dark:text-slate-100">${escapeHtml(cat.name)}</span>
                    <span class="font-bold text-slate-400 ml-1">(${cat.weight}%)</span>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-[10px] text-slate-400 font-mono hidden sm:inline">Actual: ${actualVal.toFixed(1)}%</span>
                    <span id="whatif-cat-sim-pill-${cat.id}" class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/80" title="Simulated category score">
                      Sim: ${currentSimVal.toFixed(1)}%
                    </span>
                    <div class="flex items-center gap-1">
                      <input type="number" min="0" max="100" step="1"
                        id="whatif-cat-input-${cat.id}"
                        data-cat-id="${cat.id}"
                        value="${currentSimVal}"
                        data-action-input="updateWhatIfScoreInput"
                        data-action-change="updateWhatIfScoreInput"
                        class="w-16 p-1 text-center font-mono font-bold text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:ring-1 focus:ring-indigo-500">
                      <span class="text-xs font-bold text-slate-500">%</span>
                    </div>
                  </div>
                </div>

                <!-- Category Range Slider (Enhanced Ergonomics) -->
                <div class="py-1">
                  <input type="range" min="0" max="100" step="1"
                    id="whatif-cat-slider-${cat.id}"
                    data-cat-id="${cat.id}"
                    value="${currentSimVal}"
                    data-action-input="updateWhatIfScoreSlider"
                    class="whatif-range-slider">
                </div>

                <!-- Quick Category Presets -->
                <div class="flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
                  <span class="font-medium">Category Presets:</span>
                  <div class="flex items-center gap-1">
                    <button type="button" data-action="setWhatIfCategoryPreset" data-cat-id="${cat.id}" data-percent="0" class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold cursor-pointer transition">0%</button>
                    <button type="button" data-action="setWhatIfCategoryPreset" data-cat-id="${cat.id}" data-percent="75" class="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 font-semibold border border-indigo-200/60 dark:border-indigo-800/60 cursor-pointer transition">75% (Pass)</button>
                    <button type="button" data-action="setWhatIfCategoryPreset" data-cat-id="${cat.id}" data-percent="100" class="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 font-semibold border border-emerald-200/60 dark:border-emerald-800/60 cursor-pointer transition">100% (Max)</button>
                  </div>
                </div>

                <!-- Sub-Activities Granular Adjustment Accordion -->
                ${hasSub ? `
                  <details class="group mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
                    <summary class="flex items-center justify-between text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer select-none py-1">
                      <span class="flex items-center gap-1.5">
                        <svg class="w-3.5 h-3.5 transition-transform duration-200 group-open:rotate-90 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/>
                        </svg>
                        <span>Adjust Individual Sub-Activities (${cat.subActivities.length} items)</span>
                      </span>
                      <span class="text-[10px] text-slate-400 font-normal">Click to expand</span>
                    </summary>

                    <div class="mt-2.5 space-y-2.5 pl-2 sm:pl-3 border-l-2 border-indigo-200 dark:border-indigo-900/60">
                      ${cat.subActivities.map(sub => {
                        const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
                        const actualSubScore = (typeof getStudentScore === 'function')
                          ? getStudentScore(student, sub.id, cat.id, maxScore)
                          : 0;
                        const simSubScore = (whatIfSimulatedSubScores[sub.id] !== undefined)
                          ? parseFloat(whatIfSimulatedSubScores[sub.id])
                          : actualSubScore;
                        const pct = maxScore > 0 ? Math.round((simSubScore / maxScore) * 100) : 0;

                        return `
                          <div class="p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/90 dark:border-slate-700/70 space-y-2">
                            <div class="flex items-center justify-between text-xs gap-2">
                              <div class="min-w-0">
                                <div class="font-bold text-slate-800 dark:text-slate-200 truncate" title="${escapeHtml(sub.name)}">
                                  ${escapeHtml(sub.name)}
                                </div>
                                <div class="text-[10px] text-slate-400">
                                  Weight: ${sub.weight}% • Max: ${maxScore} pts
                                </div>
                              </div>
                              <div class="flex items-center gap-1.5 shrink-0">
                                <span class="text-[10px] text-slate-400 font-mono hidden sm:inline">Actual: ${actualSubScore}/${maxScore}</span>
                                <span id="whatif-sub-badge-${sub.id}" class="text-[10.5px] font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/80">
                                  ${simSubScore}/${maxScore} (${pct}%)
                                </span>
                                <input type="number" min="0" max="${maxScore}" step="1"
                                  id="whatif-sub-input-${sub.id}"
                                  data-sub-id="${sub.id}"
                                  data-cat-id="${cat.id}"
                                  data-max-score="${maxScore}"
                                  value="${simSubScore}"
                                  data-action-input="updateWhatIfSubScoreInput"
                                  data-action-change="updateWhatIfSubScoreInput"
                                  class="w-14 p-1 text-center font-mono font-bold text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                                <span class="text-[10px] font-bold text-slate-400">pts</span>
                              </div>
                            </div>

                            <!-- Sub-activity Slider -->
                            <div class="py-0.5">
                              <input type="range" min="0" max="${maxScore}" step="1"
                                id="whatif-sub-slider-${sub.id}"
                                data-sub-id="${sub.id}"
                                data-cat-id="${cat.id}"
                                data-max-score="${maxScore}"
                                value="${simSubScore}"
                                data-action-input="updateWhatIfSubScoreSlider"
                                class="whatif-sub-range-slider">
                            </div>

                            <!-- Sub Presets -->
                            <div class="flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
                              <span>Presets:</span>
                              <div class="flex items-center gap-1">
                                <button type="button" data-action="setWhatIfSubScorePreset" data-sub-id="${sub.id}" data-cat-id="${cat.id}" data-max-score="${maxScore}" data-ratio="0" class="px-1.5 py-0.5 rounded bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 hover:bg-slate-100 text-slate-600 dark:text-slate-200 font-mono cursor-pointer transition">0</button>
                                <button type="button" data-action="setWhatIfSubScorePreset" data-sub-id="${sub.id}" data-cat-id="${cat.id}" data-max-score="${maxScore}" data-ratio="0.75" class="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 font-mono cursor-pointer transition">75%</button>
                                <button type="button" data-action="setWhatIfSubScorePreset" data-sub-id="${sub.id}" data-cat-id="${cat.id}" data-max-score="${maxScore}" data-ratio="1" class="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 font-mono cursor-pointer transition">Max</button>
                              </div>
                            </div>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  </details>
                ` : ''}

              </div>
            `;
          }).join('')}
        </div>
      </div>

    </div>
  `;
}

function solveRequiredScoreForTarget(student, config, currentGradeResult, targetPercent, targetLabel) {
  // Find categories with remaining pending assignments or evaluate remaining weight
  const currentTotal = parseFloat(currentGradeResult.total) || 0;
  if (currentTotal >= targetPercent) {
    return `✅ <strong class="text-emerald-700 dark:text-emerald-400">Target ${targetLabel} (${targetPercent}%):</strong> Already achieved! Current score is ${currentTotal.toFixed(2)}%.`;
  }

  // Look for Final Exam or last major category
  const finalCat = config.categories.find(c => c.id === 'cat_fin' || c.name.toLowerCase().includes('final')) || config.categories[config.categories.length - 1];
  const catWeight = parseFloat(finalCat.weight) || 20;

  // Let's compute: if other categories stay at their current scores, what must finalCat score be?
  let otherWeightedSum = 0;
  config.categories.forEach(c => {
    if (c.id !== finalCat.id) {
      const score = parseFloat(currentGradeResult.categoryTotals[c.id]) || 0;
      otherWeightedSum += score * (parseFloat(c.weight) / 100);
    }
  });

  const neededWeighted = targetPercent - otherWeightedSum;
  const neededScoreOnFinal = (neededWeighted / (catWeight / 100));

  if (neededScoreOnFinal > 100) {
    return `⚠️ <strong class="text-rose-700 dark:text-rose-400">Target ${targetLabel} (${targetPercent}%):</strong> Mathematically unattainable. Student would require <strong>${neededScoreOnFinal.toFixed(1)}%</strong> on ${escapeHtml(finalCat.name)} (Weight: ${catWeight}%).`;
  } else if (neededScoreOnFinal <= 0) {
    return `✅ <strong class="text-emerald-700 dark:text-emerald-400">Target ${targetLabel} (${targetPercent}%):</strong> Guaranteed even with 0% on ${escapeHtml(finalCat.name)}.`;
  } else {
    return `🎯 <strong class="text-blue-700 dark:text-blue-400">Target ${targetLabel} (${targetPercent}%):</strong> Student needs at least <strong class="font-mono text-indigo-700 dark:text-indigo-300 text-sm">${neededScoreOnFinal.toFixed(1)}%</strong> on ${escapeHtml(finalCat.name)} to achieve this grade.`;
  }
}

// In-place reactive DOM update engine for buttery-smooth drag interactions without innerHTML rebuilds
function applyLiveWhatIfUpdates(catId, updatedSubId) {
  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const student = roster.find(s => s.id === currentProfileStudentId);
  if (!student) return;
  const sectionKey = student.section;
  const config = (typeof getGradingConfig === 'function') ? getGradingConfig(sectionKey) : DEFAULT_GRADING_CONFIG;
  const gradeResult = (typeof calculateStudentGrade === 'function')
    ? calculateStudentGrade(student, config, sectionKey)
    : { total: 0, categoryTotals: {} };

  const cat = config.categories.find(c => c.id === catId);
  if (!cat) return;

  if (updatedSubId) {
    // Sub-activity was modified: recompute category percentage from sub-activities
    if (cat.subActivities && cat.subActivities.length > 0) {
      let subWeightedSum = 0;
      cat.subActivities.forEach(sub => {
        const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
        const subWeight = parseFloat(sub.weight) || 0;
        const scoreVal = (whatIfSimulatedSubScores[sub.id] !== undefined)
          ? parseFloat(whatIfSimulatedSubScores[sub.id])
          : ((typeof getStudentScore === 'function') ? getStudentScore(student, sub.id, cat.id, maxScore) : 0);
        const subRatio = maxScore > 0 ? (scoreVal / maxScore) : 0;
        subWeightedSum += subRatio * (subWeight / 100);
      });
      const catPercent = Math.round(subWeightedSum * 1000) / 10;
      whatIfSimulatedScores[cat.id] = Math.min(100, Math.max(0, catPercent));
    }
    // Update category slider & input in DOM
    const catSlider = document.getElementById(`whatif-cat-slider-${cat.id}`);
    if (catSlider) catSlider.value = whatIfSimulatedScores[cat.id];
    const catInput = document.getElementById(`whatif-cat-input-${cat.id}`);
    if (catInput) catInput.value = whatIfSimulatedScores[cat.id];
  } else {
    // Category was modified directly: scale sub-activities proportionally
    if (cat.subActivities && cat.subActivities.length > 0) {
      const ratio = Math.min(100, Math.max(0, whatIfSimulatedScores[cat.id])) / 100;
      cat.subActivities.forEach(sub => {
        const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
        const subVal = Math.round(ratio * maxScore);
        whatIfSimulatedSubScores[sub.id] = subVal;

        const subSlider = document.getElementById(`whatif-sub-slider-${sub.id}`);
        if (subSlider) subSlider.value = subVal;
        const subInput = document.getElementById(`whatif-sub-input-${sub.id}`);
        if (subInput) subInput.value = subVal;
        const subBadge = document.getElementById(`whatif-sub-badge-${sub.id}`);
        if (subBadge) {
          const pct = maxScore > 0 ? Math.round((subVal / maxScore) * 100) : 0;
          subBadge.textContent = `${subVal}/${maxScore} (${pct}%)`;
        }
      });
    }
  }

  // Recalculate simulated total term grade
  let simWeightedPercent = 0;
  config.categories.forEach(c => {
    const catWeight = parseFloat(c.weight) || 0;
    const catPercent = (whatIfSimulatedScores[c.id] !== undefined)
      ? parseFloat(whatIfSimulatedScores[c.id]) || 0
      : (parseFloat(currentGradeResult.categoryTotals[c.id]) || 0);
    simWeightedPercent += (catPercent * (catWeight / 100));
  });
  simWeightedPercent = Math.round(simWeightedPercent * 100) / 100;

  const simGradeObj = (typeof getInstitutionalGrade === 'function')
    ? getInstitutionalGrade(simWeightedPercent, null, student.section)
    : { grade: '—', status: 'Passed', class: '' };

  // Live update banner elements
  const percentEl = document.getElementById('whatif-sim-percent');
  if (percentEl) percentEl.textContent = `${simWeightedPercent.toFixed(2)}%`;

  const diffEl = document.getElementById('whatif-sim-diff');
  if (diffEl) {
    const actualTotal = parseFloat(gradeResult.total) || 0;
    const diff = Math.round((simWeightedPercent - actualTotal) * 100) / 100;
    const diffSign = diff >= 0 ? `+${diff.toFixed(2)}%` : `${diff.toFixed(2)}%`;
    diffEl.textContent = `Actual: ${actualTotal.toFixed(2)}% (${diffSign})`;
  }

  const badgeEl = document.getElementById('whatif-sim-badge');
  if (badgeEl) {
    badgeEl.className = `inline-block px-3 py-1 rounded-lg text-xs sm:text-sm font-black font-mono border shadow-2xs ${simGradeObj.class}`;
    badgeEl.textContent = `Grade: ${simGradeObj.grade} (${simGradeObj.status})`;
  }

  // Update simulated category badges
  config.categories.forEach(c => {
    const pill = document.getElementById(`whatif-cat-sim-pill-${c.id}`);
    if (pill && whatIfSimulatedScores[c.id] !== undefined) {
      const pVal = parseFloat(whatIfSimulatedScores[c.id]) || 0;
      pill.textContent = `Sim: ${pVal.toFixed(1)}%`;
    }
  });

  // Mirror simulated term grade to top fixed drawer KPI cards
  const kpiScoreEl = document.getElementById('student-kpi-weighted-score');
  if (kpiScoreEl) {
    kpiScoreEl.innerHTML = `<span>${simWeightedPercent.toFixed(2)}%</span> <span class="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 font-sans ml-1">🔮 Sim</span>`;
  }
  const kpiGradeEl = document.getElementById('student-kpi-official-grade');
  if (kpiGradeEl) {
    kpiGradeEl.innerHTML = `<span>${simGradeObj.grade}</span> <span class="text-[10px] px-1.5 py-0.2 rounded font-bold border ${simGradeObj.class}">${simGradeObj.status}</span>`;
  }

  // Live update target solvers
  const passEl = document.getElementById('whatif-advisory-pass');
  if (passEl) {
    passEl.innerHTML = solveRequiredScoreForTarget(student, config, gradeResult, 75.0, '3.00 Passing');
  }
  const honorsEl = document.getElementById('whatif-advisory-honors');
  if (honorsEl) {
    honorsEl.innerHTML = solveRequiredScoreForTarget(student, config, gradeResult, 87.0, '2.00 Good');
  }
}

function updateWhatIfScoreInput(e, target, data) {
  const catId = target?.dataset?.catId || data?.catId;
  if (!catId) return;
  let val = parseFloat(target ? target.value : (data?.val || 0));
  if (isNaN(val)) val = 0;
  val = Math.min(100, Math.max(0, val));
  whatIfSimulatedScores[catId] = val;
  const sliderEl = document.getElementById(`whatif-cat-slider-${catId}`);
  if (sliderEl) sliderEl.value = val;
  applyLiveWhatIfUpdates(catId, null);
}

function updateWhatIfScoreSlider(e, target, data) {
  const catId = target?.dataset?.catId || data?.catId;
  if (!catId) return;
  const val = parseFloat(target ? target.value : (data?.val || 0)) || 0;
  whatIfSimulatedScores[catId] = val;
  const inputEl = document.getElementById(`whatif-cat-input-${catId}`);
  if (inputEl) inputEl.value = val;
  applyLiveWhatIfUpdates(catId, null);
}

function updateWhatIfSubScoreInput(e, target, data) {
  const subId = target?.dataset?.subId || data?.subId;
  const catId = target?.dataset?.catId || data?.catId;
  const maxScore = parseFloat(target?.dataset?.maxScore || data?.maxScore) || 100;
  if (!subId || !catId) return;
  let val = parseFloat(target ? target.value : (data?.val || 0));
  if (isNaN(val)) val = 0;
  val = Math.min(maxScore, Math.max(0, val));
  whatIfSimulatedSubScores[subId] = val;

  const sliderEl = document.getElementById(`whatif-sub-slider-${subId}`);
  if (sliderEl) sliderEl.value = val;
  const badgeEl = document.getElementById(`whatif-sub-badge-${subId}`);
  if (badgeEl) {
    const pct = maxScore > 0 ? Math.round((val / maxScore) * 100) : 0;
    badgeEl.textContent = `${val}/${maxScore} (${pct}%)`;
  }
  applyLiveWhatIfUpdates(catId, subId);
}

function updateWhatIfSubScoreSlider(e, target, data) {
  const subId = target?.dataset?.subId || data?.subId;
  const catId = target?.dataset?.catId || data?.catId;
  const maxScore = parseFloat(target?.dataset?.maxScore || data?.maxScore) || 100;
  if (!subId || !catId) return;
  const val = parseFloat(target ? target.value : (data?.val || 0)) || 0;
  whatIfSimulatedSubScores[subId] = val;

  const inputEl = document.getElementById(`whatif-sub-input-${subId}`);
  if (inputEl) inputEl.value = val;
  const badgeEl = document.getElementById(`whatif-sub-badge-${subId}`);
  if (badgeEl) {
    const pct = maxScore > 0 ? Math.round((val / maxScore) * 100) : 0;
    badgeEl.textContent = `${val}/${maxScore} (${pct}%)`;
  }
  applyLiveWhatIfUpdates(catId, subId);
}

function setWhatIfCategoryPreset(e, target, data) {
  const catId = target?.dataset?.catId || data?.catId;
  const pct = parseFloat(target?.dataset?.percent ?? data?.percent);
  if (!catId || isNaN(pct)) return;
  whatIfSimulatedScores[catId] = pct;
  const sliderEl = document.getElementById(`whatif-cat-slider-${catId}`);
  if (sliderEl) sliderEl.value = pct;
  const inputEl = document.getElementById(`whatif-cat-input-${catId}`);
  if (inputEl) inputEl.value = pct;
  applyLiveWhatIfUpdates(catId, null);
}

function setWhatIfSubScorePreset(e, target, data) {
  const subId = target?.dataset?.subId || data?.subId;
  const catId = target?.dataset?.catId || data?.catId;
  const ratio = parseFloat(target?.dataset?.ratio ?? data?.ratio);
  const maxScore = parseFloat(target?.dataset?.maxScore || data?.maxScore) || 100;
  if (!subId || !catId || isNaN(ratio)) return;

  const val = Math.round(ratio * maxScore);
  whatIfSimulatedSubScores[subId] = val;

  const sliderEl = document.getElementById(`whatif-sub-slider-${subId}`);
  if (sliderEl) sliderEl.value = val;
  const inputEl = document.getElementById(`whatif-sub-input-${subId}`);
  if (inputEl) inputEl.value = val;
  const badgeEl = document.getElementById(`whatif-sub-badge-${subId}`);
  if (badgeEl) {
    const pct = maxScore > 0 ? Math.round((val / maxScore) * 100) : 0;
    badgeEl.textContent = `${val}/${maxScore} (${pct}%)`;
  }
  applyLiveWhatIfUpdates(catId, subId);
}

function resetWhatIfSimulation() {
  whatIfSimulatedScores = {};
  whatIfSimulatedSubScores = {};
  renderStudentProfileContent();
  showToast("Reset simulation to student's actual scores.");
}

// ================= TAB 3: ADVISING NOTES & LOG =================
function renderAdvisingNotesTab(student, notesList) {
  const todayStr = new Date().toISOString().split('T')[0];

  return `
    <div class="space-y-4">
      
      <!-- New Consultation Note Box -->
      <div class="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 shadow-2xs space-y-2.5">
        <div class="flex items-center justify-between">
          <label class="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <span>✏️</span>
            <span>Log Faculty Consultation Note</span>
          </label>
          <span class="text-[10px] text-slate-400 font-mono">Date: ${todayStr}</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label class="text-[10px] font-bold text-slate-500 block mb-1">Consultation Purpose / Tag</label>
            <select id="new-note-tag" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg p-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
              <option value="Consultation">Academic Consultation</option>
              <option value="Advising">Advising & Mentorship</option>
              <option value="Medical Excuse">Medical / Health Excuse</option>
              <option value="INC Agreement">Incomplete (INC) Agreement</option>
              <option value="Intervention">Academic Warning / Intervention</option>
              <option value="General">General Note</option>
            </select>
          </div>
          <div>
            <label class="text-[10px] font-bold text-slate-500 block mb-1">Action Required?</label>
            <select id="new-note-action" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg p-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
              <option value="None">None (Informational)</option>
              <option value="Follow-up">Instructor Follow-up Needed</option>
              <option value="Submit Requirements">Student to Submit Requirements</option>
              <option value="Re-take Exam">Schedule Special / Make-up Exam</option>
            </select>
          </div>
        </div>

        <div>
          <textarea id="new-note-text" rows="2" placeholder="Record discussion details, agreed deadlines, or consultation summary..." class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg p-2.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:ring-2 focus:ring-msu-maroon"></textarea>
        </div>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button type="button" data-action="saveNewConsultationNote" class="px-4 py-2 bg-gradient-to-r from-msu-maroon to-rose-800 hover:from-rose-800 hover:to-msu-darkMaroon text-white font-bold text-xs rounded-xl shadow-xs transition active:scale-95 cursor-pointer">
            + Save Consultation Note
          </button>
        </div>
      </div>

      <!-- Notes History Timeline -->
      <div class="space-y-2.5">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            Advising History (${notesList.length})
          </h4>
          ${notesList.length > 0 ? `
            <button type="button" data-action="copyAllStudentNotes" class="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
              📋 Copy Notes to Clipboard
            </button>
          ` : ''}
        </div>

        ${notesList.length === 0 ? `
          <div class="text-center py-8 rounded-xl border border-dashed border-slate-300 dark:border-slate-800 text-xs text-slate-400 italic">
            No faculty notes or consultation records logged for this student yet.
          </div>
        ` : `
          <div class="space-y-2">
            ${[...notesList].reverse().map((n, revIdx) => {
              const origIdx = notesList.length - 1 - revIdx;
              let tagBadge = 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950 dark:text-blue-300';
              if (n.tag === 'Medical Excuse') tagBadge = 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-300';
              else if (n.tag === 'INC Agreement') tagBadge = 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950 dark:text-purple-300';
              else if (n.tag === 'Intervention') tagBadge = 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950 dark:text-rose-300';

              return `
                <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-1.5 text-xs shadow-2xs">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${tagBadge}">
                        ${escapeHtml(n.tag || 'Consultation')}
                      </span>
                      ${n.action && n.action !== 'None' ? `
                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                          ⚡ ${escapeHtml(n.action)}
                        </span>
                      ` : ''}
                    </div>
                    <div class="flex items-center gap-2">
                      <span class="text-[10.5px] font-mono text-slate-400">${escapeHtml(n.date)}</span>
                      <button type="button" data-action="deleteConsultationNote" data-index="${origIdx}" class="text-slate-400 hover:text-rose-600 transition p-0.5 cursor-pointer" title="Delete note">
                        ✕
                      </button>
                    </div>
                  </div>
                  <p class="text-slate-700 dark:text-slate-200 text-xs leading-relaxed whitespace-pre-wrap">
                    ${escapeHtml(n.text)}
                  </p>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

    </div>
  `;
}

function saveNewConsultationNote() {
  if (!currentProfileStudentId) return;
  const tagEl = document.getElementById('new-note-tag');
  const actionEl = document.getElementById('new-note-action');
  const textEl = document.getElementById('new-note-text');

  if (!textEl || !textEl.value.trim()) {
    showToast('Please enter note text before saving.', '⚠️');
    return;
  }

  const tag = tagEl ? tagEl.value : 'Consultation';
  const action = actionEl ? actionEl.value : 'None';
  const text = textEl.value.trim();
  const dateStr = new Date().toISOString().split('T')[0];

  const allNotes = getStoredStudentNotes();
  if (!Array.isArray(allNotes[currentProfileStudentId])) {
    allNotes[currentProfileStudentId] = [];
  }

  allNotes[currentProfileStudentId].push({
    id: `note_${Date.now()}`,
    date: dateStr,
    timestamp: Date.now(),
    tag,
    action,
    text
  });

  saveStoredStudentNotes(allNotes);
  renderStudentProfileContent();
  showToast('Consultation note saved successfully!', '📝');
}

function deleteConsultationNote(e, target, data) {
  if (!currentProfileStudentId) return;
  const idx = parseInt(data.index, 10);
  if (isNaN(idx)) return;

  const allNotes = getStoredStudentNotes();
  const notes = allNotes[currentProfileStudentId];
  if (Array.isArray(notes) && notes[idx]) {
    notes.splice(idx, 1);
    saveStoredStudentNotes(allNotes);
    renderStudentProfileContent();
    showToast('Consultation note deleted.', '🗑️');
  }
}

function copyAllStudentNotes() {
  if (!currentProfileStudentId) return;
  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const student = roster.find(s => s.id === currentProfileStudentId);
  const notesList = getNotesForStudent(currentProfileStudentId);
  if (notesList.length === 0) return;

  let report = `ACADEMIC CONSULTATION LOG\nStudent: ${student ? `${student.last}, ${student.first} (${student.id})` : currentProfileStudentId}\nSection: ${student ? student.section : ''}\nExported: ${new Date().toLocaleString()}\n----------------------------------------\n\n`;

  notesList.forEach((n, i) => {
    report += `[${i + 1}] Date: ${n.date} | Tag: ${n.tag}${n.action ? ` | Action: ${n.action}` : ''}\n`;
    report += `${n.text}\n\n`;
  });

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(report).then(() => {
      showToast('Copied all advising notes to clipboard!', '📋');
    });
  } else {
    showToast('Clipboard access not available.', '⚠️');
  }
}

// Global exposures
if (typeof window !== 'undefined') {
  window.openStudentProfile = openStudentProfile;
  window.closeStudentProfile = closeStudentProfile;
  window.switchStudentProfileTab = switchStudentProfileTab;
  window.navigateStudentProfile = navigateStudentProfile;
  window.updateWhatIfScoreInput = updateWhatIfScoreInput;
  window.updateWhatIfScoreSlider = updateWhatIfScoreSlider;
  window.updateWhatIfSubScoreInput = updateWhatIfSubScoreInput;
  window.updateWhatIfSubScoreSlider = updateWhatIfSubScoreSlider;
  window.setWhatIfCategoryPreset = setWhatIfCategoryPreset;
  window.setWhatIfSubScorePreset = setWhatIfSubScorePreset;
  window.applyLiveWhatIfUpdates = applyLiveWhatIfUpdates;
  window.resetWhatIfSimulation = resetWhatIfSimulation;
  window.saveNewConsultationNote = saveNewConsultationNote;
  window.deleteConsultationNote = deleteConsultationNote;
  window.copyAllStudentNotes = copyAllStudentNotes;
}

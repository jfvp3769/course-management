/* ===========================================================================
 * DASHBOARD / INSTRUCTOR COMMAND CENTER
 * ---------------------------------------------------------------------------
 * Landing page overview presenting real-time executive metrics, today's
 * teaching flight board, section health & pacing, and an intelligent action radar.
 * ======================================================================== */

function calculateDashboardStats() {
  const actualNow = (typeof window !== 'undefined' && window._overrideCurrentDate)
    ? new Date(window._overrideCurrentDate)
    : new Date();
  const currentHours = actualNow.getHours();
  const currentMinutes = actualNow.getMinutes();
  const currentTotalMinutes = currentHours * 60 + currentMinutes;

  const now = new Date(actualNow.getFullYear(), actualNow.getMonth(), actualNow.getDate());
  const nowYear = now.getFullYear();
  const nowMonth = String(now.getMonth() + 1).padStart(2, '0');
  const nowDay = String(now.getDate()).padStart(2, '0');
  const todayStr = `${nowYear}-${nowMonth}-${nowDay}`;
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const currentSystemDay = dayNames[actualNow.getDay()];

  // 1. Term Pacing
  const termStats = (typeof calculateTeachingDaysStats === 'function')
    ? calculateTeachingDaysStats()
    : {
        totalTeachingDays: 0,
        heldTeachingDays: 0,
        noClassDays: 0,
        remainingDays: 0,
        termElapsedPct: 0,
        matrixTotalCount: 0,
        matrixCompletedCount: 0,
        matrixLectureCount: 0,
        matrixLabCount: 0,
        matrixQuizCount: 0,
        matrixExamCount: 0,
        totalScheduledMeetings: 0,
        conductedMeetings: 0
      };

  const totalWeeks = (Array.isArray(semesterDates) && semesterDates.length > 0 && semesterDates[0].totalWeeks)
    ? semesterDates[0].totalWeeks
    : 18;
  const currentWeekNum = typeof currentWeekViewIndex !== 'undefined' ? currentWeekViewIndex : 1;

  // 2. Teaching Load & Schedule Conflict Auditing
  let totalContactMinutes = 0;
  const scheduledSlots = Array.isArray(weeklyTimetable) ? weeklyTimetable : [];
  scheduledSlots.forEach(t => {
    const startM = timeToMinutes(t.startTime);
    const endM = timeToMinutes(t.endTime);
    if (endM > startM) {
      totalContactMinutes += (endM - startM);
    }
  });
  const weeklyHours = (totalContactMinutes / 60).toFixed(1);

  const subjects = (courseData && Array.isArray(courseData.subjects)) ? courseData.subjects : [];
  const subjectCount = subjects.length;
  let sectionCount = 0;
  subjects.forEach(s => {
    sectionCount += (Array.isArray(s.sections) ? s.sections.length : 0);
  });

  // Schedule conflicts
  const conflicts = [];
  for (let i = 0; i < scheduledSlots.length; i++) {
    for (let j = i + 1; j < scheduledSlots.length; j++) {
      const a = scheduledSlots[i];
      const b = scheduledSlots[j];
      if (a.day === b.day && a.room && b.room && a.room.trim().toLowerCase() === b.room.trim().toLowerCase()) {
        const aStart = timeToMinutes(a.startTime);
        const aEnd = timeToMinutes(a.endTime);
        const bStart = timeToMinutes(b.startTime);
        const bEnd = timeToMinutes(b.endTime);
        if (Math.max(aStart, bStart) < Math.min(aEnd, bEnd)) {
          conflicts.push({
            day: a.day,
            room: a.room,
            a: `${a.course} (${a.section})`,
            b: `${b.course} (${b.section})`
          });
        }
      }
    }
  }

  // 3. Student Roster, Grades & At-Risk Radar
  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  const totalStudents = roster.length;
  let passCount = 0;
  let failCount = 0;
  let otherCount = 0;
  let gradeSum = 0;
  const atRiskStudents = [];
  const inputErrors = [];

  roster.forEach(s => {
    const config = (typeof getGradingConfig === 'function') ? getGradingConfig(s.section) : null;
    let res = null;
    if (config && typeof calculateStudentGrade === 'function') {
      res = calculateStudentGrade(s, config, s.section);
    }

    if (res) {
      gradeSum += res.total;
      const numGrade = parseFloat(res.msu.grade);
      const isFailed = res.msu.status === 'Failed' || numGrade > 3.00 || res.msu.grade === '5.00';
      const isInc = res.msu.grade === 'INC' || res.msu.status === 'Incomplete';
      const isPassed = res.msu.status === 'Passed';

      if (isPassed) {
        passCount++;
      } else if (isFailed) {
        failCount++;
      } else {
        otherCount++;
      }

      if (isFailed || isInc || !isPassed) {
        atRiskStudents.push({ student: s, gradeResult: res });
      }

      // Check for score input anomalies
      if (config.categories) {
        config.categories.forEach(cat => {
          (cat.subActivities || []).forEach(sub => {
            const maxScore = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
            const rawVal = s.scores ? s.scores[sub.id] : undefined;
            const numVal = parseFloat(rawVal);
            if (!isNaN(numVal) && numVal > maxScore) {
              inputErrors.push({
                student: s,
                sub,
                msg: `${sub.name}: Score (${numVal}) exceeds max (${maxScore})`
              });
            } else if (!isNaN(numVal) && numVal < 0) {
              inputErrors.push({
                student: s,
                sub,
                msg: `${sub.name}: Negative score (${numVal})`
              });
            }
          });
        });
      }
    }
  });

  const overallAvg = totalStudents > 0 ? (gradeSum / totalStudents).toFixed(1) : '0.0';
  const overallPassRate = totalStudents > 0 ? Math.round((passCount / totalStudents) * 100) : 0;

  // 4. Today's Teaching Operations & Flight Board
  const todaySemesterDate = (Array.isArray(semesterDates))
    ? semesterDates.find(d => d.dateKey === todayStr)
    : null;
  const isCampusSuspendedToday = todaySemesterDate ? !!todaySemesterDate.isNoClassDate : false;

  const todayClasses = [];
  const seenSlotKeys = new Set();

  if (Array.isArray(weeklyTimetable)) {
    const regularSlots = weeklyTimetable.filter(t => t.day === currentSystemDay);
    regularSlots.forEach(s => {
      const cellKey = `${todayStr}__${s.course}__${s.section}`;
      seenSlotKeys.add(cellKey);

      const entry = (typeof plannerEntries === 'object' && plannerEntries !== null)
        ? plannerEntries[cellKey]
        : null;

      const rawTopic = entry ? (entry.topic || '').trim() : '';
      const rawActivity = entry ? (entry.activity || '').trim() : '';
      const rawType = entry ? (entry.type || entry.activityType || s.type || 'Lecture').trim() : (s.type || 'Lecture');
      const rawStatus = entry ? (entry.status || 'Planned').trim() : 'Planned';
      const isNoClass = isCampusSuspendedToday ||
        rawType === 'No Class' ||
        rawStatus === 'Cancelled' ||
        rawTopic.toLowerCase().includes('no class') ||
        rawTopic.toLowerCase().includes('suspended');

      const startTime = (entry && entry.startTime) || s.startTime;
      const endTime = (entry && entry.endTime) || s.endTime;
      const room = (entry && entry.room) || s.room || 'TBA';

      const startMin = timeToMinutes(startTime);
      const endMin = timeToMinutes(endTime);

      let timingState = 'upcoming'; // 'in-progress' | 'upcoming' | 'concluded'
      if (currentTotalMinutes >= startMin && currentTotalMinutes <= endMin) {
        timingState = 'in-progress';
      } else if (currentTotalMinutes > endMin) {
        timingState = 'concluded';
      }

      todayClasses.push({
        course: s.course,
        section: s.section,
        startTime,
        endTime,
        startMin,
        endMin,
        room,
        type: rawType,
        topic: rawTopic,
        activity: rawActivity,
        status: rawStatus,
        notes: entry ? (entry.notes || '') : '',
        isNoClass,
        timingState,
        isSpecialSession: false,
        cellKey,
        dateKey: todayStr
      });
    });
  }

  // Also check special sessions planned for today
  if (typeof plannerEntries === 'object' && plannerEntries !== null) {
    Object.entries(plannerEntries).forEach(([cellKey, entry]) => {
      if (!entry || !cellKey.startsWith(todayStr + '__')) return;
      if (seenSlotKeys.has(cellKey)) return;

      const parts = cellKey.split('__');
      if (parts.length < 3) return;
      const [, course, section] = parts;

      const isRegularSlot = Array.isArray(weeklyTimetable) &&
        weeklyTimetable.some(t => t.day === currentSystemDay && t.course === course && t.section === section);
      if (isRegularSlot) return;

      const rawTopic = (entry.topic || '').trim();
      const rawActivity = (entry.activity || '').trim();
      const rawType = (entry.type || entry.activityType || 'Special Session').trim();
      const rawStatus = (entry.status || 'Planned').trim();
      const isNoClass = rawType === 'No Class' || rawStatus === 'Cancelled' || rawTopic.toLowerCase().includes('no class');

      const fallbackSlot = Array.isArray(weeklyTimetable)
        ? weeklyTimetable.find(t => t.course === course && t.section === section)
        : null;

      const startTime = entry.startTime || (fallbackSlot ? fallbackSlot.startTime : '08:00');
      const endTime = entry.endTime || (fallbackSlot ? fallbackSlot.endTime : '09:30');
      const room = entry.room || (fallbackSlot ? fallbackSlot.room : 'TBA');

      const startMin = timeToMinutes(startTime);
      const endMin = timeToMinutes(endTime);

      let timingState = 'upcoming';
      if (currentTotalMinutes >= startMin && currentTotalMinutes <= endMin) {
        timingState = 'in-progress';
      } else if (currentTotalMinutes > endMin) {
        timingState = 'concluded';
      }

      todayClasses.push({
        course,
        section,
        startTime,
        endTime,
        startMin,
        endMin,
        room,
        type: rawType,
        topic: rawTopic,
        activity: rawActivity,
        status: rawStatus,
        notes: entry.notes || '',
        isNoClass,
        timingState,
        isSpecialSession: true,
        cellKey,
        dateKey: todayStr
      });
    });
  }

  todayClasses.sort((a, b) => a.startMin - b.startMin);

  // Lookahead for next scheduled meeting if today's classes ended or no classes today
  let nextMeeting = null;
  const remainingToday = todayClasses.filter(c => !c.isNoClass && c.timingState !== 'concluded');
  if (remainingToday.length > 0) {
    nextMeeting = remainingToday[0];
  } else if (Array.isArray(semesterDates)) {
    const todayIdx = semesterDates.findIndex(d => d.dateKey === todayStr);
    const startScanIdx = todayIdx >= 0 ? todayIdx + 1 : 0;

    for (let i = startScanIdx; i < semesterDates.length; i++) {
      const fDateObj = semesterDates[i];
      if (!fDateObj || fDateObj.isNoClassDate) continue;
      const fDateKey = fDateObj.dateKey;
      const fDayName = FULL_DAY_NAMES[fDateObj.dayOfWeek] || fDateObj.dayOfWeek;

      const candidates = [];
      scheduledSlots.filter(t => t.day === fDayName).forEach(s => {
        const cellKey = `${fDateKey}__${s.course}__${s.section}`;
        const entry = (typeof plannerEntries === 'object' && plannerEntries !== null)
          ? plannerEntries[cellKey]
          : null;
        const topic = entry ? (entry.topic || '').trim() : '';
        const rawType = entry ? (entry.type || s.type || 'Lecture') : (s.type || 'Lecture');
        const status = entry ? (entry.status || 'Planned') : 'Planned';
        if (rawType === 'No Class' || status === 'Cancelled' || topic.toLowerCase().includes('no class')) return;

        candidates.push({
          course: s.course,
          section: s.section,
          dateKey: fDateKey,
          dayName: fDayName,
          startTime: (entry && entry.startTime) || s.startTime,
          endTime: (entry && entry.endTime) || s.endTime,
          room: (entry && entry.room) || s.room || 'TBA',
          topic,
          type: rawType
        });
      });

      if (candidates.length > 0) {
        candidates.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
        nextMeeting = candidates[0];
        const fParts = fDateKey.split('-').map(Number);
        const fDate = new Date(fParts[0], fParts[1] - 1, fParts[2]);
        nextMeeting.diffDays = Math.round((fDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        break;
      }
    }
  }

  // 5. Upcoming Milestones (Next 14 Days)
  const upcomingMilestones = [];
  if (Array.isArray(msuCalendarEvents)) {
    msuCalendarEvents.forEach(evt => {
      if (!evt) return;
      const dateKey = evt.dateKey || (evt.firstSem ? (parseDateRangeString(evt.firstSem)?.start || '') : '');
      if (!dateKey) return;
      const parts = dateKey.split('-').map(Number);
      const targetDate = new Date(parts[0], parts[1] - 1, parts[2]);
      const diffDays = Math.round((targetDate - now) / (1000 * 60 * 60 * 24));

      if (diffDays >= 0 && diffDays <= 14) {
        upcomingMilestones.push({
          title: evt.activity || evt.title || 'Academic Event',
          dateKey,
          targetDate,
          diffDays,
          type: evt.type || 'milestone',
          isNoClass: !!evt.isNoClass,
          isSchoolCalendar: true
        });
      }
    });
  }

  // Also check major exams / quizzes planned in matrix
  if (typeof plannerEntries === 'object' && plannerEntries !== null) {
    Object.entries(plannerEntries).forEach(([cellKey, entry]) => {
      if (!entry) return;
      const rawType = (entry.type || entry.activityType || '').toLowerCase();
      const isMajor = rawType.includes('exam') || rawType.includes('quiz') || rawType === 'no class';
      if (!isMajor) return;

      const parts = cellKey.split('__');
      if (parts.length < 3) return;
      const [dateKey, course, section] = parts;
      const dParts = dateKey.split('-').map(Number);
      const targetDate = new Date(dParts[0], dParts[1] - 1, dParts[2]);
      const diffDays = Math.round((targetDate - now) / (1000 * 60 * 60 * 24));

      if (diffDays >= 0 && diffDays <= 14) {
        upcomingMilestones.push({
          title: `${course} (${section}): ${entry.topic || entry.activity || entry.type}`,
          dateKey,
          targetDate,
          diffDays,
          type: rawType.includes('exam') ? 'exam' : (rawType.includes('quiz') ? 'quiz' : 'no_class'),
          course,
          section,
          isSchoolCalendar: false
        });
      }
    });
  }

  upcomingMilestones.sort((a, b) => a.diffDays - b.diffDays);

  // 6. Section Performance & Pacing Summary
  const sectionMetrics = [];
  subjects.forEach(sub => {
    (sub.sections || []).forEach((sec, secIdx) => {
      const secKey = `${sub.code} - ${sec}`;
      const secStudents = roster.filter(s => s.section === secKey || s.section === sec);
      const config = (typeof getGradingConfig === 'function') ? getGradingConfig(secKey) : null;

      let secGradeSum = 0;
      let secPassCount = 0;
      let secAtRiskCount = 0;

      secStudents.forEach(s => {
        if (config && typeof calculateStudentGrade === 'function') {
          const res = calculateStudentGrade(s, config, secKey);
          secGradeSum += res.total;
          const numGrade = parseFloat(res.msu.grade);
          const isFailing = res.msu.status === 'Failed' || numGrade > 3.00 || res.msu.grade === '5.00';
          if (res.msu.status === 'Passed') secPassCount++;
          if (isFailing || res.msu.grade === 'INC' || res.msu.status !== 'Passed') {
            secAtRiskCount++;
          }
        }
      });

      const secAvg = secStudents.length > 0 ? (secGradeSum / secStudents.length).toFixed(1) : '—';
      const secPassRate = secStudents.length > 0 ? Math.round((secPassCount / secStudents.length) * 100) : 0;

      // Section meeting pace
      const secSlots = scheduledSlots.filter(t => t.course === sub.code && t.section === sec);
      const secDays = secSlots.map(t => t.day);
      let totalMeetings = 0;
      let conductedMeetings = 0;

      if (Array.isArray(semesterDates)) {
        semesterDates.forEach(d => {
          if (d.isWeekend || d.isNoClassDate) return;
          const fullDay = FULL_DAY_NAMES[d.dayOfWeek] || d.dayOfWeek;
          if (!secDays.includes(fullDay)) return;

          totalMeetings++;
          const cellKey = `${d.dateKey}__${sub.code}__${sec}`;
          const entry = plannerEntries ? plannerEntries[cellKey] : null;
          const isPast = d.dateKey < todayStr;
          const isCompleted = (entry && entry.status === 'Completed') || isPast;
          if (isCompleted) conductedMeetings++;
        });
      }

      const pacePct = totalMeetings > 0 ? Math.round((conductedMeetings / totalMeetings) * 100) : 0;
      const classroomUrl = (typeof getClassroomLink === 'function') ? getClassroomLink(sub.code, sec) : '';

      sectionMetrics.push({
        course: sub.code,
        title: sub.title || sub.code,
        section: sec,
        secKey,
        colorTheme: sub.colorTheme || 'blue',
        headerBg: sub.headerBg || 'bg-blue-600',
        secIndex: secIdx,
        studentCount: secStudents.length,
        avgGrade: secAvg,
        passRate: secPassRate,
        atRiskCount: secAtRiskCount,
        totalMeetings,
        conductedMeetings,
        pacePct,
        classroomUrl,
        weeklySchedules: secSlots.map(s => `${s.day.substring(0, 3)} ${formatTime12(s.startTime)}–${formatTime12(s.endTime)} (${s.room})`).join(' • ')
      });
    });
  });

  // 7. Action Items / Needs Attention Radar
  const actionItems = [];

  // Check 1: Classes in next 48 hours with no lesson topic assigned
  if (Array.isArray(semesterDates)) {
    const todayIdx = semesterDates.findIndex(d => d.dateKey === todayStr);
    const windowDates = semesterDates.slice(Math.max(0, todayIdx), Math.max(0, todayIdx) + 3);

    windowDates.forEach(d => {
      if (d.isWeekend || d.isNoClassDate) return;
      const fullDay = FULL_DAY_NAMES[d.dayOfWeek] || d.dayOfWeek;
      const daySlots = scheduledSlots.filter(t => t.day === fullDay);

      daySlots.forEach(s => {
        const cellKey = `${d.dateKey}__${s.course}__${s.section}`;
        const entry = plannerEntries ? plannerEntries[cellKey] : null;
        const topic = entry ? (entry.topic || '').trim() : '';
        const isNoClass = entry && (entry.type === 'No Class' || entry.status === 'Cancelled');

        if (!topic && !isNoClass) {
          actionItems.push({
            type: 'unplanned',
            badge: 'Unplanned Lesson',
            badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border-amber-300 dark:border-amber-700',
            icon: '📝',
            title: `${s.course} (${s.section}) has no planned topic`,
            subtitle: `${d.displayDate || d.dateKey} (${fullDay}) • Rm ${s.room}`,
            actionLabel: 'Plan Lesson',
            actionFn: () => jumpToMatrixDate(d.dateKey, s.course, s.section)
          });
        }
      });
    });
  }

  // Check 2: Score errors in gradebook
  if (inputErrors.length > 0) {
    actionItems.push({
      type: 'score_error',
      badge: `${inputErrors.length} Score ${inputErrors.length === 1 ? 'Error' : 'Errors'}`,
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-800',
      icon: '⚠️',
      title: 'Score validation issues detected in Class Record',
      subtitle: inputErrors[0].msg,
      actionLabel: 'Inspect Errors',
      actionFn: () => filterGradebookByCohort(inputErrors.map(e => e.student.id), 'Input Errors')
    });
  }

  // Check 3: At-Risk students requiring consultation
  if (atRiskStudents.length > 0) {
    actionItems.push({
      type: 'at_risk',
      badge: `${atRiskStudents.length} At-Risk`,
      badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-800',
      icon: '🚨',
      title: `${atRiskStudents.length} student${atRiskStudents.length === 1 ? '' : 's'} failing or near failing`,
      subtitle: 'Grades above 3.00, INC, or 5.00 require academic consultation',
      actionLabel: 'Review Cohort',
      actionFn: () => filterGradebookByCohort(atRiskStudents.map(e => e.student.id), 'At-Risk Students')
    });
  }

  // Check 4: Schedule room collisions
  if (conflicts.length > 0) {
    actionItems.push({
      type: 'conflict',
      badge: `${conflicts.length} Room Conflict`,
      badgeClass: 'bg-rose-600 text-white border-rose-700',
      icon: '⚡',
      title: `Classroom double-booking in Rm ${conflicts[0].room}`,
      subtitle: `${conflicts[0].day}: ${conflicts[0].a} overlaps with ${conflicts[0].b}`,
      actionLabel: 'Fix Timetable',
      actionFn: () => switchTab('timetable')
    });
  }

  // Check 5: Data Backup Safety Reminder
  try {
    const lastBackup = localStorage.getItem('faculty_last_backup_time') || localStorage.getItem('msu_last_backup_time');
    const daysSinceBackup = lastBackup ? Math.round((Date.now() - parseInt(lastBackup, 10)) / (1000 * 60 * 60 * 24)) : 999;
    if (daysSinceBackup >= 7) {
      actionItems.push({
        type: 'backup',
        badge: daysSinceBackup >= 30 ? 'Backup Urgent' : 'Backup Suggested',
        badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700',
        icon: '💾',
        title: 'Safeguard your courses, lesson plans & student records',
        subtitle: lastBackup ? `Last exported ${daysSinceBackup} days ago` : 'No backup downloaded on this browser yet',
        actionLabel: 'Download Backup',
        actionFn: () => {
          if (typeof exportDataJSON === 'function') exportDataJSON();
          else if (typeof triggerBackupFromReminder === 'function') triggerBackupFromReminder();
        }
      });
    }
  } catch (_) {}

  return {
    actualNow,
    todayStr,
    currentSystemDay,
    currentTotalMinutes,
    currentWeekNum,
    totalWeeks,
    termStats,
    weeklyHours,
    subjectCount,
    sectionCount,
    conflicts,
    totalStudents,
    passCount,
    failCount,
    otherCount,
    overallAvg,
    overallPassRate,
    atRiskStudents,
    inputErrors,
    todayClasses,
    nextMeeting,
    upcomingMilestones,
    sectionMetrics,
    actionItems,
    isCampusSuspendedToday
  };
}

function renderDashboard() {
  const container = document.getElementById('tab-content-dashboard');
  if (!container) return;

  const stats = calculateDashboardStats();
  const semesterTitle = semesterConfig.semesterTitle || 'Academic Year';
  const academicYear = semesterConfig.academicYear || '2026–2027';

  // Format today's display string
  const daysFull = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const monthsFull = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const todayFormatted = `${daysFull[stats.actualNow.getDay()]}, ${monthsFull[stats.actualNow.getMonth()]} ${stats.actualNow.getDate()}, ${stats.actualNow.getFullYear()}`;

  const atRiskIds = stats.atRiskStudents.map(s => s.student.id).join(',');

  let showOnboarding = false;
  try {
    showOnboarding = !localStorage.getItem(STORAGE_KEY) && !localStorage.getItem('FACULTY_ONBOARDING_DISMISSED');
  } catch (_) {}

  const onboardingBannerHtml = showOnboarding ? `
    <div id="faculty-onboarding-banner" class="rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/40 p-3 sm:p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
      <div class="min-w-0">
        <div class="text-xs font-extrabold text-indigo-900 dark:text-indigo-100">Welcome! You're viewing sample demo classes.</div>
        <p class="text-[11px] text-indigo-800/80 dark:text-indigo-200/80 mt-0.5">
          All your data stays private in this browser. Clear the demo data to set up your own courses, or keep exploring.
        </p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button type="button" data-action="startFreshWorkspace" class="px-3 py-1.5 rounded-lg text-xs font-bold app-themed-btn-primary cursor-pointer shadow-2xs">
          Start Blank Workspace
        </button>
        <button type="button" data-action="dismissOnboardingBanner" class="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white/80 dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200 hover:bg-white cursor-pointer">
          Keep Demo
        </button>
      </div>
    </div>
  ` : '';

  container.innerHTML = `
    ${onboardingBannerHtml}
    <!-- Top Executive Header & Quick Actions -->
    <div class="relative bg-white dark:bg-slate-900 rounded-xl shadow-xs border border-slate-200 dark:border-slate-800 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3 app-tab-header-card">
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <h2 class="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight leading-snug flex items-center gap-2">
            <span>Faculty Command Center</span>
            <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-black bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/80 shadow-2xs">
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
              <span>Active Term</span>
            </span>
          </h2>
          <span class="px-2 py-0.5 rounded-md bg-msu-maroon/10 dark:bg-rose-950/50 text-msu-maroon dark:text-rose-300 font-extrabold text-[11px] border border-msu-maroon/20 dark:border-rose-800/60 leading-tight">
            Week ${stats.currentWeekNum} of ${stats.totalWeeks}
          </span>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 font-medium flex items-center gap-1.5 flex-wrap">
          <span>📅 ${todayFormatted}</span>
          <span class="opacity-40">•</span>
          <span>${escapeHtml(semesterTitle)} • AY ${escapeHtml(academicYear)}</span>
        </p>
      </div>

      <!-- Quick Action Buttons Strip -->
      <div class="flex items-center gap-2 flex-wrap shrink-0">
        <button type="button" data-action="switchTab" data-tab="planner" class="tab-header-btn px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-2xs transition flex items-center gap-1.5 cursor-pointer" title="Open Lesson Planner Matrix">
          <svg class="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/></svg>
          <span>Plan Lesson</span>
        </button>
        <button type="button" data-action="switchTab" data-tab="timetable" class="tab-header-btn px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-2xs transition flex items-center gap-1.5 cursor-pointer" title="Open Weekly Timetable">
          <svg class="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          <span>Timetable</span>
        </button>
        <button type="button" data-action="switchTab" data-tab="gradebook" class="tab-header-btn px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-2xs transition flex items-center gap-1.5 cursor-pointer" title="Open Class Record & Gradebook">
          <svg class="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>
          <span>Gradebook</span>
        </button>
        <button type="button" data-action="triggerBackupFromDashboard" class="tab-header-btn px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-2xs transition flex items-center gap-1.5 cursor-pointer" title="Export Full JSON Database Backup">
          <svg class="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
          <span>Backup</span>
        </button>
      </div>
    </div>

    <!-- 5 Top Executive KPI Cards Grid -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-3.5">
      <!-- 1. Term Progress Card -->
      <div data-action="switchTab" data-tab="calendar" class="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:shadow-xs transition-all cursor-pointer group flex flex-col justify-between" title="Click to view Academic Calendar">
        <div>
          <div class="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-bold mb-1.5">
            <span class="flex items-center gap-1.5">
              <span>⏱️</span>
              <span class="uppercase tracking-wider text-[10px] font-extrabold">Term Pacing</span>
            </span>
            <span class="text-[10px] font-bold text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200">Calendar ➔</span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-xl font-black font-mono tracking-tight text-slate-900 dark:text-slate-100">Week ${stats.currentWeekNum}</span>
            <span class="text-xs text-slate-500 dark:text-slate-400 font-semibold">of ${stats.totalWeeks}</span>
          </div>
          <!-- Progress bar -->
          <div class="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 my-2 overflow-hidden border border-slate-200/80 dark:border-slate-700/80">
            <div class="h-full rounded-full bg-gradient-to-r from-blue-600 to-indigo-600 transition-all duration-500" style="width: ${Math.min(100, Math.max(0, stats.termStats.termElapsedPct))}%"></div>
          </div>
        </div>
        <div class="text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
          <span>${stats.termStats.termElapsedPct}% Elapsed</span>
          <span class="font-bold text-slate-700 dark:text-slate-300">${stats.termStats.remainingDays} Days Left</span>
        </div>
      </div>

      <!-- 2. Teaching Load & Schedule Conflicts -->
      <div data-action="switchTab" data-tab="timetable" class="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:shadow-xs transition-all cursor-pointer group flex flex-col justify-between" title="Click to view Weekly Timetable">
        <div>
          <div class="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-bold mb-1.5">
            <span class="flex items-center gap-1.5">
              <span>📅</span>
              <span class="uppercase tracking-wider text-[10px] font-extrabold">Teaching Load</span>
            </span>
            <span class="text-[10px] font-bold text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200">Schedule ➔</span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-xl font-black font-mono tracking-tight text-slate-900 dark:text-slate-100">${stats.weeklyHours}h</span>
            <span class="text-xs text-slate-500 dark:text-slate-400 font-semibold">/ Week</span>
          </div>
          <div class="text-xs font-bold text-slate-700 dark:text-slate-300 mt-1">
            ${stats.subjectCount} Subjects • ${stats.sectionCount} Sections
          </div>
        </div>
        <div class="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
          ${stats.conflicts.length === 0
            ? `<span class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>0 Conflicts</span>`
            : `<span class="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 animate-pulse"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>${stats.conflicts.length} Room Conflict</span>`}
          <span class="text-[10px] text-slate-400 font-mono">Timetable</span>
        </div>
      </div>

      <!-- 3. Student Enrollment & Overall Pass Rate -->
      <div data-action="switchTab" data-tab="gradebook" class="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:shadow-xs transition-all cursor-pointer group flex flex-col justify-between" title="Click to view Class Record & Roster">
        <div>
          <div class="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-bold mb-1.5">
            <span class="flex items-center gap-1.5">
              <span>👥</span>
              <span class="uppercase tracking-wider text-[10px] font-extrabold">Student Roster</span>
            </span>
            <span class="text-[10px] font-bold text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200">Grades ➔</span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-xl font-black font-mono tracking-tight text-slate-900 dark:text-slate-100">${stats.totalStudents}</span>
            <span class="text-xs text-slate-500 dark:text-slate-400 font-semibold">Students</span>
          </div>
          <div class="text-xs font-bold ${stats.overallPassRate >= 75 ? 'text-emerald-700 dark:text-emerald-400' : (stats.overallPassRate >= 50 ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400')} mt-1">
            ${stats.overallPassRate}% Overall Pass Rate
          </div>
        </div>
        <div class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
          <span>Avg: ${stats.overallAvg}%</span>
          <span class="font-bold text-emerald-700 dark:text-emerald-400">${stats.passCount} Passed</span>
        </div>
      </div>

      <!-- 4. Academic Radar Alerts -->
      <div data-action="filterGradebookByCohort" data-cohort-label="At-Risk Students" data-student-ids="${atRiskIds}" class="p-3.5 rounded-xl bg-white dark:bg-slate-900 border ${stats.atRiskStudents.length > 0 ? 'border-amber-300 dark:border-amber-800/80 bg-amber-50/20 dark:bg-amber-950/20' : 'border-slate-200/90 dark:border-slate-800'} shadow-2xs hover:shadow-xs transition-all cursor-pointer group flex flex-col justify-between" title="Click to filter Gradebook to At-Risk Students">
        <div>
          <div class="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-bold mb-1.5">
            <span class="flex items-center gap-1.5">
              <span>🎯</span>
              <span class="uppercase tracking-wider text-[10px] font-extrabold">Academic Radar</span>
            </span>
            <span class="text-[10px] font-bold text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200">Inspect ➔</span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-xl font-black font-mono tracking-tight ${stats.atRiskStudents.length > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}">
              ${stats.atRiskStudents.length}
            </span>
            <span class="text-xs font-bold ${stats.atRiskStudents.length > 0 ? 'text-rose-600 dark:text-rose-300' : 'text-slate-500'}">At-Risk</span>
          </div>
          <div class="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mt-1">
            ${stats.atRiskStudents.length === 0 ? '✓ Zero failing or INC grades' : 'Requires academic intervention'}
          </div>
        </div>
        <div class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
          <span>${stats.inputErrors.length === 0 ? '0 Score Errors' : `<span class="text-rose-600 dark:text-rose-400 font-bold">⚠️ ${stats.inputErrors.length} Errors</span>`}</span>
          <span class="text-[10px] text-blue-600 dark:text-blue-400 font-bold group-hover:underline">Filter ➔</span>
        </div>
      </div>

      <!-- 5. Curriculum Pacing Card -->
      <div data-action="switchTab" data-tab="planner" class="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:shadow-xs transition-all cursor-pointer group flex flex-col justify-between" title="Click to view Lesson Planner Matrix">
        <div>
          <div class="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-bold mb-1.5">
            <span class="flex items-center gap-1.5">
              <span>📚</span>
              <span class="uppercase tracking-wider text-[10px] font-extrabold">Syllabus Pacing</span>
            </span>
            <span class="text-[10px] font-bold text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200">Matrix ➔</span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-xl font-black font-mono tracking-tight text-slate-900 dark:text-slate-100">${stats.termStats.matrixTotalCount}</span>
            <span class="text-xs text-slate-500 dark:text-slate-400 font-semibold">Planned</span>
          </div>
          <div class="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mt-1">
            ${stats.termStats.matrixCompletedCount} Lessons Completed
          </div>
        </div>
        <div class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
          <span>${stats.termStats.matrixQuizCount} Quizzes • ${stats.termStats.matrixExamCount} Exams</span>
          <span class="text-[10px] text-blue-600 dark:text-blue-400 font-bold group-hover:underline">Planner ➔</span>
        </div>
      </div>
    </div>

    <!-- Main Workspace Split: Operations (Left) & Section Analytics (Right) -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
      
      <!-- LEFT COLUMN: Today's Flight Board & Upcoming Milestones (7 cols on lg, 7 cols on xl) -->
      <div class="lg:col-span-7 space-y-4">
        
        <!-- Today's Teaching Flight Board -->
        <div class="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="text-lg">🛫</span>
              <h3 class="text-sm font-extrabold text-slate-900 dark:text-slate-100">Today's Teaching Agenda</h3>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${stats.todayClasses.length > 0 ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}">
                ${stats.todayClasses.length} ${stats.todayClasses.length === 1 ? 'Class' : 'Classes'}
              </span>
            </div>
            <button type="button" data-action="switchTab" data-tab="timetable" class="text-xs font-bold text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline">
              Weekly Grid ➔
            </button>
          </div>

          <!-- Classes List for Today -->
          ${stats.todayClasses.length === 0 ? `
            <div class="p-6 text-center rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700/80 space-y-2">
              <div class="text-3xl">☕</div>
              <h4 class="font-bold text-sm text-slate-800 dark:text-slate-200">No Teaching Sessions Scheduled Today</h4>
              <p class="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                ${stats.isCampusSuspendedToday ? 'Classes are suspended today due to a holiday or official university milestone.' : 'Enjoy your research, office hours, or preparation time!'}
              </p>
              ${stats.nextMeeting ? `
                <div class="mt-4 pt-3 border-t border-slate-200/80 dark:border-slate-700/80 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <span class="font-bold text-slate-800 dark:text-slate-200">Next Class:</span>
                  <span class="px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200 font-bold text-[11px]">${stats.nextMeeting.course} (${stats.nextMeeting.section})</span>
                  <span>${stats.nextMeeting.diffDays === 1 ? 'Tomorrow' : (stats.nextMeeting.dayName + ' • ' + stats.nextMeeting.dateKey)} at ${formatTime12(stats.nextMeeting.startTime)} in Rm ${stats.nextMeeting.room}</span>
                </div>
              ` : ''}
            </div>
          ` : `
            <div class="space-y-2.5">
              ${stats.todayClasses.map(c => {
                let badgeTheme = 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700';
                let stateLabel = 'Upcoming';
                let cardRing = 'border-slate-200 dark:border-slate-800';

                if (c.isNoClass) {
                  badgeTheme = 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-800';
                  stateLabel = 'No Class';
                  cardRing = 'border-rose-200 dark:border-rose-900/60 bg-rose-50/20';
                } else if (c.timingState === 'in-progress') {
                  badgeTheme = 'bg-emerald-500 text-white animate-pulse shadow-2xs';
                  stateLabel = 'In Progress';
                  cardRing = 'border-emerald-300 dark:border-emerald-700 ring-2 ring-emerald-400/40 bg-emerald-50/20 dark:bg-emerald-950/20';
                } else if (c.timingState === 'concluded') {
                  badgeTheme = 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700';
                  stateLabel = 'Concluded';
                  cardRing = 'border-slate-200 dark:border-slate-800 opacity-80';
                }

                const classroomUrl = (typeof getClassroomLink === 'function') ? getClassroomLink(c.course, c.section) : '';
                const isCompleted = c.status === 'Completed' || c.timingState === 'concluded';

                return `
                  <div class="p-3 rounded-xl border ${cardRing} bg-slate-50/70 dark:bg-slate-800/60 transition-all hover:shadow-xs space-y-2">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                      <div class="flex items-center gap-2 min-w-0">
                        <span class="font-mono text-xs font-black text-slate-800 dark:text-slate-100 px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shrink-0">
                          ${formatTime12(c.startTime)} – ${formatTime12(c.endTime)}
                        </span>
                        <span class="font-extrabold text-xs text-slate-900 dark:text-slate-100 flex items-center gap-1.5 truncate">
                          <span>${escapeHtml(c.course)}</span>
                          <span class="text-slate-400 font-normal">•</span>
                          <span>Sec ${escapeHtml(c.section)}</span>
                          ${c.isSpecialSession ? '<span class="text-[9px] font-black px-1.5 py-0.2 rounded bg-amber-200 text-amber-900 uppercase">⚡ Special</span>' : ''}
                        </span>
                        <span class="text-xs text-slate-500 dark:text-slate-400 font-semibold truncate">
                          Rm ${escapeHtml(c.room)}
                        </span>
                      </div>
                      <span class="text-[10px] font-black px-2 py-0.5 rounded-full border ${badgeTheme}">
                        ${stateLabel}
                      </span>
                    </div>

                    <!-- Topic / Lesson Plan Details -->
                    <div class="flex items-start justify-between gap-3 text-xs">
                      <div class="min-w-0 flex-1">
                        ${c.topic ? `
                          <div class="font-bold text-slate-800 dark:text-slate-200 leading-snug break-words">
                            ${escapeHtml(c.topic)}
                          </div>
                        ` : `
                          <div class="italic text-slate-400 dark:text-slate-500">
                            ⚠️ No planned lesson topic specified yet.
                          </div>
                        `}
                        ${c.activity && c.activity !== c.topic ? `
                          <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            🎯 ${escapeHtml(c.activity)}
                          </div>
                        ` : ''}
                      </div>

                      <!-- Action Buttons -->
                      <div class="flex items-center gap-1.5 shrink-0">
                        ${classroomUrl ? `
                          <a href="${escapeHtml(classroomUrl)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 text-[11px] font-bold rounded-lg bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/80 dark:hover:bg-emerald-900 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 transition flex items-center gap-1 shadow-2xs" title="Open Google Classroom">
                            <span>Classroom</span>
                            <span class="text-[9px]">↗</span>
                          </a>
                        ` : ''}
                        <button type="button" data-action="jumpToLessonFromDashboard" data-date="${c.dateKey}" data-course="${escapeHtml(c.course)}" data-section="${escapeHtml(c.section)}" class="px-2 py-1 text-[11px] font-bold rounded-lg bg-white dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 transition shadow-2xs cursor-pointer" title="View or edit lesson in matrix">
                          Matrix ➔
                        </button>
                        <button type="button" data-action="toggleMeetingCompletedFromDashboard" data-date="${c.dateKey}" data-course="${escapeHtml(c.course)}" data-section="${escapeHtml(c.section)}" class="px-2 py-1 text-[11px] font-bold rounded-lg ${isCompleted ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'} border border-slate-200 dark:border-slate-600 transition shadow-2xs cursor-pointer" title="${isCompleted ? 'Mark as Planned' : 'Mark as Completed'}">
                          ${isCompleted ? '✓ Done' : 'Mark Done'}
                        </button>
                      </div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <!-- Upcoming Milestones & Academic Horizon (Next 14 Days) -->
        <div class="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="text-lg">⭐</span>
              <h3 class="text-sm font-extrabold text-slate-900 dark:text-slate-100">Upcoming Academic Deadlines & Milestones</h3>
              <span class="text-[10px] font-semibold text-slate-400 dark:text-slate-500">(Next 14 Days)</span>
            </div>
            <button type="button" data-action="switchTab" data-tab="calendar" class="text-xs font-bold text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline">
              Full Calendar ➔
            </button>
          </div>

          ${stats.upcomingMilestones.length === 0 ? `
            <div class="text-center py-4 text-xs text-slate-400 dark:text-slate-500 italic">
              No exams or school milestones scheduled within the next 14 days.
            </div>
          ` : `
            <div class="space-y-2">
              ${stats.upcomingMilestones.slice(0, 6).map(m => {
                let badgeDays = `${m.diffDays}d left`;
                let badgeClass = 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
                if (m.diffDays === 0) {
                  badgeDays = 'Today';
                  badgeClass = 'bg-emerald-500 text-white font-black animate-pulse';
                } else if (m.diffDays === 1) {
                  badgeDays = 'Tomorrow';
                  badgeClass = 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 font-bold';
                }

                let icon = '📅';
                if (m.type === 'holiday' || m.isNoClass) icon = '🏖️';
                else if (m.type === 'exam') icon = '📝';
                else if (m.type === 'quiz') icon = '🎯';

                return `
                  <div data-action="jumpToCalendarFromDashboard" data-date="${m.dateKey}" class="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700/80 transition flex items-center justify-between gap-3 text-xs cursor-pointer group">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <span class="text-base shrink-0">${icon}</span>
                      <div class="min-w-0">
                        <div class="font-bold text-slate-800 dark:text-slate-200 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition truncate">
                          ${escapeHtml(m.title)}
                        </div>
                        <div class="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                          ${m.dateKey}
                        </div>
                      </div>
                    </div>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 border border-transparent ${badgeClass}">
                      ${badgeDays}
                    </span>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>

      <!-- RIGHT COLUMN: Section Analytics & Action Radar (5 cols on lg, 5 cols on xl) -->
      <div class="lg:col-span-5 space-y-4">
        
        <!-- Active Sections Performance & Pacing Overview -->
        <div class="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="text-lg">📊</span>
              <h3 class="text-sm font-extrabold text-slate-900 dark:text-slate-100">Course Sections Overview</h3>
            </div>
            <button type="button" data-action="switchTab" data-tab="gradebook" class="text-xs font-bold text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline">
              Gradebook ➔
            </button>
          </div>

          ${stats.sectionMetrics.length === 0 ? `
            <div class="text-center py-6 text-xs text-slate-400 dark:text-slate-500 italic">
              No course sections configured. Click "Manage Subjects" in the header to create your curriculum.
            </div>
          ` : `
            <div id="dashboard-sections-grid" class="space-y-2.5">
              ${stats.sectionMetrics.map(sec => {
                return `
                  <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800/90 transition-all space-y-2">
                    <div class="flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="font-black text-xs text-slate-900 dark:text-slate-100 flex items-center gap-1.5 flex-wrap">
                          <span class="px-2 py-0.5 rounded text-[11px] font-black ${sec.headerBg} text-white shadow-2xs">
                            ${escapeHtml(sec.course)} - ${escapeHtml(sec.section)}
                          </span>
                          <span class="text-[11px] text-slate-500 dark:text-slate-400 font-semibold truncate">
                            ${escapeHtml(sec.title)}
                          </span>
                        </div>
                      </div>
                      <span class="text-xs font-mono font-bold text-slate-700 dark:text-slate-300 shrink-0">
                        ${sec.studentCount} students
                      </span>
                    </div>

                    <!-- Meeting Pace Progress -->
                    <div class="space-y-1">
                      <div class="flex items-center justify-between text-[10.5px] text-slate-600 dark:text-slate-400 font-medium">
                        <span>Pacing: ${sec.conductedMeetings} / ${sec.totalMeetings} meetings</span>
                        <span class="font-mono font-bold text-slate-800 dark:text-slate-200">${sec.pacePct}%</span>
                      </div>
                      <div class="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 overflow-hidden">
                        <div class="bg-indigo-600 dark:bg-indigo-500 h-full rounded-full transition-all duration-300" style="width: ${sec.pacePct}%"></div>
                      </div>
                    </div>

                    <!-- Standing KPIs & Action Shortcuts -->
                    <div class="flex items-center justify-between text-xs pt-1 border-t border-slate-100 dark:border-slate-700/60">
                      <div class="flex items-center gap-2 text-[11px]">
                        <span class="text-slate-600 dark:text-slate-400">Avg: <strong class="text-slate-800 dark:text-slate-200 font-mono">${sec.avgGrade}%</strong></span>
                        <span class="text-slate-300 dark:text-slate-600">•</span>
                        <span class="text-slate-600 dark:text-slate-400">Pass: <strong class="font-mono ${sec.passRate >= 75 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}">${sec.passRate}%</strong></span>
                      </div>

                      <div class="flex items-center gap-1.5">
                        ${sec.atRiskCount > 0 ? `
                          <button type="button" data-action="jumpToSectionGradebook" data-section="${escapeHtml(sec.secKey)}" data-filter-atrisk="true" class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 hover:bg-rose-200 dark:bg-rose-950 dark:hover:bg-rose-900 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-800 cursor-pointer shadow-2xs transition" title="Filter ${sec.atRiskCount} at-risk students in Gradebook">
                            ${sec.atRiskCount} At-Risk
                          </button>
                        ` : ''}
                        <button type="button" data-action="jumpToSectionGradebook" data-section="${escapeHtml(sec.secKey)}" class="px-2 py-0.5 rounded text-[10px] font-bold bg-white dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 cursor-pointer shadow-2xs transition" title="Open Gradebook for this section">
                          View
                        </button>
                      </div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <!-- Instructor Action Radar / Needs Attention -->
        <div class="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
            <div class="flex items-center gap-2">
              <span class="text-lg">⚡</span>
              <h3 class="text-sm font-extrabold text-slate-900 dark:text-slate-100">Action Radar & Health Checks</h3>
            </div>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${stats.actionItems.length === 0 ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}">
              ${stats.actionItems.length === 0 ? 'All Clear' : `${stats.actionItems.length} Needs Attention`}
            </span>
          </div>

          ${stats.actionItems.length === 0 ? `
            <div class="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-center space-y-1.5">
              <div class="text-2xl">🎉</div>
              <h4 class="font-extrabold text-xs text-emerald-900 dark:text-emerald-200">All Academic Operations Healthy!</h4>
              <p class="text-[11px] text-emerald-700 dark:text-emerald-400">
                All upcoming lessons are planned, timetables are conflict-free, and student scores are within valid limits.
              </p>
            </div>
          ` : `
            <div class="space-y-2">
              ${stats.actionItems.map((item, idx) => `
                <div class="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 space-y-1.5 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[10px] font-black px-2 py-0.5 rounded-full border ${item.badgeClass}">
                      ${item.badge}
                    </span>
                    <button type="button" data-action="executeDashboardActionItem" data-item-idx="${idx}" class="text-[10px] font-bold text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline cursor-pointer">
                      ${item.actionLabel} ➔
                    </button>
                  </div>
                  <div class="font-bold text-slate-800 dark:text-slate-100 leading-tight">
                    ${item.icon} ${escapeHtml(item.title)}
                  </div>
                  <div class="text-[10.5px] text-slate-500 dark:text-slate-400">
                    ${escapeHtml(item.subtitle)}
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>

      </div>

    </div>
  `;

  // Attach dynamic action callbacks cache
  window._dashboardCurrentActionItems = stats.actionItems;
}

// Interactive Dashboard Action Handlers
function toggleMeetingCompletedFromDashboard(e, target, data) {
  const dateKey = data.date;
  const course = data.course;
  const section = data.section;
  if (!dateKey || !course || !section) return;

  const cellKey = `${dateKey}__${course}__${section}`;
  if (!plannerEntries[cellKey]) {
    plannerEntries[cellKey] = {
      topic: '',
      activity: '',
      type: 'Lecture',
      status: 'Completed',
      notes: ''
    };
  } else {
    plannerEntries[cellKey].status = (plannerEntries[cellKey].status === 'Completed') ? 'Planned' : 'Completed';
  }

  saveAppState(true);
  Render.views('lesson');
  renderDashboard();
  showToast(`Updated meeting status for ${course} (${section}) to ${plannerEntries[cellKey].status}!`);
}

function jumpToLessonFromDashboard(e, target, data) {
  const dateKey = data.date;
  const course = data.course;
  const section = data.section;
  if (!dateKey) return;
  jumpToMatrixDate(dateKey, course, section);
}

function jumpToSectionGradebook(e, target, data) {
  const sectionKey = data.section;
  const filterAtRisk = data.filterAtrisk === 'true';

  switchTab('gradebook');
  const secSelect = document.getElementById('gradebook-section-select');
  if (secSelect && sectionKey) {
    secSelect.value = sectionKey;
    if (typeof renderGradebook === 'function') renderGradebook();
  }

  if (filterAtRisk) {
    const roster = Array.isArray(studentRoster) ? studentRoster : [];
    const config = (typeof getGradingConfig === 'function') ? getGradingConfig(sectionKey) : null;
    const atRiskIds = [];
    roster.filter(s => s.section === sectionKey).forEach(s => {
      if (config && typeof calculateStudentGrade === 'function') {
        const res = calculateStudentGrade(s, config, sectionKey);
        const num = parseFloat(res.msu.grade);
        if (res.msu.status === 'Failed' || num > 3.00 || res.msu.grade === '5.00' || res.msu.grade === 'INC') {
          atRiskIds.push(s.id);
        }
      }
    });
    if (atRiskIds.length > 0 && typeof filterGradebookByCohort === 'function') {
      filterGradebookByCohort(atRiskIds, 'At-Risk Students');
    }
  }
}

function jumpToCalendarFromDashboard(e, target, data) {
  const dateKey = data.date;
  switchTab('calendar');
  if (dateKey && Array.isArray(msuCalendarEvents)) {
    const idx = msuCalendarEvents.findIndex(ev => ev.dateKey === dateKey);
    if (idx >= 0 && typeof jumpToCalendarEvent === 'function') {
      jumpToCalendarEvent(idx);
    }
  }
}

function triggerBackupFromDashboard() {
  if (typeof exportDataJSON === 'function') {
    exportDataJSON();
  } else if (typeof triggerBackupFromReminder === 'function') {
    triggerBackupFromReminder();
  }
}

function executeDashboardActionItem(e, target, data) {
  const idx = parseInt(data.itemIdx, 10);
  if (window._dashboardCurrentActionItems && window._dashboardCurrentActionItems[idx]) {
    const item = window._dashboardCurrentActionItems[idx];
    if (typeof item.actionFn === 'function') {
      item.actionFn();
    }
  }
}

// Global exposures
if (typeof window !== 'undefined') {
  window.calculateDashboardStats = calculateDashboardStats;
  window.renderDashboard = renderDashboard;
  window.toggleMeetingCompletedFromDashboard = toggleMeetingCompletedFromDashboard;
  window.jumpToLessonFromDashboard = jumpToLessonFromDashboard;
  window.jumpToSectionGradebook = jumpToSectionGradebook;
  window.jumpToCalendarFromDashboard = jumpToCalendarFromDashboard;
  window.triggerBackupFromDashboard = triggerBackupFromDashboard;
  window.executeDashboardActionItem = executeDashboardActionItem;
}

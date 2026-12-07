-- =============================================================================
-- 003: Multi-Instructor Support, Cross-Tenant RLS Hardening, & Atomic Publish
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extend faculty_accounts for multi-instructor admin management
-- -----------------------------------------------------------------------------
ALTER TABLE public.faculty_accounts
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'faculty',
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'faculty_accounts_role_check'
      AND conrelid = 'public.faculty_accounts'::regclass
  ) THEN
    ALTER TABLE public.faculty_accounts
      ADD CONSTRAINT faculty_accounts_role_check
      CHECK (role IN ('admin', 'faculty'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'faculty_accounts_email_domain_check'
      AND conrelid = 'public.faculty_accounts'::regclass
  ) THEN
    ALTER TABLE public.faculty_accounts
      ADD CONSTRAINT faculty_accounts_email_domain_check
      CHECK (email ~ '^[^\s@]+@msugensan\.edu\.ph$');
  END IF;
END $$;

-- Promote primary department admin
UPDATE public.faculty_accounts
SET role = 'admin', is_active = true
WHERE email = 'johnfrancis.pedroso@msugensan.edu.ph';

-- Allow authenticated users to issue writes (strictly gated by admin RLS below)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.faculty_accounts TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Add instructor attribution columns to published_sections
-- -----------------------------------------------------------------------------
ALTER TABLE public.published_sections
  ADD COLUMN IF NOT EXISTS instructor_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS instructor_email text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'published_sections_instructor_email_check'
      AND conrelid = 'public.published_sections'::regclass
  ) THEN
    ALTER TABLE public.published_sections
      ADD CONSTRAINT published_sections_instructor_email_check
      CHECK (
        instructor_email = ''
        OR (instructor_email = lower(instructor_email) AND instructor_email ~ '^[^\s@]+@msugensan\.edu\.ph$')
      );
  END IF;
END $$;

-- Backfill instructor_email from privacy_settings where present
UPDATE public.published_sections
SET instructor_email = lower(trim(privacy_settings ->> 'instructorEmail'))
WHERE instructor_email = ''
  AND coalesce(privacy_settings ->> 'instructorEmail', '') ~* '^[^\s@]+@msugensan\.edu\.ph$';

-- -----------------------------------------------------------------------------
-- 3. Security helper functions (SECURITY DEFINER to safely verify auth.users
--    email confirmation and avoid recursive RLS on faculty_accounts)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_verified_institutional_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = (SELECT auth.uid())
      AND u.email_confirmed_at IS NOT NULL
      AND lower(u.email) = lower((SELECT auth.jwt() ->> 'email'))
      AND lower(u.email) ~ '^[^\s@]+@msugensan\.edu\.ph$'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_faculty()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_verified_institutional_user()
    AND EXISTS (
      SELECT 1
      FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
        AND fa.is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.is_faculty_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_verified_institutional_user()
    AND EXISTS (
      SELECT 1
      FROM public.faculty_accounts fa
      WHERE fa.email = lower((SELECT auth.jwt() ->> 'email'))
        AND fa.is_active = true
        AND fa.role = 'admin'
    );
$$;

REVOKE ALL ON FUNCTION public.is_verified_institutional_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_faculty() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_faculty_admin() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_verified_institutional_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_faculty() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_faculty_admin() TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Hardened Row-Level Security Policies
-- -----------------------------------------------------------------------------

-- 4a. faculty_accounts: own-row read + admin full management
DROP POLICY IF EXISTS "Faculty can read own allowlist row" ON public.faculty_accounts;
CREATE POLICY "Faculty can read own allowlist row"
  ON public.faculty_accounts
  FOR SELECT
  TO authenticated
  USING (
    public.is_verified_institutional_user()
    AND email = lower((SELECT auth.jwt() ->> 'email'))
  );

DROP POLICY IF EXISTS "Admins manage faculty allowlist" ON public.faculty_accounts;
CREATE POLICY "Admins manage faculty allowlist"
  ON public.faculty_accounts
  FOR ALL
  TO authenticated
  USING (public.is_faculty_admin())
  WITH CHECK (public.is_faculty_admin());

-- 4b. published_sections: active faculty own rows + verified enrolled students
DROP POLICY IF EXISTS "Faculty manage own published sections" ON public.published_sections;
CREATE POLICY "Faculty manage own published sections"
  ON public.published_sections
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND public.is_active_faculty()
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND public.is_active_faculty()
  );

DROP POLICY IF EXISTS "Students read enrolled published sections" ON public.published_sections;
CREATE POLICY "Students read enrolled published sections"
  ON public.published_sections
  FOR SELECT
  TO authenticated
  USING (
    public.is_verified_institutional_user()
    AND EXISTS (
      SELECT 1 FROM public.student_records sr
      WHERE sr.section_id = published_sections.id
        AND sr.student_email = lower((SELECT auth.jwt() ->> 'email'))
    )
  );

-- 4c. student_records: active faculty own rows + MUST own target section_id (blocks cross-tenant IDOR)
DROP POLICY IF EXISTS "Faculty manage own student records" ON public.student_records;
CREATE POLICY "Faculty manage own student records"
  ON public.student_records
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND public.is_active_faculty()
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND public.is_active_faculty()
    AND EXISTS (
      SELECT 1 FROM public.published_sections ps
      WHERE ps.id = section_id
        AND ps.faculty_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "Students read only own records" ON public.student_records;
CREATE POLICY "Students read only own records"
  ON public.student_records
  FOR SELECT
  TO authenticated
  USING (
    public.is_verified_institutional_user()
    AND student_email = lower((SELECT auth.jwt() ->> 'email'))
  );

-- -----------------------------------------------------------------------------
-- 5. Atomic Transactional Publish RPC (SECURITY INVOKER so RLS is enforced)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.publish_section_snapshot(
  p_section jsonb,
  p_students jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_section_id uuid;
  v_section_key text;
  v_published_at timestamptz;
  v_inserted_count int := 0;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: active allowlisted faculty account required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_section IS NULL OR jsonb_typeof(p_section) <> 'object' THEN
    RAISE EXCEPTION 'Invalid section payload.'
      USING ERRCODE = '22023';
  END IF;

  IF p_students IS NULL OR jsonb_typeof(p_students) <> 'array' THEN
    RAISE EXCEPTION 'Invalid students payload.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.published_sections (
    faculty_user_id,
    semester_key,
    school_name,
    school_logo,
    instructor_name,
    instructor_email,
    course_code,
    course_title,
    section_name,
    section_key,
    color_theme,
    grading_config,
    grading_scale,
    privacy_settings,
    section_stats,
    subject_stats,
    published_at
  )
  VALUES (
    v_uid,
    coalesce(nullif(trim(p_section ->> 'semester_key'), ''), 'Current Semester'),
    coalesce(nullif(trim(p_section ->> 'school_name'), ''), 'University Faculty Portal'),
    coalesce(p_section ->> 'school_logo', ''),
    coalesce(trim(p_section ->> 'instructor_name'), ''),
    lower(coalesce(trim(p_section ->> 'instructor_email'), '')),
    trim(p_section ->> 'course_code'),
    coalesce(nullif(trim(p_section ->> 'course_title'), ''), trim(p_section ->> 'course_code')),
    trim(p_section ->> 'section_name'),
    trim(p_section ->> 'section_key'),
    coalesce(nullif(trim(p_section ->> 'color_theme'), ''), 'blue'),
    coalesce(p_section -> 'grading_config', '{"categories":[]}'::jsonb),
    coalesce(p_section -> 'grading_scale', '[]'::jsonb),
    coalesce(p_section -> 'privacy_settings', '{}'::jsonb),
    coalesce(p_section -> 'section_stats', '{}'::jsonb),
    CASE
      WHEN p_section -> 'subject_stats' IS NULL OR p_section -> 'subject_stats' = 'null'::jsonb
        THEN NULL
      ELSE p_section -> 'subject_stats'
    END,
    v_now
  )
  ON CONFLICT (faculty_user_id, semester_key, section_key)
  DO UPDATE SET
    school_name      = EXCLUDED.school_name,
    school_logo      = EXCLUDED.school_logo,
    instructor_name  = EXCLUDED.instructor_name,
    instructor_email = EXCLUDED.instructor_email,
    course_code      = EXCLUDED.course_code,
    course_title     = EXCLUDED.course_title,
    section_name     = EXCLUDED.section_name,
    color_theme      = EXCLUDED.color_theme,
    grading_config   = EXCLUDED.grading_config,
    grading_scale    = EXCLUDED.grading_scale,
    privacy_settings = EXCLUDED.privacy_settings,
    section_stats    = EXCLUDED.section_stats,
    subject_stats    = EXCLUDED.subject_stats,
    published_at     = EXCLUDED.published_at
  RETURNING id, section_key, published_at
  INTO v_section_id, v_section_key, v_published_at;

  -- Replace student records atomically inside this transaction
  DELETE FROM public.student_records
  WHERE section_id = v_section_id
    AND faculty_user_id = v_uid;

  INSERT INTO public.student_records (
    section_id,
    faculty_user_id,
    student_id_number,
    student_email,
    first_name,
    last_name,
    status_override,
    scores,
    category_totals,
    weighted_total,
    official_grade,
    grade_status,
    section_rank,
    section_total,
    section_percentile,
    subject_rank,
    subject_total,
    subject_percentile,
    activity_rankings,
    published_at
  )
  SELECT
    v_section_id,
    v_uid,
    trim(r ->> 'student_id_number'),
    lower(trim(r ->> 'student_email')),
    trim(r ->> 'first_name'),
    trim(r ->> 'last_name'),
    nullif(trim(coalesce(r ->> 'status_override', '')), ''),
    coalesce(r -> 'scores', '{}'::jsonb),
    coalesce(r -> 'category_totals', '{}'::jsonb),
    coalesce((r ->> 'weighted_total')::numeric(6,2), 0),
    coalesce(nullif(trim(r ->> 'official_grade'), ''), '5.00'),
    coalesce(nullif(trim(r ->> 'grade_status'), ''), 'Active'),
    (r ->> 'section_rank')::int,
    (r ->> 'section_total')::int,
    (r ->> 'section_percentile')::numeric(5,1),
    (r ->> 'subject_rank')::int,
    (r ->> 'subject_total')::int,
    (r ->> 'subject_percentile')::numeric(5,1),
    coalesce(r -> 'activity_rankings', '{}'::jsonb),
    v_now
  FROM jsonb_array_elements(p_students) AS r;

  GET DIAGNOSTICS v_inserted_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'id', v_section_id,
    'section_key', v_section_key,
    'published_at', v_published_at,
    'student_count', v_inserted_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.publish_section_snapshot(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_section_snapshot(jsonb, jsonb) TO authenticated;

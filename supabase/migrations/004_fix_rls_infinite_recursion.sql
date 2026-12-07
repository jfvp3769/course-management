-- =============================================================================
-- 004: Fix Mutual RLS Infinite Recursion Between student_records & published_sections
-- =============================================================================
-- Previously:
--   - student_records ("Faculty manage own student records" WITH CHECK) queried
--     public.published_sections.
--   - published_sections ("Students read enrolled published sections" SELECT)
--     queried public.student_records.
-- During INSERT/publish into student_records, Postgres evaluated both policies
-- and raised: `infinite recursion detected in policy for relation "student_records"`.
--
-- Fix: Move both cross-table checks into tightly-scoped SECURITY DEFINER helpers
-- in the unexposed `private` schema with explicit auth.uid() / auth.jwt() guards.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.owns_published_section(p_section_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.published_sections ps
      WHERE ps.id = p_section_id
        AND ps.faculty_user_id = (SELECT auth.uid())
    );
$$;

CREATE OR REPLACE FUNCTION private.is_enrolled_in_section(p_section_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.student_records sr
      WHERE sr.section_id = p_section_id
        AND sr.student_email = lower((SELECT auth.jwt() ->> 'email'))
    );
$$;

REVOKE ALL ON FUNCTION private.owns_published_section(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_enrolled_in_section(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION private.owns_published_section(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_enrolled_in_section(uuid) TO authenticated;

CREATE INDEX IF NOT EXISTS idx_student_records_section_email
  ON public.student_records (section_id, student_email);

DROP POLICY IF EXISTS "Students read enrolled published sections" ON public.published_sections;
CREATE POLICY "Students read enrolled published sections"
  ON public.published_sections
  FOR SELECT
  TO authenticated
  USING (
    (SELECT private.is_verified_institutional_user())
    AND private.is_enrolled_in_section(id)
  );

DROP POLICY IF EXISTS "Faculty manage own student records" ON public.student_records;
CREATE POLICY "Faculty manage own student records"
  ON public.student_records
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
    AND private.owns_published_section(section_id)
  );

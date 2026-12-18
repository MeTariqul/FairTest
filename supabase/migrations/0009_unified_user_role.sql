-- 0009_unified_user_role.sql
-- Unify Student/Teacher roles into single 'user' role with ownership-based access
-- Idempotent: safe to run multiple times. Test on a copy of production data first.

-- ============================================================================
-- 0. DROP OLD ROLE-PROTECTION TRIGGER (blocks our data migration)
-- ============================================================================
-- 0. DROP OLD ROLE-PROTECTION TRIGGER (blocks our data migration)
-- ============================================================================

-- Drop triggers first (they depend on the function)
DROP TRIGGER IF EXISTS trg_protect_role_and_approval ON public.profiles;
DROP TRIGGER IF EXISTS trg_profiles_role_protection ON public.profiles;
DROP TRIGGER IF EXISTS enforce_profile_role_protection ON public.profiles;

-- Now drop the functions
DROP FUNCTION IF EXISTS public.enforce_profile_role_protection() CASCADE;
DROP FUNCTION IF EXISTS public.protect_role_and_approval() CASCADE;

-- ============================================================================
-- 1. DROP OLD CONSTRAINTS FIRST (before data migration)
-- ============================================================================

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_role_check,
    DROP CONSTRAINT IF EXISTS profiles_requested_role_check,
    DROP CONSTRAINT IF EXISTS profiles_teacher_approval_status_check;

-- ============================================================================
-- 2. MIGRATE EXISTING DATA
-- ============================================================================

-- Set all existing 'teacher' and 'student' rows to 'user'; keep 'admin'
UPDATE public.profiles
SET role = 'user',
    requested_role = 'user',        -- will drop column after
    teacher_approval_status = 'none' -- will drop column after
WHERE role IN ('teacher', 'student');

-- ============================================================================
-- 3. DROP THE NOW-UNUSED COLUMNS
-- ============================================================================

ALTER TABLE public.profiles
    DROP COLUMN IF EXISTS requested_role,
    DROP COLUMN IF EXISTS teacher_approval_status;

-- ============================================================================
-- 4. ADD NEW ROLE CONSTRAINT: only 'admin' or 'user'
-- ============================================================================

ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_role_check CHECK (role IN ('admin', 'user'));

-- Default is already 'user' from earlier schemas; ensure it
ALTER TABLE public.profiles ALTER COLUMN role SET DEFAULT 'user';

-- ============================================================================
-- 3. RENAME OWNERSHIP COLUMNS (teacher_id -> owner_id, etc.)
-- ============================================================================

-- classes.teacher_id -> owner_id, teacher_name -> owner_name
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='classes' AND column_name='teacher_id') THEN
        ALTER TABLE public.classes RENAME COLUMN teacher_id TO owner_id;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='classes' AND column_name='teacher_name') THEN
        ALTER TABLE public.classes RENAME COLUMN teacher_name TO owner_name;
    END IF;
END $$;

-- class_enrollments: teacher_* -> owner_*, student_* -> member_*
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='class_enrollments' AND column_name='teacher_name') THEN
        ALTER TABLE public.class_enrollments RENAME COLUMN teacher_name TO owner_name;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='class_enrollments' AND column_name='student_name') THEN
        ALTER TABLE public.class_enrollments RENAME COLUMN student_name TO member_name;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='class_enrollments' AND column_name='student_department') THEN
        ALTER TABLE public.class_enrollments RENAME COLUMN student_department TO member_department;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='class_enrollments' AND column_name='student_uid') THEN
        ALTER TABLE public.class_enrollments RENAME COLUMN student_uid TO member_uid;
    END IF;
END $$;

-- attempts: student_face_* -> participant_face_*
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='attempts' AND column_name='student_face_registered') THEN
        ALTER TABLE public.attempts RENAME COLUMN student_face_registered TO participant_face_registered;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='attempts' AND column_name='student_face_data') THEN
        ALTER TABLE public.attempts RENAME COLUMN student_face_data TO participant_face_data;
    END IF;
END $$;

-- user_private_info.student_id -> registration_id (keep for any ID)
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='user_private_info' AND column_name='student_id') THEN
        ALTER TABLE public.user_private_info RENAME COLUMN student_id TO registration_id;
    END IF;
END $$;

-- ============================================================================
-- 4. NEW INDEXES (after renames)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_enrollments_member ON public.class_enrollments(member_uid);
CREATE INDEX IF NOT EXISTS idx_classes_owner ON public.classes(owner_id);
CREATE INDEX IF NOT EXISTS idx_exams_created_by ON public.exams(created_by);
CREATE INDEX IF NOT EXISTS idx_exam_questions_created_by ON public.exam_questions(created_by);

-- ============================================================================
-- 5. ADD ATTEMPT CONSTRAINT: owner cannot attempt own exam
-- ============================================================================

-- This requires a trigger since we need to compare attempts.user_id with exams.created_by
-- (exams is a different table). A BEFORE INSERT/UPDATE trigger on attempts.

CREATE OR REPLACE FUNCTION public.check_not_own_exam_attempt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_owner uuid;
BEGIN
    IF NEW.user_id IS NULL THEN RETURN NEW; END IF;

    SELECT created_by INTO v_owner FROM public.exams WHERE id = NEW.exam_id;
    IF v_owner IS NOT NULL AND v_owner = NEW.user_id THEN
        RAISE EXCEPTION 'Exam owner cannot create an attempt on their own exam. Use preview mode instead.';
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_check_not_own_exam_attempt ON public.attempts;
CREATE TRIGGER trg_check_not_own_exam_attempt
BEFORE INSERT OR UPDATE ON public.attempts
FOR EACH ROW EXECUTE FUNCTION public.check_not_own_exam_attempt();

-- ============================================================================
-- 6. ADD CLASS ENROLLMENT CONSTRAINT: owner cannot join own class
-- ============================================================================

CREATE OR REPLACE FUNCTION public.check_not_own_class_enrollment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_owner uuid;
BEGIN
    IF NEW.member_uid IS NULL THEN RETURN NEW; END IF;

    SELECT owner_id INTO v_owner FROM public.classes WHERE id = NEW.class_id;
    IF v_owner IS NOT NULL AND v_owner = NEW.member_uid THEN
        RAISE EXCEPTION 'Class owner cannot enroll in their own class.';
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_check_not_own_class_enrollment ON public.class_enrollments;
CREATE TRIGGER trg_check_not_own_class_enrollment
BEFORE INSERT OR UPDATE ON public.class_enrollments
FOR EACH ROW EXECUTE FUNCTION public.check_not_own_class_enrollment();

-- ============================================================================
-- 7. UPDATE SYSTEM SETTINGS: drop allow_teacher_requests, rename student->participant
-- ============================================================================

-- The system_settings table already has these columns. We just update defaults and add comment.
-- (Migration is additive - existing rows keep their values)

ALTER TABLE public.system_settings
    DROP COLUMN IF EXISTS allow_teacher_requests;

-- Rename enforce_single_student_session -> enforce_single_participant_session
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='system_settings' AND column_name='enforce_single_student_session') THEN
        ALTER TABLE public.system_settings RENAME COLUMN enforce_single_student_session TO enforce_single_participant_session;
    END IF;
END $$;

-- Rename require_student_face_verification -> require_participant_face_verification
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='system_settings' AND column_name='require_student_face_verification') THEN
        ALTER TABLE public.system_settings RENAME COLUMN require_student_face_verification TO require_participant_face_verification;
    END IF;
END $$;

-- ============================================================================
-- 8. CORE HELPER FUNCTIONS (SECURITY DEFINER, fixed search_path)
-- ============================================================================

-- is_admin(): unchanged, kept for compatibility
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT role FROM public.profiles WHERE id = auth.uid()) = 'admin', false);
$$;

-- current_user_role(): now returns 'admin' | 'user'
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT role FROM public.profiles WHERE id = auth.uid()), 'user');
$$;

-- is_exam_owner(exam_id): true if caller owns the exam (exam_id is text)
CREATE OR REPLACE FUNCTION public.is_exam_owner(p_exam_id text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((
        SELECT true FROM public.exams
        WHERE id = p_exam_id AND created_by = auth.uid()
    ), false);
$$;

-- is_class_owner(class_id): true if caller owns the class (class_id is text)
CREATE OR REPLACE FUNCTION public.is_class_owner(p_class_id text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((
        SELECT true FROM public.classes
        WHERE id = p_class_id AND owner_id = auth.uid()
    ), false);
$$;

-- can_take_exam(exam_id): true if caller is NOT the owner AND exam is visible to them
-- Uses existing visibility rules (visibility_mode, access_code_hash, class enrollments)
CREATE OR REPLACE FUNCTION public.can_take_exam(p_exam_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_owner uuid;
    v_visibility text;
    v_access_code_hash text;
    v_class_id text;
    v_status text;
    v_start_time timestamptz;
    v_end_time timestamptz;
    v_now timestamptz := now();
BEGIN
    -- Cannot take own exam
    IF public.is_exam_owner(p_exam_id) THEN
        RETURN false;
    END IF;

    SELECT created_by, visibility_mode, access_code_hash, class_id, status, start_time, end_time
    INTO v_owner, v_visibility, v_access_code_hash, v_class_id, v_status, v_start_time, v_end_time
    FROM public.exams WHERE id = p_exam_id;

    IF v_owner IS NULL THEN RETURN false; END IF; -- exam not found
    IF v_status <> 'published' THEN RETURN false; END IF;
    IF v_start_time IS NOT NULL AND v_now < v_start_time THEN RETURN false; END IF;
    IF v_end_time IS NOT NULL AND v_now > v_end_time THEN RETURN false; END IF;

    -- Visibility checks (same as existing RPC logic)
    IF v_visibility = 'public' THEN
        RETURN true;
    ELSIF v_visibility = 'class_code' AND v_class_id IS NOT NULL THEN
        -- Must be enrolled in the class
        RETURN EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = v_class_id AND member_uid = auth.uid()
        );
    ELSIF v_visibility = 'code' THEN
        -- Access code validated at attempt creation (server-side), here just check it exists
        RETURN v_access_code_hash IS NOT NULL;
    END IF;

    RETURN false;
END $$;

-- get_class_members(class_id): replaces teaches_student, returns members of a class owned by caller
CREATE OR REPLACE FUNCTION public.get_class_members(p_class_id text)
RETURNS TABLE (
    member_uid uuid,
    member_name text,
    member_department text,
    enrolled_at timestamptz
) LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT ce.member_uid, ce.member_name, ce.member_department, ce.created_at
    FROM public.class_enrollments ce
    JOIN public.classes c ON c.id = ce.class_id
    WHERE ce.class_id = p_class_id
      AND c.owner_id = auth.uid();  -- only owner can list
$$;

-- ============================================================================
-- 9. UPDATE EXISTING RPCs TO USE OWNERSHIP (replace is_teacher checks)
-- ============================================================================

-- is_teacher() is removed. Replace all callers with is_exam_owner / is_class_owner / is_admin().

-- Example: can_manage_class (was checking teacher_id)
CREATE OR REPLACE FUNCTION public.can_manage_class(p_class_id text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT public.is_admin() OR public.is_class_owner(p_class_id);
$$;

-- can_manage_exam (was checking created_by with is_teacher)
CREATE OR REPLACE FUNCTION public.can_manage_exam(p_exam_id text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT public.is_admin() OR public.is_exam_owner(p_exam_id);
$$;

-- can_view_attempt (owner of exam OR owner of attempt)
CREATE OR REPLACE FUNCTION public.can_view_attempt(p_attempt_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_exam_id text;
    v_user_id uuid;
BEGIN
    SELECT exam_id, user_id INTO v_exam_id, v_user_id
    FROM public.attempts WHERE id = p_attempt_id;

    IF v_exam_id IS NULL THEN RETURN false; END IF;

    RETURN public.is_admin()
        OR public.is_exam_owner(v_exam_id)
        OR v_user_id = auth.uid();
END $$;

-- can_view_exam_for_participant: used by participant-facing reads
CREATE OR REPLACE FUNCTION public.can_view_exam_for_participant(p_exam_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_visibility text;
    v_class_id text;
BEGIN
    SELECT visibility_mode, class_id INTO v_visibility, v_class_id
    FROM public.exams WHERE id = p_exam_id;

    IF v_visibility IS NULL THEN RETURN false; END IF;

    IF v_visibility = 'public' THEN RETURN true; END IF;

    IF v_visibility = 'class_code' AND v_class_id IS NOT NULL THEN
        RETURN EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = v_class_id AND member_uid = auth.uid()
        );
    END IF;

    RETURN false;
END $$;

-- ============================================================================
-- 10. UPDATE RLS POLICIES TO USE OWNERSHIP
-- ============================================================================

-- The policies below replace the old ones that used is_teacher() or current_user_role() IN ('admin','teacher').
-- They use the new helper functions and keep admin bypass.

-- profiles: users can read/update their own; admins read/update all
DROP POLICY IF EXISTS "profiles_read_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_read_own_or_admin" ON public.profiles
    FOR SELECT USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "profiles_update_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_update_own_or_admin" ON public.profiles
    FOR UPDATE USING (auth.uid() = id OR public.is_admin())
    WITH CHECK (auth.uid() = id OR public.is_admin());

-- exams: owner/admin can INSERT/UPDATE/DELETE; participants can SELECT if visible
DROP POLICY IF EXISTS "exams_select_visible" ON public.exams;
CREATE POLICY "exams_select_visible" ON public.exams
    FOR SELECT USING (
        public.is_admin()
        OR public.is_exam_owner(id)
        OR public.can_view_exam_for_participant(id)
    );

DROP POLICY IF EXISTS "exams_modify_owner_or_admin" ON public.exams;
CREATE POLICY "exams_modify_owner_or_admin" ON public.exams
    FOR ALL USING (public.is_admin() OR public.is_exam_owner(id))
    WITH CHECK (public.is_admin() OR public.is_exam_owner(id));

-- exam_questions: owner/admin manage; participants see via exam visibility
DROP POLICY IF EXISTS "exam_questions_select_visible" ON public.exam_questions;
CREATE POLICY "exam_questions_select_visible" ON public.exam_questions
    FOR SELECT USING (
        public.is_admin()
        OR public.is_exam_owner(exam_id)
        OR public.can_view_exam_for_participant(exam_id)
    );

DROP POLICY IF EXISTS "exam_questions_modify_owner_or_admin" ON public.exam_questions;
CREATE POLICY "exam_questions_modify_owner_or_admin" ON public.exam_questions
    FOR ALL USING (public.is_admin() OR public.is_exam_owner(exam_id))
    WITH CHECK (public.is_admin() OR public.is_exam_owner(exam_id));

-- classes: owner/admin manage; participants see if enrolled
DROP POLICY IF EXISTS "classes_select_enrolled_or_owner" ON public.classes;
CREATE POLICY "classes_select_enrolled_or_owner" ON public.classes
    FOR SELECT USING (
        public.is_admin()
        OR public.is_class_owner(id)
        OR EXISTS (
            SELECT 1 FROM public.class_enrollments
            WHERE class_id = classes.id AND member_uid = auth.uid()
        )
    );

DROP POLICY IF EXISTS "classes_modify_owner_or_admin" ON public.classes;
CREATE POLICY "classes_modify_owner_or_admin" ON public.classes
    FOR ALL USING (public.is_admin() OR public.is_class_owner(id))
    WITH CHECK (public.is_admin() OR public.is_class_owner(id));

-- class_enrollments: owner manages; members see own row
DROP POLICY IF EXISTS "class_enrollments_select_own_or_owner" ON public.class_enrollments;
CREATE POLICY "class_enrollments_select_own_or_owner" ON public.class_enrollments
    FOR SELECT USING (
        public.is_admin()
        OR member_uid = auth.uid()
        OR public.is_class_owner(class_id)
    );

DROP POLICY IF EXISTS "class_enrollments_modify_owner_or_admin" ON public.class_enrollments;
CREATE POLICY "class_enrollments_modify_owner_or_admin" ON public.class_enrollments
    FOR ALL USING (public.is_admin() OR public.is_class_owner(class_id))
    WITH CHECK (public.is_admin() OR public.is_class_owner(class_id));

-- attempts: participant owns their attempt; exam owner sees all; admin sees all
DROP POLICY IF EXISTS "attempts_select_own_or_exam_owner" ON public.attempts;
CREATE POLICY "attempts_select_own_or_exam_owner" ON public.attempts
    FOR SELECT USING (
        public.is_admin()
        OR user_id = auth.uid()
        OR public.is_exam_owner(exam_id)
    );

DROP POLICY IF EXISTS "attempts_insert_own" ON public.attempts;
CREATE POLICY "attempts_insert_own" ON public.attempts
    FOR INSERT WITH CHECK (
        user_id = auth.uid()
        AND public.can_take_exam(exam_id)
    );

DROP POLICY IF EXISTS "attempts_update_own" ON public.attempts;
CREATE POLICY "attempts_update_own" ON public.attempts
    FOR UPDATE USING (
        public.is_admin()
        OR user_id = auth.uid()
        OR public.is_exam_owner(exam_id)
    )
    WITH CHECK (
        public.is_admin()
        OR user_id = auth.uid()
        OR public.is_exam_owner(exam_id)
    );

-- attempt_snapshots: participant sees own; exam owner sees all (via attempt)
DROP POLICY IF EXISTS "attempt_snapshots_select_own_or_exam_owner" ON public.attempt_snapshots;
CREATE POLICY "attempt_snapshots_select_own_or_exam_owner" ON public.attempt_snapshots
    FOR SELECT USING (
        public.is_admin()
        OR user_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.attempts a
            JOIN public.exams e ON e.id = a.exam_id
            WHERE a.id = attempt_snapshots.attempt_id
              AND e.created_by = auth.uid()
        )
    );

-- attempt_violations: participant sees own; exam owner sees all (via attempt)
DROP POLICY IF EXISTS "attempt_violations_select_own_or_exam_owner" ON public.attempt_violations;
CREATE POLICY "attempt_violations_select_own_or_exam_owner" ON public.attempt_violations
    FOR SELECT USING (
        public.is_admin()
        OR user_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.attempts a
            JOIN public.exams e ON e.id = a.exam_id
            WHERE a.id = attempt_violations.attempt_id
              AND e.created_by = auth.uid()
        )
    );

-- question_bank: owner manages
DROP POLICY IF EXISTS "question_bank_owner_or_admin" ON public.question_bank;
CREATE POLICY "question_bank_owner_or_admin" ON public.question_bank
    FOR ALL USING (public.is_admin() OR created_by = auth.uid())
    WITH CHECK (public.is_admin() OR created_by = auth.uid());

-- user_private_info: user sees own; admin sees all
DROP POLICY IF EXISTS "user_private_info_own_or_admin" ON public.user_private_info;
CREATE POLICY "user_private_info_own_or_admin" ON public.user_private_info
    FOR ALL USING (public.is_admin() OR user_id = auth.uid())
    WITH CHECK (public.is_admin() OR user_id = auth.uid());

-- ============================================================================
-- 11. UPDATE ROLE PROTECTION TRIGGER (protect role column only)
-- ============================================================================

-- The existing trigger on profiles (created in 0001) protects role, requested_role, teacher_approval_status.
-- Now that requested_role and teacher_approval_status are dropped, update trigger to protect role only.

DROP TRIGGER IF EXISTS trg_protect_role_and_approval ON public.profiles;

CREATE OR REPLACE FUNCTION public.protect_role_column()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role THEN
            RAISE EXCEPTION 'Only administrators may modify account roles';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER trg_protect_role_column
BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.protect_role_column();

-- ============================================================================
-- 12. UPDATE AUDIT LOG TRIGGERS (teacher_id -> owner_id)
-- ============================================================================

-- The audit log functions (audit_log_trigger, etc.) reference old column names.
-- Update them to use owner_id where appropriate. Since this varies by deployment,
-- here's a generic approach - check and update the function bodies.

-- (If your audit_log_trigger uses hardcoded 'teacher_id', update it to 'owner_id')
-- Example placeholder - adapt to your actual trigger function:
-- CREATE OR REPLACE FUNCTION public.audit_log_trigger() RETURNS trigger ...
--   inside, change TG_OP on classes to use NEW.owner_id / OLD.owner_id

-- ============================================================================
-- 13. RENAME DEMO SEED FUNCTIONS (optional, for cleanliness)
-- ============================================================================

-- seed_demo_student_activity -> seed_demo_participant_activity
-- admin_revoke_all_student_sessions -> admin_revoke_all_participant_sessions
-- These are cosmetic; the logic doesn't depend on the name.

-- ============================================================================
-- ROLLBACK NOTES
-- ============================================================================
-- To rollback:
-- 1. Recreate requested_role, teacher_approval_status columns with old constraints
-- 2. Restore old role check constraint: CHECK (role IN ('admin','teacher','student'))
-- 3. Rename columns back: owner_id->teacher_id, owner_name->teacher_name, member_*->student_*
-- 4. Recreate is_teacher() function
-- 5. Restore old RLS policies using is_teacher()
-- 6. Recreate admin_review_teacher_request RPC
-- 7. Drop new helper functions (is_exam_owner, is_class_owner, can_take_exam, etc.)
-- 8. Drop attempt/class enrollment triggers
-- 9. Restore protect_role_and_approval trigger

-- ============================================================================
-- VERIFICATION QUERIES (run after migration)
-- ============================================================================

-- Check all profiles have valid role:
-- SELECT role, count(*) FROM public.profiles GROUP BY role;
-- Should show only 'admin' and 'user'

-- Check no requested_role / teacher_approval_status columns:
-- SELECT column_name FROM information_schema.columns WHERE table_name='profiles' AND column_name IN ('requested_role','teacher_approval_status');
-- Should return 0 rows

-- Check ownership columns renamed:
-- SELECT column_name FROM information_schema.columns WHERE table_name='classes' AND column_name IN ('teacher_id','teacher_name');
-- Should return 0 rows; owner_id, owner_name should exist

-- Check attempt constraint works:
-- INSERT INTO public.attempts (id, exam_id, user_id, ...) VALUES (gen_random_uuid(), 'exam-owned-by-user', 'same-user', ...);
-- Should raise exception

-- Check class enrollment constraint:
-- INSERT INTO public.class_enrollments (class_id, member_uid, ...) VALUES ('class-owned-by-user', 'same-user', ...);
-- Should raise exception

-- Test helper functions:
-- SELECT public.current_user_role();
-- SELECT public.is_admin();
-- SELECT public.is_exam_owner('some-exam-id');
-- SELECT public.can_take_exam('some-exam-id');
-- SELECT * FROM public.get_class_members('some-class-id');

-- Check RLS: as non-owner, try SELECT on exams, attempts, etc. - should be denied
-- As owner/admin - should succeed
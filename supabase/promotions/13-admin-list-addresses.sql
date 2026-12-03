-- ════════════════════════════════════════════════════════════════
--  قراءة عناوين العميل من الداشبورد
--
--  سياسة الجدول الوحيدة هي:   addresses_own: user_id = auth.uid()
--  يعني العميل نفسه بس. الموظف داخل بحساب تاني، فالاستعلام بيرجّع
--  قايمة فاضية — العنوان موجود في الداتابيز بس مش بيظهر في الفورم.
--
--  ده نقص قديم: لما عملنا admin_add_address عالجنا الإضافة ونسينا
--  القراءة. فالعنوان كان بيتحفظ وما يظهرش تاني.
--
--  بنعالجها بنفس أسلوب باقي دوال الأدمن — دالة بصلاحية أعلى ومقفولة
--  على is_staff() — بدل ما نوسّع سياسة الجدول نفسها على كل الموظفين.
--
--  آمن للتشغيل أكتر من مرة.
-- ════════════════════════════════════════════════════════════════

begin;

create or replace function public.admin_list_addresses(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select case when not public.is_staff() then '[]'::jsonb else coalesce(
    (select jsonb_agg(jsonb_build_object(
              'id', a.id, 'label', a.label,
              'lat', a.lat, 'lng', a.lng,
              'building', a.building, 'floor', a.floor,
              'apartment', a.apartment, 'landmark', a.landmark,
              'is_default', a.is_default)
            order by a.is_default desc nulls last, a.created_at)
     from public.addresses a
     where a.user_id = p_user_id),
    '[]'::jsonb) end;
$fn$;

revoke all on function public.admin_list_addresses(uuid) from public, anon;
grant execute on function public.admin_list_addresses(uuid) to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════
--  تعديل عنوان العميل من الداشبورد — بنفس قفل تطبيق العميل
--
--  جدول addresses ملك العميل ومشترك: التطبيق والداشبورد بيقروا من
--  نفس الصف. فأي تعديل بيظهر عند العميل فورًا — وده مقصود.
--
--  الخطر الحقيقي في العنوان اللي عليه طلب شغال:
--    • السائق بيلاحق الإحداثيات المحفوظة في الطلب (pickup_location)
--    • لكنه بيقرا العمارة والدور والشقة من صف العنوان الحي
--  يعني لو اتعدّل، هيسوق لمكان ويدوّر على وصف مكان تاني.
--
--  تطبيق العميل بيمنع ده من زمان (LOCK_WINDOW_DAYS = 7). الدالة دي
--  بتطبّق نفس القاعدة بالحرف على الداشبورد — على السيرفر مش في
--  المتصفح، عشان محدش يلف حواليها.
--
--  آمن للتشغيل أكتر من مرة.
-- ════════════════════════════════════════════════════════════════

begin;

-- ──────────────────────────────────────────────────────────────
--  1) أنهي عناوين مقفولة ولمين
--
--  الداشبورد بينادي عليها عشان يعطّل زرار التعديل ويقول السبب،
--  قبل ما الموظف يضغط ويتفاجأ.
-- ──────────────────────────────────────────────────────────────

create or replace function public.admin_address_locks(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select case when not public.is_staff() then '[]'::jsonb else coalesce(
    (select jsonb_agg(jsonb_build_object(
              'address_id', t.address_id,
              'order_number', t.order_number,
              'status', t.status))
     from (
       select distinct on (o.address_id)
              o.address_id, o.order_number, o.status
       from public.orders o
       where o.customer_id = p_user_id
         and o.address_id is not null
         and o.status not in ('delivered','cancelled','refunded')
         and o.created_at >= now() - interval '7 days'
       order by o.address_id, o.created_at desc
     ) t),
    '[]'::jsonb) end;
$fn$;

revoke all on function public.admin_address_locks(uuid) from public, anon;
grant execute on function public.admin_address_locks(uuid) to authenticated;


-- ──────────────────────────────────────────────────────────────
--  2) التعديل نفسه
--
--  بيرجّع:
--    { ok:false, reason:'locked', order_number:'#0056' }  لو عليه طلب شغال
--    { ok:false, reason:'not_found' | 'invalid_point' | 'not_allowed' }
--    { ok:true, in_zone:bool, distance_km:numeric }
--
--  الزون بيتفحص بعد التعديل لأن تحريك الدبوس ممكن يطلّعه بره التغطية.
--  بيحذّر ومابيمنعش — نفس سلوك إضافة العنوان.
-- ──────────────────────────────────────────────────────────────

create or replace function public.admin_update_address(
  p_address_id uuid,
  p_label      text,
  p_lat        numeric,
  p_lng        numeric,
  p_building   text default null,
  p_floor      text default null,
  p_apartment  text default null,
  p_landmark   text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_addr  record;
  v_lock  record;
  v_km    numeric;
  v_in    boolean;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select * into v_addr from public.addresses where id = p_address_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if p_lat is null or p_lng is null
     or abs(p_lat) > 90 or abs(p_lng) > 180
     or (p_lat = 0 and p_lng = 0)
     or coalesce(btrim(p_label), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_point');
  end if;

  -- نفس شرط تطبيق العميل بالحرف
  select o.order_number, o.status into v_lock
  from public.orders o
  where o.address_id = p_address_id
    and o.status not in ('delivered','cancelled','refunded')
    and o.created_at >= now() - interval '7 days'
  order by o.created_at desc
  limit 1;

  if found then
    return jsonb_build_object('ok', false, 'reason', 'locked',
                              'order_number', v_lock.order_number,
                              'status', v_lock.status);
  end if;

  update public.addresses set
    label     = btrim(p_label),
    lat       = p_lat,
    lng       = p_lng,
    building  = nullif(btrim(coalesce(p_building,  '')), ''),
    floor     = nullif(btrim(coalesce(p_floor,     '')), ''),
    apartment = nullif(btrim(coalesce(p_apartment, '')), ''),
    landmark  = nullif(btrim(coalesce(p_landmark,  '')), '')
  where id = p_address_id;

  v_in := public.is_point_in_zone(p_lat, p_lng);
  v_km := round(public._haversine_km(
            public._setting_num('laundry_lat', 30.0444)::float8,
            public._setting_num('laundry_lng', 31.2357)::float8,
            p_lat::float8, p_lng::float8)::numeric, 1);

  return jsonb_build_object('ok', true, 'in_zone', v_in, 'distance_km', v_km);
end;
$fn$;

revoke all on function public.admin_update_address(uuid,text,numeric,numeric,text,text,text,text)
  from public, anon;
grant execute on function public.admin_update_address(uuid,text,numeric,numeric,text,text,text,text)
  to authenticated;

commit;

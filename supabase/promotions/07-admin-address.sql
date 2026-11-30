-- ════════════════════════════════════════════════════════════════
--  إضافة عنوان لعميل من الداشبورد
--
--  سياسة جدول addresses بتقول user_id = auth.uid()، يعني كل واحد
--  يضيف لنفسه بس — فالأدمن ما كانش يقدر يضيف عنوان لعميل.
--
--  والداشبورد كمان ما كانش بيتحقق من نطاق التغطية، فكان ممكن
--  يتسجل أوردر لعنوان التطبيق نفسه بيرفضه.
--
--  الدالة دي بتعالج الاتنين: بتحفظ بصلاحية الموظف، وبترجّع
--  العنوان داخل النطاق ولا لأ مع المسافة عشان الداشبورد يحذّر.
-- ════════════════════════════════════════════════════════════════

create or replace function public.admin_add_address(
  p_user_id uuid, p_label text, p_lat numeric, p_lng numeric,
  p_building text default null, p_floor text default null,
  p_apartment text default null, p_landmark text default null
) returns jsonb language plpgsql security definer set search_path to 'public','extensions' as $$
declare v_id uuid; v_in boolean;
begin
  if not public.is_staff() then raise exception 'not_allowed'; end if;
  if nullif(btrim(p_label),'') is null then raise exception 'label_required'; end if;
  if not exists (select 1 from public.users where id = p_user_id and role = 'customer') then
    raise exception 'customer_not_found';
  end if;
  v_in := public._in_delivery_zone(p_lat::float8, p_lng::float8);
  insert into public.addresses (user_id,label,lat,lng,building,floor,apartment,landmark,is_default)
  values (p_user_id, btrim(p_label), p_lat, p_lng,
          nullif(btrim(coalesce(p_building,'')),''), nullif(btrim(coalesce(p_floor,'')),''),
          nullif(btrim(coalesce(p_apartment,'')),''), nullif(btrim(coalesce(p_landmark,'')),''),
          not exists (select 1 from public.addresses a where a.user_id = p_user_id))
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'in_zone', v_in,
    'distance_km', round(public._haversine_km(public._setting_num('laundry_lat',0),
                   public._setting_num('laundry_lng',0), p_lat::float8, p_lng::float8)::numeric,1));
end $$;

-- فحص نقطة من غير حفظ — للعناوين اللي اتسجلت قبل كده
create or replace function public.is_point_in_zone(p_lat numeric, p_lng numeric)
returns boolean language sql stable security definer set search_path to 'public','extensions'
as $$ select public._in_delivery_zone(p_lat::float8, p_lng::float8) $$;

revoke all on function public.admin_add_address(uuid,text,numeric,numeric,text,text,text,text) from public, anon;
grant execute on function public.admin_add_address(uuid,text,numeric,numeric,text,text,text,text) to authenticated;
revoke all on function public.is_point_in_zone(numeric,numeric) from public, anon;
grant execute on function public.is_point_in_zone(numeric,numeric) to authenticated;

-- ════════════════════════════════════════════════════════════════
--  حملة لأكتر من عميل
--
--  الجدول كان بياخد عميل واحد (customer_id). الإضافة دي بتخليه
--  يقبل قايمة عملاء. العمود القديم باقي زي ما هو عشان أي حملة
--  اتعملت قبل كده تفضل شغالة من غير ما نلمسها.
-- ════════════════════════════════════════════════════════════════

alter table public.promotions
  add column if not exists customer_ids uuid[];

comment on column public.promotions.customer_ids is
  'قايمة العملاء لما scope = customer. العمود القديم customer_id باقي للحملات الأقدم.';

-- الحملات القديمة: ننقل العميل الواحد للقايمة عشان كله يبقى بمنطق واحد
update public.promotions
   set customer_ids = array[customer_id]
 where scope = 'customer'
   and customer_id is not null
   and customer_ids is null;

-- الشرط القديم كان بيطلب customer_id. دلوقتي يكفي أي واحد منهم.
alter table public.promotions drop constraint if exists promo_scope_cust;
alter table public.promotions add constraint promo_scope_cust
  check (
    scope <> 'customer'
    or customer_id is not null
    or (customer_ids is not null and array_length(customer_ids, 1) > 0)
  );


-- ════════════════════════════════════════════════════════════════
--  تحديث الدالتين عشان يقروا القايمة كمان
-- ════════════════════════════════════════════════════════════════

create or replace function public.my_promotion(p_items_total numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid  uuid := auth.uid();
  v_p    record;
  v_disc numeric := 0;
begin
  if v_uid is null or coalesce(p_items_total, 0) <= 0 then
    return jsonb_build_object('discount', 0);
  end if;

  select pr.* into v_p
  from public.promotions pr
  where pr.is_active
    and now() >= pr.starts_at
    and now() <= pr.ends_at
    and (pr.scope = 'all'
         or (pr.scope = 'customer'
             and (pr.customer_id = v_uid or v_uid = any(coalesce(pr.customer_ids, '{}')))))
  order by
    (case when pr.type = 'percentage'
          then least(p_items_total * pr.value / 100, coalesce(pr.max_discount, 1e12))
          else least(pr.value, p_items_total) end) desc,
    pr.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('discount', 0);
  end if;

  if v_p.type = 'percentage' then
    v_disc := p_items_total * (v_p.value / 100);
    if coalesce(v_p.max_discount, 0) > 0 and v_disc > v_p.max_discount then
      v_disc := v_p.max_discount;
    end if;
  else
    v_disc := v_p.value;
  end if;
  v_disc := round(floor(least(v_disc, p_items_total) * 100 + 0.5) / 100, 2);

  return jsonb_build_object('discount', v_disc, 'name', v_p.name);
end;
$function$;

revoke all on function public.my_promotion(numeric) from public, anon;
grant execute on function public.my_promotion(numeric) to authenticated;


-- ════════════════════════════════════════════════════════════════
--  place_order_v2 بنفس التعديل
-- ════════════════════════════════════════════════════════════════

create or replace function public.place_order_v2(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_items jsonb; v_cart_total numeric; v_count integer; v_svcs text[];
  v_item jsonb; v_qty integer; v_svc text;
  v_lat0 float8; v_lng0 float8; v_base_fee numeric; v_max_km float8; v_per_km float8; v_base_km float8;
  v_addr_id uuid; v_addr_lat numeric; v_addr_lng numeric; v_addr_label text;
  v_del_lat numeric; v_del_lng numeric; v_del_label text; v_del_id uuid;
  v_dist float8; v_fee numeric;
  v_sub record; v_covered text[] := '{}'; v_remaining integer := 0; v_first_sub uuid;
  v_covered_count integer := 0; v_uncovered_count integer := 0; v_uncovered_total numeric := 0;
  v_use_sub boolean; v_actual_covered integer := 0; v_overflow integer := 0; v_overflow_total numeric := 0;
  v_left integer; v_take integer; v_i integer;
  v_items_total numeric; v_discount numeric := 0; v_total numeric;
  v_coupon record; v_coupon_id uuid; v_coupon_code text;
  -- ◄ جديد
  v_coupon_disc numeric := 0;
  v_promo record; v_promo_disc numeric := 0; v_promo_id uuid; v_promo_name text;
  v_label text;
  -- ►
  v_method text := coalesce(p->>'payment_method', 'cash');
  v_pay_status text := 'pending'; v_fully_covered boolean;
  v_is_sched boolean := coalesce((p->>'is_scheduled')::boolean, false); v_sched_at timestamptz;
  v_gift boolean := false;
  v_order_id uuid; v_order_number text;
  v_sub_avail integer; v_relevant integer; v_deduct integer; v_sub_svcs text[];
  v_min_items integer;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.users u where u.id = v_uid and nullif(trim(u.phone), '') is not null) then raise exception 'phone_required'; end if;
  if v_method not in ('cash', 'visa', 'e_wallet', 'instapay') then raise exception 'invalid_payment_method'; end if;

  select pi.items, pi.cart_total, pi.item_count, pi.services into v_items, v_cart_total, v_count, v_svcs
  from public._price_items(p->'items') pi;

  v_min_items := public._setting_num('min_order_items', 0)::integer;
  if v_min_items > 0 and v_count < v_min_items then
    raise exception 'min_items:%', v_min_items;
  end if;

  v_base_fee := public._setting_num('delivery_fee', 0);
  v_max_km := public._setting_num('max_zone_km', 30);
  v_per_km := public._setting_num('price_per_km', 2);
  v_base_km := public._setting_num('base_delivery_km', 5);
  v_lat0 := public._setting_num('laundry_lat', 30.0444);
  v_lng0 := public._setting_num('laundry_lng', 31.2357);

  begin
    v_addr_id := nullif(p->>'address_id', '')::uuid;
  exception when others then
    raise exception 'address_required';
  end;
  select a.lat, a.lng, a.label into v_addr_lat, v_addr_lng, v_addr_label
  from public.addresses a where a.id = v_addr_id and a.user_id = v_uid;
  if not found then raise exception 'address_required'; end if;

  v_fee := public._delivery_fee_for(v_addr_lat::float8, v_addr_lng::float8);
  if v_addr_lat is not null and v_addr_lng is not null then
    v_dist := public._haversine_km(v_lat0, v_lng0, v_addr_lat, v_addr_lng);
    if not public._in_delivery_zone(v_addr_lat::float8, v_addr_lng::float8) then
      raise exception 'out_of_zone';
    end if;
  end if;

  v_del_lat := v_addr_lat; v_del_lng := v_addr_lng; v_del_label := v_addr_label;
  begin
    v_del_id := nullif(p->>'delivery_address_id', '')::uuid;
  exception when others then
    v_del_id := null;
  end;
  if v_del_id is not null and v_del_id <> v_addr_id then
    select a.lat, a.lng, a.label into v_del_lat, v_del_lng, v_del_label
    from public.addresses a where a.id = v_del_id and a.user_id = v_uid;
    if not found then raise exception 'address_required'; end if;
    if v_del_lat is not null and v_del_lng is not null
       and not public._in_delivery_zone(v_del_lat::float8, v_del_lng::float8) then
      raise exception 'delivery_out_of_zone';
    end if;
  end if;

  for v_sub in
    select s.id, s.items_limit, s.items_used, pl.covered_services, pl.includes_all_services
    from public.subscriptions s left join public.plans pl on pl.id = s.plan_id
    where s.user_id = v_uid and s.status = 'active' and (s.end_date is null or s.end_date > current_date)
    order by s.created_at
    for update of s
  loop
    if v_sub.includes_all_services then
      v_covered := v_covered || v_svcs;
    else
      v_covered := v_covered || coalesce(v_sub.covered_services, array['wash', 'iron', 'wash_iron', 'dry_clean']::text[]);
    end if;
    v_remaining := v_remaining + greatest(0, coalesce(v_sub.items_limit, 0) - coalesce(v_sub.items_used, 0));
    if v_first_sub is null then v_first_sub := v_sub.id; end if;
  end loop;

  for v_item in select value from jsonb_array_elements(v_items) loop
    v_qty := (v_item->>'quantity')::integer;
    if (v_item->>'service_type') = any(v_covered) then
      v_covered_count := v_covered_count + v_qty;
    else
      v_uncovered_count := v_uncovered_count + v_qty;
      v_uncovered_total := v_uncovered_total + (v_item->>'price')::numeric * v_qty;
    end if;
  end loop;

  v_use_sub := v_first_sub is not null and v_remaining > 0 and v_covered_count > 0;
  if v_use_sub then
    v_actual_covered := least(v_covered_count, v_remaining);
    v_overflow := greatest(0, v_covered_count - v_remaining);
    v_left := v_overflow;
    v_i := jsonb_array_length(v_items) - 1;
    while v_i >= 0 and v_left > 0 loop
      v_item := v_items->v_i;
      if (v_item->>'service_type') = any(v_covered) then
        v_take := least((v_item->>'quantity')::integer, v_left);
        v_overflow_total := v_overflow_total + v_take * (v_item->>'price')::numeric;
        v_left := v_left - v_take;
      end if;
      v_i := v_i - 1;
    end loop;
  end if;

  v_fully_covered := v_use_sub and v_uncovered_count = 0 and v_overflow = 0;
  if v_fully_covered then v_fee := 0; end if;
  v_items_total := case when v_use_sub then v_uncovered_total + v_overflow_total else v_cart_total end;

  -- ════════════════════════════════════════════════════════════
  --  الكوبون  (نفس المنطق القديم بالظبط — بس بيتحسب لوحده
  --            في v_coupon_disc بدل ما يتحط في الخصم النهائي على طول)
  -- ════════════════════════════════════════════════════════════
  if nullif(trim(coalesce(p->>'coupon_code', '')), '') is not null then
    select * into v_coupon from public.coupons
    where code = upper(trim(p->>'coupon_code')) and is_active
    for update;
    if not found then raise exception 'coupon_invalid'; end if;
    if v_coupon.starts_at is not null and v_coupon.starts_at > now() then raise exception 'coupon_invalid'; end if;
    if v_coupon.expires_at is not null and v_coupon.expires_at < now() then raise exception 'coupon_expired'; end if;
    if coalesce(v_coupon.max_uses, 0) > 0
       and (select count(*) from public.orders o where o.coupon_id = v_coupon.id) >= v_coupon.max_uses then
      raise exception 'coupon_limit';
    end if;
    if coalesce(v_coupon.min_order_amount, 0) > 0 and v_items_total < v_coupon.min_order_amount then
      raise exception 'coupon_min:%', v_coupon.min_order_amount;
    end if;
    if (select count(*) from public.coupon_usage cu where cu.coupon_id = v_coupon.id and cu.user_id = v_uid)
       >= coalesce(v_coupon.per_user_limit, 1) then
      raise exception 'coupon_used';
    end if;
    if v_coupon.type = 'percentage' then
      v_coupon_disc := v_items_total * (v_coupon.value / 100);
      if coalesce(v_coupon.max_discount, 0) > 0 and v_coupon_disc > v_coupon.max_discount then
        v_coupon_disc := v_coupon.max_discount;
      end if;
    else
      v_coupon_disc := v_coupon.value;
    end if;
    v_coupon_disc := round(floor(least(v_coupon_disc, v_items_total) * 100 + 0.5) / 100, 2);
  end if;

  -- ════════════════════════════════════════════════════════════
  --  الحملة  ◄ جديد
  --  • الاشتراكات بره الخصم  →  بنتخطاها لو الأوردر على اشتراك
  --  • الخصم على v_items_total (الغسيل) — التوصيل v_fee مش داخل
  --  • لو فيه أكتر من حملة مطابقة، بناخد اللي بتدي خصم أكبر
  -- ════════════════════════════════════════════════════════════
  if not v_use_sub and v_items_total > 0 then
    select pr.* into v_promo
    from public.promotions pr
    where pr.is_active
      and now() >= pr.starts_at
      and now() <= pr.ends_at
      and (pr.scope = 'all'
           or (pr.scope = 'customer'
               and (pr.customer_id = v_uid or v_uid = any(coalesce(pr.customer_ids, '{}')))))
    order by
      (case when pr.type = 'percentage'
            then least(v_items_total * pr.value / 100, coalesce(pr.max_discount, 1e12))
            else least(pr.value, v_items_total) end) desc,
      pr.created_at desc
    limit 1;

    if found then
      if v_promo.type = 'percentage' then
        v_promo_disc := v_items_total * (v_promo.value / 100);
        if coalesce(v_promo.max_discount, 0) > 0 and v_promo_disc > v_promo.max_discount then
          v_promo_disc := v_promo.max_discount;
        end if;
      else
        v_promo_disc := v_promo.value;
      end if;
      v_promo_disc := round(floor(least(v_promo_disc, v_items_total) * 100 + 0.5) / 100, 2);
    end if;
  end if;

  -- ════════════════════════════════════════════════════════════
  --  الأكبر بس بياخده — مش الاتنين
  --  لو الكوبون خسر، ما بيتسجلش استخدام وبيفضل صالح للعميل
  -- ════════════════════════════════════════════════════════════
  if v_promo_disc > v_coupon_disc then
    v_discount := v_promo_disc;
    v_promo_id := v_promo.id;
    v_promo_name := v_promo.name;
    v_label := v_promo.name;
  elsif v_coupon_disc > 0 then
    v_discount := v_coupon_disc;
    v_coupon_id := v_coupon.id;
    v_coupon_code := v_coupon.code;
    v_label := 'كوبون ' || v_coupon.code;
  end if;

  v_total := round(greatest(0, v_items_total + v_fee - v_discount), 2);

  if v_fully_covered then
    v_method := 'cash';
    v_pay_status := 'confirmed';
  end if;

  if v_is_sched then
    begin
      v_sched_at := (p->>'scheduled_at')::timestamptz;
    exception when others then
      raise exception 'invalid_schedule';
    end;
    if v_sched_at is null or v_sched_at < now() - interval '5 minutes' then
      raise exception 'invalid_schedule';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('welcome_gift:' || v_uid::text));
  v_gift := coalesce((public._welcome_gift(v_uid)->>'eligible')::boolean, false);

  insert into public.orders (
    customer_id, service_type, items, items_count, subtotal, delivery_fee, total,
    payment_method, notes, status, payment_status, order_type, subscription_id, subscription_items,
    address_id, pickup_location, delivery_location, is_scheduled, scheduled_at, delivery_distance_km,
    gift_included, discount, coupon_id, coupon_code, promotion_id, discount_label
  ) values (
    v_uid, array_to_string(v_svcs, '+'), v_items, v_count, v_cart_total, v_fee, v_total,
    v_method, nullif(left(coalesce(p->>'notes', ''), 1000), ''),
    case when v_is_sched then 'scheduled' else 'pending' end, v_pay_status,
    case when v_use_sub then 'subscription' else 'regular' end,
    case when v_use_sub then v_first_sub end, v_actual_covered,
    v_addr_id,
    jsonb_build_object('lat', v_addr_lat, 'lng', v_addr_lng, 'label', v_addr_label),
    jsonb_build_object('lat', v_del_lat, 'lng', v_del_lng, 'label', v_del_label),
    v_is_sched, case when v_is_sched then v_sched_at end,
    case when v_dist is not null then floor(v_dist * 10 + 0.5) / 10 end,
    v_gift, v_discount, v_coupon_id, v_coupon_code, v_promo_id, v_label
  ) returning id, order_number into v_order_id, v_order_number;

  if v_use_sub then
    v_left := v_actual_covered;
    for v_sub in
      select s.id, s.items_limit, s.items_used, pl.covered_services, pl.includes_all_services
      from public.subscriptions s left join public.plans pl on pl.id = s.plan_id
      where s.user_id = v_uid and s.status = 'active' and (s.end_date is null or s.end_date > current_date)
      order by s.created_at
    loop
      exit when v_left <= 0;
      v_sub_avail := greatest(0, coalesce(v_sub.items_limit, 0) - coalesce(v_sub.items_used, 0));
      continue when v_sub_avail <= 0;
      v_sub_svcs := case when v_sub.includes_all_services then v_svcs
                         else coalesce(v_sub.covered_services, array['wash', 'iron', 'wash_iron', 'dry_clean']::text[]) end;
      select coalesce(sum((e->>'quantity')::integer), 0) into v_relevant
      from jsonb_array_elements(v_items) e where (e->>'service_type') = any(v_sub_svcs);
      v_deduct := least(v_left, v_sub_avail, v_relevant);
      if v_deduct > 0 then
        update public.subscriptions set items_used = items_used + v_deduct where id = v_sub.id;
        v_left := v_left - v_deduct;
      end if;
    end loop;
  end if;

  -- الكوبون بيتسجل بس لو هو اللي فاز فعلا
  if v_coupon_id is not null then
    insert into public.coupon_usage (coupon_id, user_id, order_id, discount_amount)
    values (v_coupon_id, v_uid, v_order_id, v_discount);
    update public.coupons set used_count = (select count(*) from public.orders o where o.coupon_id = v_coupon_id)
    where id = v_coupon_id;
  end if;

  return jsonb_build_object(
    'id', v_order_id, 'order_number', v_order_number, 'total', v_total, 'subtotal', v_cart_total,
    'delivery_fee', v_fee, 'discount', v_discount, 'discount_label', v_label,
    'payment_status', v_pay_status, 'payment_method', v_method, 'gift_included', v_gift);
end;
$function$;

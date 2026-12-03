-- ════════════════════════════════════════════════════════════════
--  تعديل أصناف الطلب — من العميل ومن الداشبورد
--
--  المشكلة اللي بيحلها الملف ده:
--  الدالة الحالية بتثبّت *مبلغ* الخصم. فلو العميل ضاف قطعة على طلب
--  عليه خصم حملة، القطعة الجديدة بتتحسب بسعرها كامل.
--  مقاس على طلب حقيقي: 1233 بخصم 197.35 (16%)، وبعد إضافة 124
--  بقى 1357 بنفس الـ197.35 — يعني 14.54% بدل 16%.
--
--  هنا الخصم بيتحسب من جديد بقاعدته، فالقطع الجديدة بتاخد نصيبها.
--
--  مين يعدّل وإمتى:
--    العميل  — لحد ما السائق يستلم   (pending, assigned, arrived)
--    الموظف  — لحد «جاري المعالجة»   (+ picked_up, scheduled)
--
--  المالية مش بتتلمس: بتقرا total و discount، والمعادلة
--  subtotal + delivery_fee − discount = total محفوظة في كل مسار.
--
--  آمن للتشغيل أكتر من مرة.
-- ════════════════════════════════════════════════════════════════

begin;

-- ──────────────────────────────────────────────────────────────
--  1) تفصيل الخصم
--
--  discount رقم واحد، فمش ممكن نعرف جه منين عشان نعيد حسابه.
--  العمود ده بيحتفظ بالتفصيل. discount يفضل هو المجموع زي ما هو
--  بالظبط — فالمالية وتطبيق العميل والسائق ما يحسّوش بأي فرق.
-- ──────────────────────────────────────────────────────────────

alter table public.orders add column if not exists discount_parts jsonb;

comment on column public.orders.discount_parts is
  'تفصيل الخصم: {"promo":0,"coupon":0,"manual":0,"manual_pct":null}. '
  'العمود discount يفضل هو المجموع — ده للقراءة وإعادة الحساب بس.';


-- ──────────────────────────────────────────────────────────────
--  2) إعادة حساب الخصم على أصناف جديدة
--
--  • الحملة: من promotion_id المحفوظ على الطلب، بقاعدتها (نسبة لكل
--    خدمة أو نسبة موحدة أو مبلغ). بنستخدم حملة الطلب حتى لو خلصت —
--    الطلب بيتبع الحملة اللي اتعمل تحتها، وإلا تبقى نفس الفاتورة
--    فيها سعرين لنفس الصنف.
--  • الكوبون: بيفضل بمبلغه. اتستخدم مرة واحدة وخلاص.
--  • اليدوي: نسبة تتحسب من جديد، ومبلغ يفضل زي ما هو.
--  • طلب قديم من غير discount_parts: لو عليه حملة نعيد حسابها،
--    وإلا نسيب خصمه ثابت — عشان ما نغيّرش أرقام بأثر رجعي.
-- ──────────────────────────────────────────────────────────────

create or replace function public._recalc_discount(
  p_order_id    uuid,
  p_items       jsonb,
  p_items_total numeric
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $fn$
declare
  o          record;
  parts      jsonb;
  v_promo    numeric := 0;
  v_coupon   numeric := 0;
  v_manual   numeric := 0;
  v_pct      numeric;
  pr         record;
  v_total    numeric;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return jsonb_build_object('total', 0); end if;

  parts := o.discount_parts;

  -- ── الحملة ──
  if o.promotion_id is not null then
    select * into pr from public.promotions where id = o.promotion_id;
    if found then
      if pr.rates is not null then
        select coalesce(sum(
                 (e->>'price')::numeric * (e->>'quantity')::integer
                 * coalesce((pr.rates ->> (e->>'service_type'))::numeric, 0) / 100), 0)
          into v_promo
          from jsonb_array_elements(p_items) e;
      elsif pr.type = 'percentage' then
        v_promo := p_items_total * (pr.value / 100);
      else
        v_promo := pr.value;
      end if;
      if coalesce(pr.max_discount, 0) > 0 and v_promo > pr.max_discount then
        v_promo := pr.max_discount;
      end if;
      v_promo := round(floor(least(v_promo, p_items_total) * 100 + 0.5) / 100, 2);
    end if;
  end if;

  -- ── الكوبون: بمبلغه زي ما هو ──
  if parts ? 'coupon' then
    v_coupon := coalesce((parts->>'coupon')::numeric, 0);
  elsif parts is null and o.coupon_id is not null then
    v_coupon := coalesce(o.discount, 0);
  end if;

  -- ── اليدوي ──
  if parts is not null then
    v_pct := nullif(parts->>'manual_pct', '')::numeric;
    if v_pct is not null and v_pct > 0 then
      v_manual := round(p_items_total * least(v_pct, 100) / 100, 2);
    else
      v_manual := coalesce((parts->>'manual')::numeric, 0);
    end if;
  elsif o.promotion_id is null and o.coupon_id is null then
    -- طلب قديم بخصم يدوي بس: يفضل زي ما هو
    v_manual := coalesce(o.discount, 0);
  end if;

  v_total := round(least(v_promo + v_coupon + v_manual, p_items_total), 2);

  return jsonb_build_object(
    'promo', v_promo, 'coupon', v_coupon, 'manual', v_manual,
    'manual_pct', case when parts is null then null else parts->'manual_pct' end,
    'total', greatest(v_total, 0));
end;
$fn$;


-- ──────────────────────────────────────────────────────────────
--  3) تعديل أصناف الطلب — مسار واحد للعميل وللموظف
--
--  p_as_staff = true بيوسّع الحالات المسموحة لحد قبل «جاري المعالجة»
--  وبيشيل شرط إن الطلب بتاع الشخص اللي بينادي.
-- ──────────────────────────────────────────────────────────────

create or replace function public.edit_order_items_v2(
  p_order_id uuid,
  p_items    jsonb,
  p_as_staff boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_uid uuid := auth.uid();
  o record;
  v_items jsonb; v_cart numeric; v_count integer; v_svcs text[];
  v_fee numeric; v_total numeric; v_paid numeric;
  v_pay text; v_diff numeric := 0; v_due numeric := 0;
  v_disc jsonb; v_disc_total numeric;
  v_min integer;
  v_sub record; v_old_sub integer; v_avail integer; v_new_sub integer;
  v_over integer; v_over_total numeric := 0; v_left integer; v_i integer;
  v_item jsonb; v_take integer;
  v_allowed text[];
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_as_staff and not public.is_staff() then raise exception 'not_allowed'; end if;

  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if not p_as_staff and o.customer_id <> v_uid then raise exception 'order_not_found'; end if;

  -- الموظف لحد «جاري المعالجة»، والعميل لحد ما السائق يستلم
  v_allowed := case when p_as_staff
    then array['scheduled','pending','assigned','arrived','picked_up']
    else array['scheduled','pending','assigned','arrived'] end;
  if not (o.status = any(v_allowed)) then raise exception 'cannot_edit'; end if;

  select pi.items, pi.cart_total, pi.item_count, pi.services
    into v_items, v_cart, v_count, v_svcs
  from public._price_items(p_items) pi;

  v_min := public._setting_num('min_order_items', 0)::integer;
  if v_min > 0 and v_count < v_min then raise exception 'min_items:%', v_min; end if;

  v_fee := coalesce(o.delivery_fee, 0);
  v_new_sub := coalesce(o.subscription_items, 0);

  if o.subscription_id is not null then
    select * into v_sub from public.subscriptions where id = o.subscription_id for update;
    v_old_sub := coalesce(nullif(o.subscription_items, 0), o.items_count, 0);
    v_avail := greatest(0, coalesce(v_sub.items_limit,0) - coalesce(v_sub.items_used,0) + v_old_sub);
    v_new_sub := least(v_count, v_avail);
    v_over := v_count - v_new_sub;
    if v_over > 0 then
      v_left := v_over; v_i := jsonb_array_length(v_items) - 1;
      while v_i >= 0 and v_left > 0 loop
        v_item := v_items->v_i;
        v_take := least((v_item->>'quantity')::integer, v_left);
        v_over_total := v_over_total + v_take * (v_item->>'price')::numeric;
        v_left := v_left - v_take; v_i := v_i - 1;
      end loop;
      v_total := v_over_total + v_fee;
    else
      v_total := 0;
    end if;
    update public.subscriptions
       set items_used = greatest(0, items_used + (v_new_sub - v_old_sub))
     where id = o.subscription_id;
    v_disc := jsonb_build_object('promo',0,'coupon',0,'manual',0,'total',0);
  else
    -- ◄ الفرق عن النسخة القديمة: الخصم بيتحسب من جديد مش بيتجمّد
    v_disc := public._recalc_discount(p_order_id, v_items, v_cart);
    v_disc_total := coalesce((v_disc->>'total')::numeric, 0);
    v_total := greatest(0, v_cart + v_fee - v_disc_total);
  end if;
  v_total := round(v_total, 2);

  v_paid := case
    when o.payment_status = 'confirmed' then o.total
    when coalesce(o.price_difference, 0) > 0 then o.total - o.price_difference
  end;

  v_pay := o.payment_status;
  if v_paid is not null then
    if v_total > v_paid then
      v_pay := 'pending'; v_diff := v_total - v_paid; v_due := v_diff;
    else
      v_pay := 'confirmed';
    end if;
  end if;

  update public.orders set
    items = v_items, items_count = v_count, subtotal = v_cart,
    discount = coalesce((v_disc->>'total')::numeric, 0),
    discount_parts = v_disc - 'total',
    total = v_total,
    service_type = array_to_string(v_svcs, '+'),
    payment_status = v_pay, price_difference = v_diff,
    subscription_items = v_new_sub
  where id = p_order_id;

  -- العميل يعرف إن طلبه اتغيّر وبكام، من غير ما يفاجأ عند التسليم.
  -- الترجر على الجدول ده هو اللي بيبعت الـpush.
  if v_total <> o.total or v_count <> o.items_count then
    insert into public.notifications (user_id, title, body, type, data)
    values (o.customer_id, 'اتعدّل طلبك ' || o.order_number,
            case when v_count > o.items_count
                   then 'اتضافت قطع — '
                 when v_count < o.items_count
                   then 'اتشالت قطع — '
                 else '' end
            || 'عدد القطع ' || v_count || ' والإجمالي ' || to_char(v_total, 'FM999999990.00') || ' ج.م',
            'order',
            jsonb_build_object('order_id', p_order_id, 'order_number', o.order_number,
                               'total', v_total, 'items_count', v_count));
  end if;

  -- سجل التدقيق: مين عدّل، وإيه كان وإيه بقى
  insert into public.audit_logs (user_id, action, entity_type, entity_id, details)
  values (v_uid,
          case when p_as_staff then 'staff_edit_order_items' else 'customer_edit_order_items' end,
          'order', p_order_id,
          jsonb_build_object(
            'order_number', o.order_number,
            'before', jsonb_build_object('items', o.items, 'items_count', o.items_count,
                                         'subtotal', o.subtotal, 'discount', o.discount,
                                         'total', o.total),
            'after',  jsonb_build_object('items', v_items, 'items_count', v_count,
                                         'subtotal', v_cart,
                                         'discount', coalesce((v_disc->>'total')::numeric, 0),
                                         'total', v_total)));

  return jsonb_build_object(
    'total', v_total, 'subtotal', v_cart, 'items_count', v_count,
    'discount', coalesce((v_disc->>'total')::numeric, 0),
    'amount_to_pay', v_due, 'payment_status', v_pay);
end;
$fn$;

revoke all on function public.edit_order_items_v2(uuid, jsonb, boolean) from public, anon;
grant execute on function public.edit_order_items_v2(uuid, jsonb, boolean) to authenticated;


-- ──────────────────────────────────────────────────────────────
--  4) الدالة القديمة بتوجّه للجديدة
--
--  تطبيق العميل بينادي edit_order_items من غير ما يتغير فيه حاجة،
--  وبياخد إعادة حساب الخصم من غير تحديث للتطبيق.
-- ──────────────────────────────────────────────────────────────

create or replace function public.edit_order_items(p_order_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
begin
  return public.edit_order_items_v2(p_order_id, p_items, false);
end;
$fn$;

commit;

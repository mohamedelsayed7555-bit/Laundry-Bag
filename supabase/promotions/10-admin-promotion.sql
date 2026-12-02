-- ════════════════════════════════════════════════════════════════
--  خصم الحملة للطلبات اللي بتتعمل من الداشبورد
--
--  الطلب اللي بيتعمل من التطبيق بيعدّي على place_order_v2 فبياخد
--  خصم الحملة تلقائي. الطلب اللي بيتعمل من الداشبورد بيتكتب في
--  الجدول مباشرة، فمحدش بيسأل الحملة أصلاً — والنتيجة إن نفس
--  العميل بنفس السلة بيدفع رقمين مختلفين حسب مين كتب الطلب.
--
--  الدالة دي بتجاوب على نفس السؤال بس للموظف: «العميل ده بالسلة
--  دي خصمه كام؟». نفس الحساب بالحرف اللي في place_order_v2.
--
--  الفرق الوحيد عن my_promotion_items إنها بتاخد العميل كـparameter،
--  لأن اللي فاتح الداشبورد هو الموظف مش العميل.
--
--  الملف ده آمن للتشغيل أكتر من مرة.
-- ════════════════════════════════════════════════════════════════

begin;

create or replace function public.admin_promotion_items(
  p_customer_id uuid,
  p_items       jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $fn$
declare
  v_items jsonb;
  v_total numeric;
  v_p     record;
  v_one   numeric;
  v_disc  numeric := 0;
  v_name  text;
  v_id    uuid;
begin
  -- الموظفين بس. الدالة بتقرا الحملات نيابةً عن العميل، فمينفعش تبقى مفتوحة.
  if not public.is_staff() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  if p_customer_id is null then
    return jsonb_build_object('discount', 0);
  end if;

  -- سلة فاضية أو صنف مش معروف: ده حساب معاينة، مابنفشلش عليه
  begin
    select pi.items, pi.cart_total into v_items, v_total
    from public._price_items(p_items) pi;
  exception when others then
    return jsonb_build_object('discount', 0);
  end;

  if coalesce(v_total, 0) <= 0 then
    return jsonb_build_object('discount', 0);
  end if;

  for v_p in
    select pr.*
    from public.promotions pr
    where pr.is_active
      and now() >= pr.starts_at
      and now() <= pr.ends_at
      and (pr.scope = 'all'
           or (pr.scope = 'customer'
               and (pr.customer_id = p_customer_id
                    or p_customer_id = any(coalesce(pr.customer_ids, '{}')))))
    order by pr.created_at desc
  loop
    if v_p.rates is not null then
      select coalesce(sum(
               (e->>'price')::numeric
               * (e->>'quantity')::integer
               * coalesce((v_p.rates ->> (e->>'service_type'))::numeric, 0) / 100
             ), 0)
        into v_one
        from jsonb_array_elements(v_items) e;
    elsif v_p.type = 'percentage' then
      v_one := v_total * (v_p.value / 100);
    else
      v_one := v_p.value;
    end if;

    if coalesce(v_p.max_discount, 0) > 0 and v_one > v_p.max_discount then
      v_one := v_p.max_discount;
    end if;
    v_one := round(floor(least(v_one, v_total) * 100 + 0.5) / 100, 2);

    if v_one > v_disc then
      v_disc := v_one;
      v_name := v_p.name;
      v_id   := v_p.id;
    end if;
  end loop;

  return jsonb_build_object(
    'discount', v_disc,
    'name', coalesce(v_name, ''),
    'promotion_id', v_id,
    'items_total', v_total
  );
end;
$fn$;

revoke all on function public.admin_promotion_items(uuid, jsonb) from public, anon;
grant execute on function public.admin_promotion_items(uuid, jsonb) to authenticated;

commit;

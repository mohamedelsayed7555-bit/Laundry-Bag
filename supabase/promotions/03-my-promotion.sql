-- ════════════════════════════════════════════════════════════════
--  my_promotion(items_total)
--  بترجع للعميل الحملة اللي تنطبق عليه هو شخصيا دلوقتي + قيمة الخصم،
--  عشان السلة تعرض الرقم الصح قبل ما يطلب.
--
--  • مش بتكشف أي حملة لعميل مش مستحقها
--  • مش بتسجل ولا بتعدل أي حاجة (STABLE = قراءة بس)
--  • نفس منطق الحساب الموجود في place_order_v2 بالظبط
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
    and (pr.scope = 'all' or (pr.scope = 'customer' and pr.customer_id = v_uid))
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

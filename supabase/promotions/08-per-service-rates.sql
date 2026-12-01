-- ════════════════════════════════════════════════════════════════
--  خصم لكل خدمة على حدة
--
--  الحملة كانت بتاخد نسبة واحدة على الفاتورة كلها. دلوقتي تقدر
--  تحدد نسبة مختلفة لكل خدمة: تنظيف جاف 25، سجاد 15، كوي 20…
--  أي خدمة مش مكتوبة = مفيش عليها خصم.
--
--  اللي مابيتغيرش خالص:
--    • التوصيل بره الخصم
--    • الاشتراكات بره الخصم
--    • عرض الشنطة بره (دالة منفصلة place_bag_order)
--    • الكوبون والحملة: الأكبر بس هو اللي يتطبق
--    • أي حملة قديمة (rates فاضي) بتشتغل بنفس منطقها بالحرف
--
--  الملف ده آمن للتشغيل أكتر من مرة.
-- ════════════════════════════════════════════════════════════════

begin;

-- ──────────────────────────────────────────────────────────────
--  1) العمود الجديد + التحقق من شكله
-- ──────────────────────────────────────────────────────────────

alter table public.promotions add column if not exists rates jsonb;

comment on column public.promotions.rates is
  'نسبة لكل نوع خدمة، مثال {"dry_clean":25,"carpet":15}. فاضي = الحملة بنسبة موحدة.';

-- القيود في Postgres مابتقبلش subquery، فالتحقق جوه دالة immutable
create or replace function public._promo_rates_ok(r jsonb)
returns boolean
language sql
immutable
set search_path to 'public'
as $fn$
  select r is not null
     and jsonb_typeof(r) = 'object'
     and r <> '{}'::jsonb
     and not exists (
           select 1
           from jsonb_each(r) kv
           where jsonb_typeof(kv.value) <> 'number'
              or (kv.value)::numeric <= 0
              or (kv.value)::numeric > 100
         );
$fn$;

-- نوع تالت للحملة
alter table public.promotions drop constraint if exists promotions_type_check;
alter table public.promotions add constraint promotions_type_check
  check (type = any (array['percentage','fixed','per_service']));

-- حملة per_service قيمتها صفر لأن النسب جوه rates
alter table public.promotions drop constraint if exists promotions_value_check;
alter table public.promotions add constraint promotions_value_check
  check (case when type = 'per_service' then value = 0 else value > 0 end);

-- rates لازم تكون موجودة وسليمة مع per_service، وفاضية مع غيرها
alter table public.promotions drop constraint if exists promo_rates_shape;
alter table public.promotions add constraint promo_rates_shape
  check (
    case when type = 'per_service'
         then public._promo_rates_ok(rates)
         else rates is null
    end
  );


-- ──────────────────────────────────────────────────────────────
--  2) place_order_v2 — تعديل موضعي على الدالة الموجودة
--
--  مابنعيدش كتابة الدالة كلها عشان ما نفقدش أي تعديل اتعمل عليها
--  قبل كده. بناخد نصها من الداتابيز، نستبدل 3 مقاطع بالظبط،
--  ولو أي مقطع مالقيناهوش الملف كله بيقف ومفيش حاجة بتتغير.
-- ──────────────────────────────────────────────────────────────

do $patch$
declare
  v_src  text;
  v_new  text;
  v_a    text;
  v_b    text;
begin
  select prosrc into strict v_src
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'place_order_v2';

  -- النص متخزن بنهايات سطور ويندوز، بنوحّدها الأول
  v_new := replace(v_src, chr(13) || chr(10), chr(10));

  -- ── (أ) متغيرات جديدة ───────────────────────────────────────
  v_a := 'v_promo record; v_promo_disc numeric := 0; v_promo_id uuid; v_promo_name text;';
  v_b := v_a || E'\n  v_promo_one numeric; v_best_id uuid; v_best_name text;';
  if position(v_a in v_new) = 0 then
    raise exception 'المقطع (أ) مش موجود — الدالة اتغيرت، وقفنا من غير ما نلمس حاجة';
  end if;
  v_new := replace(v_new, v_a, v_b);

  -- ── (ب) اختيار الحملة وحساب خصمها ───────────────────────────
  v_a := E'if not v_use_sub and v_items_total > 0 then\n'
      || E'    select pr.* into v_promo\n'
      || E'    from public.promotions pr\n'
      || E'    where pr.is_active\n'
      || E'      and now() >= pr.starts_at\n'
      || E'      and now() <= pr.ends_at\n'
      || E'      and (pr.scope = ''all''\n'
      || E'           or (pr.scope = ''customer''\n'
      || E'               and (pr.customer_id = v_uid or v_uid = any(coalesce(pr.customer_ids, ''{}'')))))\n'
      || E'    order by\n'
      || E'      (case when pr.type = ''percentage''\n'
      || E'            then least(v_items_total * pr.value / 100, coalesce(pr.max_discount, 1e12))\n'
      || E'            else least(pr.value, v_items_total) end) desc,\n'
      || E'      pr.created_at desc\n'
      || E'    limit 1;\n'
      || E'\n'
      || E'    if found then\n'
      || E'      if v_promo.type = ''percentage'' then\n'
      || E'        v_promo_disc := v_items_total * (v_promo.value / 100);\n'
      || E'        if coalesce(v_promo.max_discount, 0) > 0 and v_promo_disc > v_promo.max_discount then\n'
      || E'          v_promo_disc := v_promo.max_discount;\n'
      || E'        end if;\n'
      || E'      else\n'
      || E'        v_promo_disc := v_promo.value;\n'
      || E'      end if;\n'
      || E'      v_promo_disc := round(floor(least(v_promo_disc, v_items_total) * 100 + 0.5) / 100, 2);\n'
      || E'    end if;\n'
      || E'  end if;';

  v_b := E'if not v_use_sub and v_items_total > 0 then\n'
      || E'    -- بنمر على كل حملة سارية ونحسب خصمها، والأكبر هو اللي يكسب.\n'
      || E'    -- الترتيب بالأحدث عشان لو اتساوى خصمين تكسب الأحدث، زي الأول بالظبط.\n'
      || E'    for v_promo in\n'
      || E'      select pr.*\n'
      || E'      from public.promotions pr\n'
      || E'      where pr.is_active\n'
      || E'        and now() >= pr.starts_at\n'
      || E'        and now() <= pr.ends_at\n'
      || E'        and (pr.scope = ''all''\n'
      || E'             or (pr.scope = ''customer''\n'
      || E'                 and (pr.customer_id = v_uid or v_uid = any(coalesce(pr.customer_ids, ''{}'')))))\n'
      || E'      order by pr.created_at desc\n'
      || E'    loop\n'
      || E'      if v_promo.rates is not null then\n'
      || E'        -- خصم لكل خدمة: كل سطر بنسبة خدمته، واللي خدمته مش في الحملة بصفر\n'
      || E'        select coalesce(sum(\n'
      || E'                 (e->>''price'')::numeric\n'
      || E'                 * (e->>''quantity'')::integer\n'
      || E'                 * coalesce((v_promo.rates ->> (e->>''service_type''))::numeric, 0) / 100\n'
      || E'               ), 0)\n'
      || E'          into v_promo_one\n'
      || E'          from jsonb_array_elements(v_items) e;\n'
      || E'      elsif v_promo.type = ''percentage'' then\n'
      || E'        v_promo_one := v_items_total * (v_promo.value / 100);\n'
      || E'      else\n'
      || E'        v_promo_one := v_promo.value;\n'
      || E'      end if;\n'
      || E'\n'
      || E'      if coalesce(v_promo.max_discount, 0) > 0 and v_promo_one > v_promo.max_discount then\n'
      || E'        v_promo_one := v_promo.max_discount;\n'
      || E'      end if;\n'
      || E'      v_promo_one := round(floor(least(v_promo_one, v_items_total) * 100 + 0.5) / 100, 2);\n'
      || E'\n'
      || E'      if v_promo_one > v_promo_disc then\n'
      || E'        v_promo_disc := v_promo_one;\n'
      || E'        v_best_id    := v_promo.id;\n'
      || E'        v_best_name  := v_promo.name;\n'
      || E'      end if;\n'
      || E'    end loop;\n'
      || E'  end if;';

  if position(v_a in v_new) = 0 then
    raise exception 'المقطع (ب) مش موجود — الدالة اتغيرت، وقفنا من غير ما نلمس حاجة';
  end if;
  v_new := replace(v_new, v_a, v_b);

  -- ── (ج) تسجيل الحملة الفايزة ────────────────────────────────
  v_a := E'    v_promo_id := v_promo.id;\n'
      || E'    v_promo_name := v_promo.name;\n'
      || E'    v_label := v_promo.name;';
  v_b := E'    v_promo_id := v_best_id;\n'
      || E'    v_promo_name := v_best_name;\n'
      || E'    v_label := v_best_name;';
  if position(v_a in v_new) = 0 then
    raise exception 'المقطع (ج) مش موجود — الدالة اتغيرت، وقفنا من غير ما نلمس حاجة';
  end if;
  v_new := replace(v_new, v_a, v_b);

  execute
    'create or replace function public.place_order_v2(p jsonb)' ||
    ' returns jsonb language plpgsql security definer' ||
    ' set search_path to ''public'' as $pov2$' || v_new || '$pov2$';
end
$patch$;


-- ──────────────────────────────────────────────────────────────
--  3) حساب الخصم للسلة قبل الطلب
--
--  الدالة القديمة my_promotion(numeric) باقية زي ما هي عشان أي
--  نسخة تطبيق لسه ماخدتش التحديث تفضل شغالة.
--  الجديدة بتاخد أصناف السلة وبتسعّرها على السيرفر بنفسها،
--  فالعميل ما يقدرش يبعت سعر من عنده.
-- ──────────────────────────────────────────────────────────────

create or replace function public.my_promotion_items(p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $fn$
declare
  v_uid   uuid := auth.uid();
  v_items jsonb;
  v_total numeric;
  v_p     record;
  v_one   numeric;
  v_disc  numeric := 0;
  v_name  text;
begin
  if v_uid is null then
    return jsonb_build_object('discount', 0);
  end if;

  -- سلة فاضية أو صنف مش معروف: معاينة بس، مابنفشلش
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
               and (pr.customer_id = v_uid or v_uid = any(coalesce(pr.customer_ids, '{}')))))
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
    end if;
  end loop;

  return jsonb_build_object('discount', v_disc, 'name', coalesce(v_name, ''));
end;
$fn$;

revoke all on function public.my_promotion_items(jsonb) from public, anon;
grant execute on function public.my_promotion_items(jsonb) to authenticated;

commit;

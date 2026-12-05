-- خصم الحملة يحسب السجاد والستائر بمساحتهم
--
-- حملة «لكل خدمة» بتحسب كل سطر: السعر × الكمية × نسبة الخدمة. ولما اتفصلت
-- المساحة عن الكمية (20261204000000) الكمية بقت عدد القطع، فالسطر اللي بيتباع
-- بالمتر بقى خصمه على سعر متر واحد بس. سلة ٤٨٧.٨٠ بحملة ٢٥٪ كانت بتدي ٥٤.٠٠
-- بدل ١٢١.٩٥.
--
-- الإصلاح: * coalesce(area_m2, 1) — السطر اللي مالوش مساحة بيتحسب زي ما هو
-- بالظبط، فالقطع العادية وكل الطلبات القديمة ما تتأثرش بحرف.
--
-- بنعدّل على التعريف الحالي اللي في الداتابيز نفسها بدل ما نعيد كتابة الدوال،
-- عشان ما يتغيرش أي حرف تاني فيها. ولو التغيير مش واحد بالظبط في أي دالة،
-- الترانزاكشن كلها بتقف.

do $mig$
declare
  v_name text;
  v_def  text;
  v_new  text;
  v_before integer;
  v_after  integer;
begin
  foreach v_name in array array['admin_promotion_items', 'my_promotion_items', 'place_order_v2'] loop
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    if v_def is null then
      raise exception 'الدالة % مش موجودة', v_name;
    end if;

    v_new := regexp_replace(
      v_def,
      '\* \(e->>''quantity''\)::integer(\s*)\* coalesce\(\((v_p|v_promo)\.rates',
      '* (e->>''quantity'')::integer\1* coalesce((e->>''area_m2'')::numeric, 1)\1* coalesce((\2.rates',
      'g');

    v_before := (length(v_def) - length(replace(v_def, 'area_m2', ''))) / length('area_m2');
    v_after  := (length(v_new) - length(replace(v_new, 'area_m2', ''))) / length('area_m2');
    if v_after - v_before <> 1 then
      raise exception 'التغيير في % مش واحد بالظبط (% ← %)', v_name, v_before, v_after;
    end if;

    execute v_new;
  end loop;
end
$mig$;

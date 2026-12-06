-- تعديل أصناف طلب كان بيضيّع خصم الحملة على السجاد والستائر.
--
-- خصم الحملة متكتب في أربع دوال. يوم ٢٠٢٦-١٢-٠٦ صلّحت تلاتة
-- (admin_promotion_items, my_promotion_items, place_order_v2) وفات مني
-- _recalc_discount، وهي اللي edit_order_items_v2 بتندهها. فالنتيجة إن الطلب
-- يتعمل بالخصم الصح، وأول ما حد يعدّل أي صنف فيه الخصم يرجع ناقص.
--
-- طلب #0036: سجادة ٥×٣ (١٥م² × ٥٥ = ٨٢٥) + بطانية ١٧٥ + جاكيت ١٤٠.
-- الصح ١٨٥.٠٠، واللي اتحسب ٦٩.٥٠ — لأن السجادة اتحسبت ٥٥ بدل ٨٢٥.
-- الفرق على حساب العميل: بيدفع ١١٥.٥٠ زيادة.
--
-- التعديل بالترقيع مش بإعادة كتابة الدالة: بناخد تعريفها من الداتابيز،
-- نغيّر السطر ده بس، ونتأكد إن عدد مرات area_m2 زاد واحد بالظبط قبل ما
-- نطبّق. كده مفيش أي سطر تاني في الدالة ممكن يتحرك من غير ما ناخد بالنا.

do $mig$
declare v_def text; v_new text; v_before integer; v_after integer;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = '_recalc_discount';
  if v_def is null then raise exception 'الدالة _recalc_discount مش موجودة'; end if;

  v_new := regexp_replace(
    v_def,
    '\* \(e->>''quantity''\)::integer(\s*)\* coalesce\(\(pr\.rates',
    '* (e->>''quantity'')::integer\1* coalesce((e->>''area_m2'')::numeric, 1)\1* coalesce((pr.rates',
    'g');

  v_before := (length(v_def) - length(replace(v_def, 'area_m2', ''))) / length('area_m2');
  v_after  := (length(v_new) - length(replace(v_new, 'area_m2', ''))) / length('area_m2');
  if v_after - v_before <> 1 then
    raise exception 'التغيير مش واحد بالظبط (% ← %)', v_before, v_after;
  end if;

  execute v_new;
end
$mig$;

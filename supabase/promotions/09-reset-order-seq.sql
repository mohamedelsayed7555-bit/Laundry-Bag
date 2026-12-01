-- ════════════════════════════════════════════════════════════════
--  إرجاع عدّاد أرقام الطلبات
--
--  اختبارات الخصم بالخدمة اتعملت جوه transaction مرجوع (rollback)،
--  فمفيش أوردر اتسجل — بس الـsequence في Postgres مابيرجعش مع الـrollback،
--  فالأرقام 43 لحد 47 اتحرقت من غير داعي.
--
--  الملف ده بيرجّع العدّاد لآخر رقم مستخدم فعلاً، وبشرط:
--  لو طلع إن فيه أوردر حقيقي برقم أكبر، مابيعملش حاجة خالص.
--
--  شغّله مرة واحدة ووقت مفيش أوردرات بتتعمل.
-- ════════════════════════════════════════════════════════════════

do $$
declare
  v_max int;
  v_seq bigint;
begin
  select coalesce(max(ltrim(order_number, '#')::int), 0) into v_max from public.orders;
  select last_value into v_seq from public.order_number_seq;

  if v_seq > v_max then
    perform setval('public.order_number_seq', greatest(v_max, 1), v_max > 0);
    raise notice 'العدّاد رجع من % لـ % — الطلب الجاي هيبقى #%',
      v_seq, v_max, lpad((v_max + 1)::text, 4, '0');
  else
    raise notice 'مفيش حاجة تتعمل: العدّاد % وآخر رقم مستخدم %', v_seq, v_max;
  end if;
end $$;

select last_value as "العدّاد دلوقتي",
       (select max(order_number) from public.orders) as "آخر رقم مستخدم"
from public.order_number_seq;

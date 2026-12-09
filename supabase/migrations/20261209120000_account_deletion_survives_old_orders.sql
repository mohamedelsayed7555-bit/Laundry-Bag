-- العميل مكانش يقدر يمسح حسابه لو عمل أي طلب توصيل عمره.
--
-- delete_my_account بتفحص إن مفيش طلب شغال، والفحص بيعدي. بعديها بسطور
-- بتعمل «delete from addresses where user_id = ...»، و orders.address_id
-- مربوط بالعناوين بـNO ACTION. وبما إن الطلبات بتفضل موجودة عن قصد (عشان
-- الماليه والتقارير)، فالعنوان بيفضل مقفول وبيطلع خطأ خام 23503 للعميل.
--
-- على الإنتاج يوم ٩ ديسمبر: ١٩٤ عميل الفحص بيسمحلهم، ٢٨ منهم كانوا
-- بيوقعوا في الخطأ ده. واللي بينجح معاهم أساساً هم اللي معندهمش طلبات.
--
-- الحل: العنوان اللي مفيش طلب عليه يتحذف زي الأول. واللي عليه طلب يتفضّى
-- من كل البيانات الشخصية ويفضل صفه موجود، فالطلب يفضل سليم والبيانات
-- الشخصية تروح فعلاً. label و lat و lng كلهم NOT NULL فبياخدوا قيم محيّدة.
--
-- وكمان: الدالة بتصفّر encrypted_password، وده كان بيشغّل
-- notify_password_changed فالعميل بياخد «تم تغيير كلمة السر — لو مش إنت
-- اللي غيّرتها كلّمنا فوراً» وهو بيمسح حسابه. التريجر بقى يتجاهل الحالة دي.
--
-- التعديل بالترقيع مش بإعادة كتابة: بناخد تعريف الدالة من الداتابيز،
-- نغيّر السطر المطلوب بس، ونتأكد إن التغيير حصل مرة واحدة بالظبط.

do $mig$
declare v_def text; v_new text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'delete_my_account';
  if v_def is null then raise exception 'delete_my_account مش موجودة'; end if;

  if position('delete from public.addresses where user_id = v_uid;' in v_def) = 0 then
    raise exception 'سطر حذف العناوين مش لقيته — الدالة اتغيرت';
  end if;

  v_new := replace(v_def,
    'delete from public.addresses where user_id = v_uid;',
    'delete from public.addresses a'                                      || e'\n' ||
    '   where a.user_id = v_uid'                                          || e'\n' ||
    '     and not exists (select 1 from public.orders o'                   || e'\n' ||
    '                      where o.address_id = a.id);'                    || e'\n' ||
    '  update public.addresses'                                           || e'\n' ||
    '     set label = ''عنوان محذوف'', lat = 0, lng = 0,'                  || e'\n' ||
    '         building = null, floor = null, apartment = null,'            || e'\n' ||
    '         gate = null, landmark = null, notes = null, is_default = false' || e'\n' ||
    '   where user_id = v_uid;');

  if v_new = v_def then raise exception 'الترقيع ماغيّرش حاجة'; end if;
  execute v_new;
end
$mig$;

do $mig$
declare v_def text; v_new text; v_anchor text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'notify_password_changed';
  if v_def is null then raise exception 'notify_password_changed مش موجودة'; end if;

  v_anchor := '  -- The first password an account ever has is the one it was created with.';
  if position(v_anchor in v_def) = 0 then
    raise exception 'مكان الإضافة مش لقيته — الدالة اتغيرت';
  end if;

  v_new := replace(v_def, v_anchor,
    '  -- حذف الحساب بيصفّر الباسوورد. ده مش تغيير كلمة سر، فمينفعش نبعت'  || e'\n' ||
    '  -- للعميل تحذير أمني وهو بيمسح حسابه.'                              || e'\n' ||
    '  if coalesce(new.encrypted_password, '''') = '''' then'              || e'\n' ||
    '    return new;'                                                      || e'\n' ||
    '  end if;'                                                            || e'\n' ||
    e'\n' || v_anchor);

  if v_new = v_def then raise exception 'الترقيع ماغيّرش حاجة'; end if;
  execute v_new;
end
$mig$;

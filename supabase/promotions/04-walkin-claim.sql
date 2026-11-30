-- ════════════════════════════════════════════════════════════════
--  ربط العميل المسجّل يدوياً بحسابه لما ينزّل التطبيق
--
--  المشكلة: العميل اللي بتسجله من الداشبورد بياخد حساب بإيميل وهمي
--  (walkin_…@cleano.local). لما ييجي ينزّل التطبيق ويكتب رقمه،
--  النظام بيقوله "الرقم مسجل بالفعل" ومفيش طريقة يوصل بيها لحسابه
--  لأن الإيميل مش بتاعه ومش هيستقبل رسالة استرجاع.
--
--  الحل: لو الرقم تبع حساب walk-in لسه محدش استخدمه، نحوّل الحساب
--  للعميل: إيميله الحقيقي وباسورده الجديد مكان الوهميين. نفس الـ id،
--  فكل أوردراته وفلوسه وكود العميل بتاعه بيفضلوا مكانهم.
--
--  ⚠️ الأمان — الربط بيحصل بشرطين لازم يتحققوا مع بعض:
--     1. الإيميل الحالي walkin_…@cleano.local  (يعني حساب وهمي)
--     2. العميل عمره ما دخل التطبيق  (last_sign_in_at فاضي)
--  أي حساب ليه مالك حقيقي محمي بالظبط زي دلوقتي ومستحيل يتحول.
-- ════════════════════════════════════════════════════════════════

-- ── 1) هل الرقم ده بتاع حساب يدوي ينفع يتحوّل؟ ─────────────────
--     بترد true/false بس — مش بترجع أي بيانات عن العميل.
create or replace function public.is_claimable_walkin(p_phone text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.users u
    join auth.users au on au.id = u.id
    where u.phone = btrim(p_phone)
      and u.role = 'customer'
      and u.email like 'walkin_%@cleano.local'
      and au.email like 'walkin_%@cleano.local'
      and au.last_sign_in_at is null
  );
$function$;

revoke all on function public.is_claimable_walkin(text) from public;
grant execute on function public.is_claimable_walkin(text) to anon, authenticated;


-- ── 2) تحويل الحساب للعميل ────────────────────────────────────
--     بتتنادى من التطبيق وقت التسجيل لما الرقم يطلع walk-in.
create or replace function public.claim_walkin_account(
  p_phone    text,
  p_email    text,
  p_password text,
  p_name     text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_id    uuid;
  v_email text := lower(btrim(p_email));
  v_phone text := btrim(p_phone);
begin
  if v_email = '' or p_password is null or length(p_password) < 8 then
    raise exception 'invalid_input';
  end if;

  -- القفل بيمنع إن اتنين يحاولوا ياخدوا نفس الرقم في نفس اللحظة
  perform pg_advisory_xact_lock(hashtext('claim_walkin:' || v_phone));

  select u.id into v_id
  from public.users u
  join auth.users au on au.id = u.id
  where u.phone = v_phone
    and u.role = 'customer'
    and u.email like 'walkin_%@cleano.local'
    and au.email like 'walkin_%@cleano.local'
    and au.last_sign_in_at is null
  for update of u;

  if v_id is null then
    raise exception 'not_claimable';
  end if;

  -- الإيميل الجديد لازم يكون متاح
  if exists (select 1 from auth.users where lower(email) = v_email and id <> v_id) then
    raise exception 'email_taken';
  end if;

  update auth.users
     set email              = v_email,
         encrypted_password = crypt(p_password, gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at         = now()
   where id = v_id;

  update public.users
     set email      = v_email,
         name       = coalesce(nullif(btrim(p_name), ''), name),
         updated_at = now()
   where id = v_id;

  return jsonb_build_object('ok', true, 'user_id', v_id);
end;
$function$;

revoke all on function public.claim_walkin_account(text, text, text, text) from public;
grant execute on function public.claim_walkin_account(text, text, text, text) to anon, authenticated;

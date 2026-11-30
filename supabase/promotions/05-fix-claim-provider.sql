-- ════════════════════════════════════════════════════════════════
--  إصلاح: الحساب المحوّل ما كانش بيعرف يسجل دخول
--
--  create_walkin_customer بتعمل الصف في auth.users من غير ما تملا
--  raw_app_meta_data ولا الحقول النصية اللي GoTrue بيقراها، فبعد
--  التحويل كان الدخول بيرجع "Database error querying schema".
--
--  الإصلاح: دالة التحويل تملا الناقص. الدالة القديمة ما اتلمستش.
-- ════════════════════════════════════════════════════════════════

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

  if exists (select 1 from auth.users where lower(email) = v_email and id <> v_id) then
    raise exception 'email_taken';
  end if;

  update auth.users
     set email              = v_email,
         encrypted_password = crypt(p_password, gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         -- GoTrue بيرفض الدخول من غير provider، وبيضرب خطأ schema لو
         -- الحقول النصية دي NULL بدل ما تكون فاضية
         raw_app_meta_data  = coalesce(raw_app_meta_data, '{}'::jsonb)
                              || jsonb_build_object('provider', 'email',
                                                    'providers', jsonb_build_array('email')),
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
                              || jsonb_build_object('name', coalesce(nullif(btrim(p_name), ''), ''),
                                                    'phone', v_phone),
         confirmation_token     = coalesce(confirmation_token, ''),
         recovery_token         = coalesce(recovery_token, ''),
         email_change           = coalesce(email_change, ''),
         email_change_token_new = coalesce(email_change_token_new, ''),
         updated_at             = now()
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


-- ── إصلاح الحساب اللي اتحوّل بالفعل في التجربة ───────────────
update auth.users au
   set raw_app_meta_data = coalesce(au.raw_app_meta_data, '{}'::jsonb)
                           || jsonb_build_object('provider','email',
                                                 'providers', jsonb_build_array('email')),
       confirmation_token     = coalesce(au.confirmation_token, ''),
       recovery_token         = coalesce(au.recovery_token, ''),
       email_change           = coalesce(au.email_change, ''),
       email_change_token_new = coalesce(au.email_change_token_new, ''),
       updated_at             = now()
  from public.users u
 where u.id = au.id
   and u.phone = '01500000099';

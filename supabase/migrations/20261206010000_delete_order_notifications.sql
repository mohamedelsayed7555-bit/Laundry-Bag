-- طلب بيتحذف لازم إشعاراته تتحذف معاه.
--
-- notifications بتخزّن الطلب في data->>'order_id'، مش عمود بـ FK، فمفيش
-- ON DELETE CASCADE يشيلها. بعد تنضيف الطلبات يوم ٢٠٢٦-١٢-٠٤ فضل ٢٨٥ إشعار
-- بيشاور على طلبات مش موجودة: العميل بيدوس على الإشعار فيلاقي «الطلب غير موجود».
-- وبما إن عدّاد الأرقام رجع لـ١، الأرقام القديمة دي هتتكرر، فالإشعار اليتيم
-- «طلب #0080» هيتلخبط مع طلب #0080 جديد حقيقي.
--
-- المقارنة بتتعمل نص لنص (old.id::text) عن قصد: كده مفيش أي cast لقيمة
-- جاية من jsonb، فأي قيمة مش uuid في المستقبل متكسرش حذف الطلب. و lower()
-- عشان uuid::text بيطلع حروف صغيرة، فلو حاجة كتبت الـid بحروف كبيرة
-- يفضل الإشعار يتحذف بدل ما يتسرّب كيتيم.

create or replace function public.delete_order_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.notifications
   where lower(data->>'order_id') = old.id::text;
  return old;
end;
$$;

drop trigger if exists on_order_deleted_clear_notifications on public.orders;
create trigger on_order_deleted_clear_notifications
  after delete on public.orders
  for each row execute function public.delete_order_notifications();

-- ════════════════════════════════════════════════════════════════
--  حملات الخصم  (الخطوة 1 من 2)
--  كل اللي هنا إضافات جديدة. مفيش حاجة قديمة بتتعدل ولا بتتمسح.
--  الدالة الشغالة place_order مش بتتلمس خالص في الملف ده.
-- ════════════════════════════════════════════════════════════════

-- ── جدول الحملات ───────────────────────────────────────────────
create table if not exists public.promotions (
  id            uuid primary key default gen_random_uuid(),
  name          text        not null,        -- الاسم اللي يظهر للعميل والسائق
  is_active     boolean     not null default true,
  starts_at     timestamptz not null,        -- من (تاريخ + وقت)
  ends_at       timestamptz not null,        -- لحد (تاريخ + وقت)
  type          text        not null check (type in ('percentage','fixed')),
  value         numeric     not null check (value > 0),     -- 50 = ٥٠٪  أو  50 = ٥٠ جنيه
  max_discount  numeric     check (max_discount is null or max_discount > 0),
  scope         text        not null default 'all' check (scope in ('all','customer')),
  customer_id   uuid        references public.users(id) on delete cascade,
  created_at    timestamptz not null default now(),

  constraint promo_window     check (ends_at > starts_at),
  constraint promo_pct_range  check (type <> 'percentage' or value <= 100),
  constraint promo_scope_cust check (scope <> 'customer' or customer_id is not null)
);

create index if not exists promotions_lookup_idx
  on public.promotions (is_active, starts_at, ends_at);

-- ── الصلاحيات: الأدمن والمحاسب بس ─────────────────────────────
alter table public.promotions enable row level security;

drop policy if exists promotions_admin_all on public.promotions;
create policy promotions_admin_all on public.promotions
  for all to authenticated
  using      (exists (select 1 from public.users u
                      where u.id = auth.uid() and u.role in ('admin','accountant')))
  with check (exists (select 1 from public.users u
                      where u.id = auth.uid() and u.role in ('admin','accountant')));

-- ── عمودين جداد على الأوردر ───────────────────────────────────
--  الاتنين nullable، يعني كل الأوردرات القديمة هتفضل زي ما هي بالظبط،
--  وأي كود قديم مش بيعرفهم هيكمل شغال عادي.
alter table public.orders add column if not exists promotion_id   uuid references public.promotions(id);
alter table public.orders add column if not exists discount_label text;

comment on column public.orders.promotion_id   is 'الحملة اللي اتطبقت على الأوردر - فاضي لو الخصم من كوبون أو مفيش خصم';
comment on column public.orders.discount_label is 'اسم الخصم اللي يتعرض للعميل والسائق';

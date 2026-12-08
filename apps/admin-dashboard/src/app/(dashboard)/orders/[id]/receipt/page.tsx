'use client'

/**
 * Receipt for a thermal printer, 80 mm roll.
 *
 * Windows renders the page as an image and sends that to the printer, so Arabic
 * comes out shaped and right-to-left without the codepage work raw ESC/POS would
 * need. Any 80 mm printer with a Windows driver prints it from the browser.
 *
 * Two copies print: the customer's, then the shop's - but as two separate print
 * jobs, not one job of two pages. Measured on the Xprinter XP-80: a two-page job
 * prints the first page whole and then, on the second, draws the rules and boxes
 * and drops the text. The same shop copy sent on its own came out complete.
 */

import { useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { SERVICE_TYPE_LABELS, type ServiceType } from '@cleano/shared-types'

const svc = (s: string) => SERVICE_TYPE_LABELS[s as ServiceType] ?? s
const money = (n: number) => Number(n ?? 0).toFixed(2)

// الاسم التجاري الكامل، على الورق بس. إعداد org_name في الداتابيز سايب زي ما
// هو لأن التطبيق وحاجات تانية شغالة عليه، والزيادة دي مطلوبة في الفاتورة وحدها.
const RECEIPT_BRAND = 'Laundry Bag Group'

const PAY_LABEL: Record<string, string> = {
  cash: 'كاش', visa: 'فيزا', e_wallet: 'محفظة', wallet: 'محفظة', instapay: 'إنستا باي',
}
const PAID_LABEL: Record<string, string> = {
  pending: 'غير مدفوع', confirmed: 'مدفوع', paid: 'مدفوع',
  failed: 'فشل الدفع', refunded: 'مسترد',
}

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [order, setOrder] = useState<any>(null)
  const [shop, setShop] = useState<{ phone: string }>({ phone: '' })
  // وحدة كل صنف من الكتالوج: متر مربع (سجاد) أو متر (ستائر) أو قطعة.
  // بتتجاب من الجدول مش من اسم الصنف، عشان الاسم ممكن يتغير.
  const [units, setUnits] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  // null = الاتنين على الشاشة. وقت الطباعة بنبعت نسخة واحدة في كل جوب.
  const [printing, setPrinting] = useState<'customer' | 'shop' | null>(null)

  useEffect(() => {
    ;(async () => {
      const [{ data: o, error: e }, { data: s }, { data: pr }] = await Promise.all([
        supabase.from('orders')
          .select('order_number, created_at, status, items, items_count, subtotal, discount, discount_label, delivery_fee, total, payment_method, payment_status, notes, order_type, gift_included, customer_id, address_id, customer:users!orders_customer_id_fkey(name, phone, customer_code)')
          .eq('id', id).single(),
        supabase.from('settings').select('key, value').in('key', ['contact_info']),
        supabase.from('prices').select('item_type, service_type, unit'),
      ])
      if (e || !o) { setError('مفيش طلب بالرقم ده'); return }
      // العنوان مابيتجابش بـ embed على addresses. سياسة الصف الوحيدة على الجدول
      // هي addresses_own (user_id = auth.uid())، ومفيش سياسة للستاف، والـ embed
      // في PostgREST هو left join — فالصف المحجوب بيرجع null من غير أي error.
      // النتيجة: العنوان مكانه كان فاضي في كل فاتورة. بناخده من
      // admin_list_addresses، وهي security definer وبتتأكد من is_staff() جوّه،
      // فمفيش أي تعديل على صلاحيات الجدول.
      let addr: any = null
      if (o.address_id && o.customer_id) {
        const { data: list } = await supabase.rpc('admin_list_addresses', { p_user_id: o.customer_id })
        addr = (Array.isArray(list) ? list : []).find((a: any) => a?.id === o.address_id) ?? null
      }
      setOrder({ ...o, address: addr })
      const raw = (k: string) => s?.find((r: any) => r.key === k)?.value
      const contact = raw('contact_info') as any
      setShop({ phone: String(contact?.phone ?? '') })
      setUnits(Object.fromEntries(
        (pr ?? []).map((r: any) => [`${r.item_type}|${r.service_type}`, r.unit ?? 'piece'])))
    })()
  }, [id])

  // الطباعة تبدأ لوحدها أول ما الفاتورة تبقى جاهزة على الشاشة
  useEffect(() => {
    if (!order) return
    const t = setTimeout(() => setPrinting('customer'), 400)
    return () => clearTimeout(t)
  }, [order])

  // جوب لكل نسخة: نرسم النسخة لوحدها، نطبع، ومانبدّلش غير لما الطباعة تخلص
  // فعلاً (afterprint) علشان مانغيّرش الصفحة والجوب الأول لسه بيتقرا.
  useEffect(() => {
    if (!printing) return
    let moved = false
    const next = () => {
      if (moved) return
      moved = true
      setPrinting(p => (p === 'customer' ? 'shop' : null))
    }
    // الاحتياطي ده لحالة واحدة بس: إن print() ماتفتحش أصلاً. أول ما الديالوج
    // يفتح بنلغيه — الديالوج بيقرا الصفحة لحظيًا، فلو بدّلنا النسخة وهو مفتوح
    // بيطبع النسخة الغلط ويبلع الجوب التاني.
    const fallback = setTimeout(next, 8000)
    const onBefore = () => clearTimeout(fallback)
    window.addEventListener('beforeprint', onBefore)
    window.addEventListener('afterprint', next)
    const start = setTimeout(() => window.print(), 300)
    return () => {
      window.removeEventListener('beforeprint', onBefore)
      window.removeEventListener('afterprint', next)
      clearTimeout(fallback)
      clearTimeout(start)
    }
  }, [printing])

  const when = useMemo(() => {
    if (!order) return ''
    return new Date(order.created_at).toLocaleString('ar-EG', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    })
  }, [order])

  if (error) {
    return <div className="p-8 text-center text-sm text-rose-600">{error}</div>
  }
  if (!order) {
    return <div className="p-8 text-center text-sm text-gray-400">جاري التحميل…</div>
  }

  const items: any[] = Array.isArray(order.items) ? order.items : []
  const addr = order.address
  const addrLine = [
    addr?.building && `عمارة ${addr.building}`,
    addr?.floor && `دور ${addr.floor}`,
    addr?.apartment && `شقة ${addr.apartment}`,
  ].filter(Boolean).join(' · ')
  // طلب المحل مالوش عنوان توصيل، وده صح. الفرق بينه وبين طلب توصيل ناقص
  // عنوانه لازم يبان، وإلا التحذير هيطلع على كل طلبات المحل بالغلط.
  const isWalkin = String(order.notes ?? '').includes('[من المحل]')
  const hasAddress = Boolean(addr?.label || addrLine || addr?.landmark)

  const Head = ({ copy }: { copy: string }) => (
    <div className="head">
      <div className="brand">{RECEIPT_BRAND}</div>
      <div className="sub">غسيل وكي من باب بيتك</div>
      {shop.phone && <div className="sub">{shop.phone}</div>}
      <div className="copy">{copy}</div>
    </div>
  )

  const Meta = ({ withPrices }: { withPrices: boolean }) => (
    <>
      <div className="rowline"><b>طلب {order.order_number}</b><span>{when}</span></div>
      <div className="rule" />
      <div className="kv"><span>العميل</span><b>{order.customer?.name ?? '—'}</b></div>
      <div className="kv"><span>الموبايل</span><b dir="ltr">{order.customer?.phone ?? '—'}</b></div>
      {order.customer?.customer_code && (
        <div className="kv"><span>الكود</span><b dir="ltr">{order.customer.customer_code}</b></div>
      )}
      {!isWalkin && (hasAddress ? (
        <div className="addr">
          <div className="addr-h">عنوان التوصيل</div>
          {addr?.label && <div className="addr-v">{addr.label}</div>}
          {addrLine && <div className="addr-s">{addrLine}</div>}
          {addr?.landmark && <div className="addr-s">علامة مميزة: {addr.landmark}</div>}
        </div>
      ) : (
        <div className="warn">⚠ طلب توصيل من غير عنوان مسجّل</div>
      ))}
      {withPrices && (
        <div className="kv"><span>الاستلام</span>
          <b>{isWalkin ? 'من المحل' : 'توصيل'}</b></div>
      )}
    </>
  )

  // السجاد بيتباع بالمتر المربع والستائر بالمتر، فعمود «عدد» فيهم مساحة مش
  // قطع. من غير الوحدة وسعرها العميل بيقرا «1.5» و«60.00» وماعرفش الرقم جه
  // منين، فبنكتب الوحدة جنب الرقم وسعر الوحدة تحت اسم الصنف.
  const UNIT_LABEL: Record<string, string> = { sqm: 'م²', meter: 'م' }

// نفس حساب السيرفر بالحرف: المساحة × عدد القطع، والإجمالي مقرّب لكل بند
// لوحده — عشان مجموع السطور المطبوعة يطلع نفس المطلوب اللي تحت بالقرش.
const units_ = (i: { quantity: number; area_m2?: number }) => (i.area_m2 ?? 1) * i.quantity
const lineTotal = (i: { price: number; quantity: number; area_m2?: number }) =>
  Math.round(i.price * units_(i) * 100) / 100

  const Lines = ({ withPrices }: { withPrices: boolean }) => (
    <table>
      <thead>
        <tr>
          <th className="l">الصنف</th>
          <th className="c">عدد</th>
          {withPrices && <th className="r">الإجمالي</th>}
        </tr>
      </thead>
      <tbody>
        {items.map((it, i) => {
          const u = UNIT_LABEL[units[`${it.name}|${it.service_type}`] ?? '']
          return (
            <tr key={i}>
              <td className="l">
                {/* «سجاد عادي (سعر المتر المربع)» بيلف لسطرين في كل بند، والجزء
                    اللي بين القوسين بقى مكرر وإحنا بنكتب سعر المتر تحته. شيله
                    وفّر 3.2 سم في فاتورة من 8 بنود. */}
                {u ? it.name.replace(/\s*\([^)]*\)\s*$/, '') : it.name}
                <small>
                  {svc(it.service_type)}{it.size ? ` · ${it.size}` : ''}
                  {withPrices && ` · ${Number(it.price)} ج.م${u ? `/${u}` : ' للقطعة'}`}
                </small>
              </td>
              {/* عمود «عدد» على بند بالمساحة بيقول المساحة المحسوبة فعلاً —
                  مساحة القطعة × عدد القطع — عشان العميل يضرب الرقم ده في سعر
                  المتر اللي تحت الاسم ويطلع نفس الإجمالي اللي قصاده. */}
              <td className="c">
                {u ? units_(it) : it.quantity}{u ? ` ${u}` : ''}
                {u && it.quantity > 1 ? <small>{it.quantity} قطع</small> : null}
              </td>
              {withPrices && <td className="r">{money(lineTotal(it))}</td>}
            </tr>
          )
        })}
      </tbody>
    </table>
  )

  return (
    <>
      {/* خارج styled-jsx عن قصد: @page لازم توصل للمتصفح زي ما هي */}
      <style dangerouslySetInnerHTML={{ __html: '@page { size: 72mm auto; margin: 0; }' }} />
      <div className="screen-only">
        <button onClick={() => setPrinting('customer')} className="btn">🖨️ اطبع</button>
        <button onClick={() => router.back()} className="btn ghost">رجوع</button>
      </div>

      {/* ───────── نسخة العميل ───────── */}
      {printing !== 'shop' && (
      <div className="receipt first">
        <Head copy="نسخة العميل" />
        <Meta withPrices />
        <div className="rule" />
        <Lines withPrices />
        <div className="rule" />

        <div className="kv"><span>إجمالي الخدمات</span><b>{money(order.subtotal)}</b></div>
        {Number(order.discount) > 0 && (
          <div className="kv disc">
            <span>{order.discount_label || 'خصم'}</span>
            <b>−{money(order.discount)}</b>
          </div>
        )}
        {Number(order.delivery_fee) > 0 && (
          <div className="kv"><span>توصيل</span><b>{money(order.delivery_fee)}</b></div>
        )}
        <div className="total"><span>المطلوب</span><b>{money(order.total)} ج.م</b></div>

        <div className="kv"><span>الدفع</span>
          <b>{PAY_LABEL[order.payment_method] ?? order.payment_method} — {PAID_LABEL[order.payment_status] ?? order.payment_status}</b>
        </div>
        {order.gift_included && <div className="gift">🎁 معاه هدية مجانية</div>}
        {order.notes && <div className="note box">{order.notes}</div>}

        <div className="foot">
          <div>عدد القطع: {order.items_count}</div>
          <div className="thanks">شكرًا لثقتك 🤍</div>
          {shop.phone && <div dir="ltr">{shop.phone}</div>}
        </div>
      </div>
      )}

      {/* ───────── نسخة المحل: نفس أرقام العميل، بتمشي مع الشنطة ───────── */}
      {printing !== 'customer' && (
      <div className="receipt">
        <Head copy="نسخة المحل" />
        <Meta withPrices />
        <div className="rule" />
        <Lines withPrices />
        <div className="rule" />

        <div className="kv"><span>إجمالي الخدمات</span><b>{money(order.subtotal)}</b></div>
        {Number(order.discount) > 0 && (
          <div className="kv disc">
            <span>{order.discount_label || 'خصم'}</span>
            <b>−{money(order.discount)}</b>
          </div>
        )}
        {Number(order.delivery_fee) > 0 && (
          <div className="kv"><span>توصيل</span><b>{money(order.delivery_fee)}</b></div>
        )}
        <div className="total"><span>المطلوب</span><b>{money(order.total)} ج.م</b></div>

        <div className="kv"><span>الدفع</span>
          <b>{PAY_LABEL[order.payment_method] ?? order.payment_method} — {PAID_LABEL[order.payment_status] ?? order.payment_status}</b>
        </div>
        <div className="kv"><span>عدد القطع</span><b>{order.items_count}</b></div>
        {order.gift_included && <div className="gift">🎁 هدية</div>}
        {order.notes && <div className="note box">{order.notes}</div>}
        <div className="foot"><div>{order.order_number}</div></div>
      </div>
      )}

      <style jsx global>{`
        html, body { background: #fff; }
        body { margin: 0; }

        /* مافيش قواعد قطع صفحات هنا عن قصد: كل نسخة بتتبعت في جوب لوحدها
           (شوف printing فوق)، فكل نسخة بتبدأ من أول صفحة جديدة أصلاً.
           avoid-page اتشال لأنه مابقاش بيعمل حاجة، وكان ممكن يرمي نسخة
           طويلة لصفحة تانية ويسيب الأولى فاضية. */
        .receipt {
          width: 68mm; margin: 0 auto; padding: 3mm 0;
          font-family: "Cairo", "Segoe UI", sans-serif;
          color: #000; direction: rtl; font-size: 11.5px; line-height: 1.32;
        }
        .head { text-align: center; margin-bottom: 2mm; }
        .brand { font-size: 17px; font-weight: 900; letter-spacing: -0.3px; }
        .sub { font-size: 10.5px; }
        .copy {
          margin-top: 1.6mm; display: inline-block; border: 1px solid #000;
          border-radius: 2mm; padding: 0.4mm 2.4mm; font-size: 10px; font-weight: 700;
        }
        .rule { border-top: 1px dashed #000; margin: 1.4mm 0; }
        .rowline { display: flex; justify-content: space-between; font-size: 12px; }
        .kv { display: flex; justify-content: space-between; gap: 3mm; }
        .kv span { color: #000; }
        .kv b { font-weight: 700; text-align: left; }
        .kv.disc b { font-weight: 900; }
        .note { font-size: 10px; margin-top: 0.6mm; }

        /* عنوان التوصيل: بلوك بعرض الورق كله. overflow-wrap عشان أي كلمة
           طويلة تتكسر جوه البرواز بدل ما تخرج بره حدود الـ٦٨ مم وتتقص. */
        .addr {
          border: 1px solid #000; border-radius: 1.5mm;
          padding: 1.2mm 2mm; margin-top: 1.4mm;
        }
        .addr-h { font-size: 9.5px; font-weight: 700; margin-bottom: 0.3mm; }
        .addr-v { font-size: 12.5px; font-weight: 900; line-height: 1.3; overflow-wrap: anywhere; }
        .addr-s { font-size: 10.5px; line-height: 1.35; overflow-wrap: anywhere; }
        .warn {
          border: 2px solid #000; border-radius: 1.5mm;
          padding: 1.6mm 2mm; margin-top: 1.4mm;
          text-align: center; font-weight: 900; font-size: 11.5px;
        }
        .note.box { border: 1px solid #000; border-radius: 1.5mm; padding: 1.2mm 2mm; margin-top: 2mm; font-size: 10.5px; }
        .gift { margin-top: 1.5mm; font-weight: 700; font-size: 11px; }

        table { width: 100%; border-collapse: collapse; }
        th { font-size: 10px; font-weight: 700; border-bottom: 1px solid #000; padding-bottom: 0.8mm; }
        td { padding: 0.7mm 0; vertical-align: top; font-size: 11.5px; }
        tbody tr + tr td { border-top: 1px dotted #999; }
        .l { text-align: right; }
        .c { text-align: center; width: 15mm; white-space: nowrap; }
        .r { text-align: left; width: 18mm; font-weight: 700; }
        td small { display: block; font-size: 9.5px; }

        .total {
          display: flex; justify-content: space-between; align-items: baseline;
          border-top: 2px solid #000; border-bottom: 2px solid #000;
          margin-top: 1.5mm; padding: 1.2mm 0; font-size: 14px; font-weight: 900;
        }
        .foot { text-align: center; margin-top: 2mm; font-size: 10px; }
        .thanks { font-weight: 700; font-size: 11.5px; margin: 1mm 0; }


        .screen-only { display: flex; gap: 8px; justify-content: center; padding: 12px; }
        .btn {
          background: #0f172a; color: #fff; border: 0; border-radius: 10px;
          padding: 8px 18px; font-size: 13px; font-weight: 600; cursor: pointer;
        }
        .btn.ghost { background: #e2e8f0; color: #0f172a; }
        @media print {
          .screen-only { display: none !important; }

          /* الفاتورة بتتعرض جوه شكل الداشبورد (شريط جانبي + هيدر فيه الجرس
             وزرار الدارك مود). دول مالهمش لازمة على ورق حراري، وكانوا بياكلوا
             أول سنتيمترين من كل فاتورة. بنخفيهم هنا، في صفحة الفاتورة لوحدها،
             علشان مانلمسش اللاي أوت اللي كل الصفحات التانية شغالة عليه. */
          aside, header { display: none !important; }

          /* وبنشيل الهوامش اللي كانت بتفسح للشريط الجانبي، والارتفاع الأدنى
             اللي كان بيمد الورقة من غير داعي. */
          main { padding: 0 !important; }
          body div { margin-right: 0 !important; margin-left: 0 !important; min-height: 0 !important; }
          .receipt { margin: 0 auto !important; }
        }
      `}</style>
    </>
  )
}

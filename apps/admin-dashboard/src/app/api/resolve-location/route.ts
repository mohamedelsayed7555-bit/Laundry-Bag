import { NextRequest, NextResponse } from 'next/server'

/**
 * Turns a Google Maps link into a point.
 *
 * A customer sends his location on WhatsApp as a short link (maps.app.goo.gl/…)
 * that carries no coordinates of its own; only the address it redirects to does.
 * So a short link is followed once, server-side, and the long URL is read.
 *
 * Nothing is stored and no key is involved: the route reads a public redirect and
 * hands back two numbers for the dashboard to show on a map before anyone saves them.
 */

const ALLOWED = [
  'maps.app.goo.gl', 'goo.gl', 'maps.google.com', 'www.google.com',
  'google.com', 'g.co', 'maps.googleapis.com',
]

/** الصيغ اللي جوجل بيحط فيها الإحداثيات */
function extract(url: string): { lat: number; lng: number } | null {
  const pats = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,              // /@30.001,31.551,17z
    /[?&]q=(-?\d+\.\d+),\s*(-?\d+\.\d+)/,      // ?q=30.001,31.551
    /[?&]ll=(-?\d+\.\d+),(-?\d+\.\d+)/,        // ?ll=30.001,31.551
    /[?&]destination=(-?\d+\.\d+),(-?\d+\.\d+)/,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,          // بيانات الخريطة
    /\/(-?\d+\.\d+),(-?\d+\.\d+)/,             // /30.001,31.551
  ]
  for (const p of pats) {
    const m = url.match(p)
    if (m) {
      const lat = parseFloat(m[1]); const lng = parseFloat(m[2])
      if (Number.isFinite(lat) && Number.isFinite(lng) &&
          Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }
    }
  }
  return null
}

/**
 * فك الـPlus Code.
 *
 * لما العميل يبعت «مكان» من الخريطة بدل ما يبعت موقعه، جوجل بيدي لينك اسم
 * من غير أي إحداثيات — زي /maps/place/2H22+RRG+The+Square+Compound. الأنماط
 * اللي فوق مابتلاقيش حاجة فيه، لكن الـPlus Code نفسه إحداثيات متشفّرة، فبنفكه.
 *
 * الكود القصير (أربع خانات قبل +) ناقص أول أربع حروف، والناقص ده بيترجع
 * بالنسبة لنقطة مرجعية: بنجرب المربعات المجاورة وناخد أقربها للمرجع.
 */
const OLC = '23456789CFGHJMPQRVWX'
// المرجع: القاهرة الجديدة. الغموض في الكود القصير درجة كاملة (~111 كم)،
// والمرجع ده بيغطي القاهرة الكبرى كلها وهي منطقة شغلنا.
const REF = { lat: 30.03, lng: 31.47 }

/** عشر خانات، من غير علامة الزائد */
function olcEncode(lat: number, lng: number): string {
  let la = Math.min(Math.max(lat, -90), 89.999999) + 90
  let lo = (((lng + 180) % 360) + 360) % 360
  let out = ''
  let res = 20
  for (let i = 0; i < 5; i++) {
    const d1 = Math.floor(la / res)
    const d2 = Math.floor(lo / res)
    out += OLC[d1] + OLC[d2]
    la -= d1 * res
    lo -= d2 * res
    res /= 20
  }
  return out
}

function olcDecode(code: string): { lat: number; lng: number } | null {
  const c = code.replace('+', '').toUpperCase()
  // الخانة الحادية عشرة شبكة تانية خالص؛ عشر خانات = دقة ~14 متر وده كفاية
  const even = c.slice(0, c.length - (c.length % 2))
  if (even.length < 8) return null
  let la = -90
  let lo = -180
  let res = 20
  for (let i = 0; i < even.length; i += 2) {
    const a = OLC.indexOf(even[i])
    const b = OLC.indexOf(even[i + 1])
    if (a < 0 || b < 0) return null
    la += a * res
    lo += b * res
    res /= 20
  }
  const size = res * 20
  return { lat: la + size / 2, lng: lo + size / 2 }
}

function fromPlusCode(raw: string): { lat: number; lng: number } | null {
  // الفاصل ممكن يبقى مسافة لو اللينك عدّى على ترميز الاستعلام
  const m = raw.toUpperCase().match(
    /(?:^|[^0-9A-Z])([23456789CFGHJMPQRVWX]{4,8})[+ ]([23456789CFGHJMPQRVWX]{2,3})(?![0-9A-Z])/,
  )
  if (!m) return null
  const head = m[1]
  const tail = m[2]
  if (head.length === 8) return olcDecode(head + tail)

  const dropped = 8 - head.length
  if (dropped % 2 !== 0) return null
  const block = Math.pow(20, 2 - dropped / 2)
  let best: { d: number; p: { lat: number; lng: number } } | null = null
  for (const dla of [-block, 0, block]) {
    for (const dlo of [-block, 0, block]) {
      const prefix = olcEncode(REF.lat + dla, REF.lng + dlo).slice(0, dropped)
      const p = olcDecode(prefix + head + tail)
      if (!p) continue
      const d = (p.lat - REF.lat) ** 2 + (p.lng - REF.lng) ** 2
      if (!best || d < best.d) best = { d, p }
    }
  }
  return best ? best.p : null
}

/**
 * لينك «اتجاهات» (Directions).
 *
 * ده أخطر نوع، لأنه مليان إحداثيات وأغلطها هي اللي الأنماط العامة بتلاقيها
 * الأول: الـ@ بتاعة الكاميرا (ممكن تبعد كيلومترات عن الوجهة) ونقطة البداية
 * (saddr — مكان العميل وهو بيعمل الاتجاهات، مش عنوانه). فبناخد الوجهة
 * لوحدها، وإلا نرفض. حفظ نقطة غلط أسوأ بكتير من إن اللينك ما يتقراش:
 * السواق بيروح مكان تاني والعميل مستني.
 */
function isDirections(u: string): boolean {
  return /\/(dir|directions)\//i.test(u) || /[?&](daddr|saddr)=/i.test(u)
}

function fromDirections(u: string): { lat: number; lng: number } | null {
  // آخر رحلة في اللينك هي الوجهة النهائية. !1d طول و!2d عرض — بالعكس.
  const legs = [...u.matchAll(/!2m2!1d(-?\d+\.\d+)!2d(-?\d+\.\d+)/g)]
  if (legs.length) {
    const last = legs[legs.length - 1]
    const lng = parseFloat(last[1])
    const lat = parseFloat(last[2])
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }
  }
  // وإلا تكون الوجهة نفسها مكتوبة إحداثيات في آخر جزء مفيد من المسار
  const segs = u.split('?')[0].split('/').filter(Boolean)
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = decodeURIComponent(segs[i])
    if (seg.startsWith('@') || seg.startsWith('data=')) continue
    const c = seg.match(/^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/)
    if (c) {
      const lat = parseFloat(c[1])
      const lng = parseFloat(c[2])
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }
    }
    // آخر جزء مفيد مش إحداثيات، يعني الوجهة اسم مكان مش نقطة
    break
  }
  return null
}

export async function POST(req: NextRequest) {
  let raw = ''
  try {
    const body = await req.json()
    raw = typeof body?.url === 'string' ? body.url.trim() : ''
  } catch {
    return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 })
  }
  if (!raw) return NextResponse.json({ error: 'الزق لينك اللوكيشن' }, { status: 400 })

  // لو العميل لزق إحداثيات على طول
  const bare = raw.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/)
  if (bare) {
    const lat = parseFloat(bare[1]); const lng = parseFloat(bare[2])
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return NextResponse.json({ lat, lng })
  }

  // أو لزق الـPlus Code نفسه من تطبيق الخريطة، مش لينك
  if (!/https?:\/\//i.test(raw) && !/(google|goo\.gl|g\.co)/i.test(raw)) {
    const pc = fromPlusCode(raw)
    if (pc) return NextResponse.json({ ...pc, approx: true })
  }

  let target: URL
  try {
    target = new URL(raw.startsWith('http') ? raw : `https://${raw}`)
  } catch {
    return NextResponse.json({ error: 'اللينك مش مظبوط' }, { status: 400 })
  }
  // لينكات جوجل مابس بس — عشان الراوت ما يتستخدمش لجلب أي عنوان تاني
  if (!ALLOWED.includes(target.hostname.toLowerCase())) {
    return NextResponse.json({ error: 'اللينك لازم يكون من جوجل مابس' }, { status: 400 })
  }

  // لينك الاتجاهات بيتقرا بقواعده لوحده ومابيعديش على الأنماط العامة خالص،
  // عشان ما ناخدش الكاميرا ولا نقطة البداية بالغلط.
  let sawDirections = false
  const read = (u: string) => {
    if (!isDirections(u)) return extract(u)
    sawDirections = true
    return fromDirections(u)
  }

  // الإحداثيات ممكن تكون في اللينك نفسه
  const direct = read(target.toString())
  if (direct) return NextResponse.json(direct)

  // وإلا نتبع التحويلة مرة واحدة ونقرا العنوان اللي راح له
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)
    const res = await fetch(target.toString(), {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; location-resolver)' },
    })
    clearTimeout(timer)

    const fromFinal = read(res.url)
    if (fromFinal) return NextResponse.json(fromFinal)

    const html = (await res.text()).slice(0, 200_000)

    // الصفحة بتاعة لينك الاتجاهات مالهاش لازمة: الوجهة مكتوبة فيها 0.0,0.0
    // وجوجل بيحسبها بالجافاسكريبت في المتصفح بس. ومافيش فايدة من تمشيط
    // الصفحة بالأنماط العامة، لأن اللي هتلاقيه هو الكاميرا أو نقطة البداية.
    if (!sawDirections) {
      // آخر محاولة: جوجل بيحط الإحداثيات في الصفحة نفسها
      const fromHtml = extract(html)
      if (fromHtml) return NextResponse.json(fromHtml)

      // لينك «مكان» مافيهوش إحداثيات خالص، بس فيه الـPlus Code
      const fromCode = fromPlusCode(res.url) ?? fromPlusCode(html)
      if (fromCode) return NextResponse.json({ ...fromCode, approx: true })
    }
  } catch {
    return NextResponse.json({ error: 'تعذّر فتح اللينك — جرّب تاني' }, { status: 502 })
  }

  if (sawDirections) {
    return NextResponse.json(
      {
        error:
          'ده لينك «اتجاهات» ومافيهوش إحداثيات الوجهة. افتحه في كروم على الكمبيوتر، ' +
          'استنى اللينك اللي فوق يطوّل، وانسخه ولزقه هنا تاني. أو اطلب من العميل ' +
          'يبعت «مشاركة الموقع» بدل الاتجاهات.',
      },
      { status: 422 },
    )
  }

  return NextResponse.json(
    { error: 'مش لاقي إحداثيات في اللينك ده. افتحه في المتصفح وانسخ الإحداثيات من فوق.' },
    { status: 422 },
  )
}

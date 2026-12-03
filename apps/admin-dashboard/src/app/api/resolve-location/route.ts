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

  // الإحداثيات ممكن تكون في اللينك نفسه
  const direct = extract(target.toString())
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

    const fromFinal = extract(res.url)
    if (fromFinal) return NextResponse.json(fromFinal)

    // آخر محاولة: جوجل بيحط الإحداثيات في الصفحة نفسها
    const html = (await res.text()).slice(0, 200_000)
    const fromHtml = extract(html)
    if (fromHtml) return NextResponse.json(fromHtml)

    // لينك «مكان» مافيهوش إحداثيات خالص، بس فيه الـPlus Code
    const fromCode = fromPlusCode(res.url) ?? fromPlusCode(html)
    if (fromCode) return NextResponse.json({ ...fromCode, approx: true })
  } catch {
    return NextResponse.json({ error: 'تعذّر فتح اللينك — جرّب تاني' }, { status: 502 })
  }

  return NextResponse.json(
    { error: 'مش لاقي إحداثيات في اللينك ده. افتحه في المتصفح وانسخ الإحداثيات من فوق.' },
    { status: 422 },
  )
}

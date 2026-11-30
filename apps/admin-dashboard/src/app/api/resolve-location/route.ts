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
  } catch {
    return NextResponse.json({ error: 'تعذّر فتح اللينك — جرّب تاني' }, { status: 502 })
  }

  return NextResponse.json(
    { error: 'مش لاقي إحداثيات في اللينك ده. افتحه في المتصفح وانسخ الإحداثيات من فوق.' },
    { status: 422 },
  )
}

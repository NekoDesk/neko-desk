// NicePay V1 표준결제 콜백 — Supabase Edge Function
// 배포: supabase functions deploy nicepay-callback
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const MID          = Deno.env.get('NICEPAY_MID')  || ''
const MERCHANT_KEY = Deno.env.get('MERCHANT_KEY') || ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || ''
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''

async function sha256hex(str: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function nowEdiDate(): string {
  const d = new Date()
  return d.getFullYear().toString()
    + String(d.getMonth() + 1).padStart(2, '0')
    + String(d.getDate()).padStart(2, '0')
    + String(d.getHours()).padStart(2, '0')
    + String(d.getMinutes()).padStart(2, '0')
    + String(d.getSeconds()).padStart(2, '0')
}

function redirect(success: boolean, params: Record<string, string>): Response {
  const qs = new URLSearchParams({ success: success ? '1' : '0', ...params }).toString()
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
<script>location.href='nekoapp://payment-done?${qs}'</script>
<p>${success ? '결제 완료' : '결제 실패'} — 앱으로 돌아가는 중...</p>
</body></html>`
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

serve(async (req) => {
  try {
    const form = await req.formData()

    // ── 인증 응답 필드 (V1 실제 필드명) ──
    const authResultCode = (form.get('AuthResultCode') as string) || ''
    const authResultMsg  = (form.get('AuthResultMsg')  as string) || ''
    const authToken      = (form.get('AuthToken')      as string) || ''
    const txTid          = (form.get('TxTid')          as string) || ''
    const mid            = (form.get('MID')            as string) || MID
    const amt            = (form.get('Amt')            as string) || ''
    const moid           = (form.get('Moid')           as string) || ''
    const goodsName      = (form.get('GoodsName')      as string) || ''
    const mallReserved   = (form.get('MallReserved')   as string) || ''
    const nextAppURL     = (form.get('NextAppURL')     as string) || ''  // 승인 URL (동적)
    const netCancelURL   = (form.get('NetCancelURL')   as string) || ''  // 망취소 URL

    // 인증 실패
    if (authResultCode !== '0000') {
      return redirect(false, { msg: authResultMsg || '인증 실패' })
    }

    // ── 승인 요청 ──
    const ediDate  = nowEdiDate()
    const signData = await sha256hex(authToken + mid + amt + ediDate + MERCHANT_KEY)

    const approveBody = new URLSearchParams({
      TxTid: txTid, AuthToken: authToken, MID: mid,
      Amt: amt, SignData: signData, EdiDate: ediDate,
      CharSet: 'utf-8', EdiType: 'KV'
    })

    // NextAppURL이 없으면 고정 URL 사용 (fallback)
    const approveURL = nextAppURL || 'https://web.nicepay.co.kr/v3/payConfirm.jsp'

    let approveText = ''
    try {
      const approveRes = await fetch(approveURL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: approveBody,
        signal: AbortSignal.timeout(10000)   // 10초 타임아웃
      })
      approveText = await approveRes.text()
    } catch (_e) {
      // 타임아웃 or 네트워크 오류 → 망취소
      if (netCancelURL) {
        await fetch(netCancelURL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
          body: new URLSearchParams({ TxTid: txTid, MID: mid, Amt: amt, EdiDate: ediDate })
        }).catch(() => {})
      }
      return redirect(false, { msg: '승인 요청 타임아웃 — 망취소 처리됨' })
    }

    const approveParams = new URLSearchParams(approveText)
    const approveCode   = approveParams.get('ResultCode') || ''
    const approveMsg    = approveParams.get('ResultMsg')  || '승인 실패'

    // 신용카드 정상 승인 코드: 3001
    if (approveCode !== '3001') {
      return redirect(false, { msg: `[${approveCode}] ${approveMsg}` })
    }

    // ── 주문 저장 ──
    if (SUPABASE_URL && SERVICE_KEY) {
      await fetch(`${SUPABASE_URL}/rest/v1/orders`, {
        method: 'POST',
        headers: {
          'apikey': SERVICE_KEY,
          'Authorization': `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal'
        },
        body: JSON.stringify({
          tid: txTid, mid, moid, amt: parseInt(amt, 10),
          goods_name: goodsName, mall_reserved: mallReserved,
          result_code: approveCode, status: 'paid',
          paid_at: new Date().toISOString()
        })
      }).catch(() => {})
    }

    return redirect(true, { tid: txTid, amt, goods: encodeURIComponent(goodsName) })

  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '서버 오류'
    return redirect(false, { msg })
  }
})

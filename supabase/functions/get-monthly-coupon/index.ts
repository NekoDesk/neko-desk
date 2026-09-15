// ═══════════════════════════════════════════════
// NEKO DESK — Get Monthly Coupon Edge Function
//
// 배포:
//   supabase functions deploy get-monthly-coupon
//
// 역할: monthly_coupons 테이블에서 이번 달(KST) 쿠폰 코드를 반환.
//       monthly_coupons는 RLS+노정책으로 클라이언트 직접 조회 불가.
//       service_role로 우회 조회 후 코드만 반환.
// ═══════════════════════════════════════════════

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function kstYearMonth(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 7); // "YYYY-MM"
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: '서버 설정 오류' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  }

  // 클라이언트가 보낸 year_month 또는 서버 KST 기준
  let yearMonth: string;
  try {
    const body = await req.json().catch(() => ({}));
    yearMonth = (body.year_month && typeof body.year_month === 'string')
      ? body.year_month
      : kstYearMonth();
  } catch {
    yearMonth = kstYearMonth();
  }

  // monthly_coupons에서 이번 달 활성 쿠폰 조회 (service_role → RLS 우회)
  const r = await fetch(
    `${supabaseUrl}/rest/v1/monthly_coupons?select=coupon_code,discount_amount,min_order_amount,expires_at&year_month=eq.${yearMonth}&active=eq.true&limit=1`,
    {
      headers: {
        'apikey': serviceKey,
        'Authorization': `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      }
    }
  );

  if (!r.ok) {
    const errBody = await r.text().catch(() => '(읽기 실패)');
    return new Response(JSON.stringify({ error: `쿠폰 조회 실패 [${r.status}]: ${errBody}` }), {
      status: 502, headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  }

  const rows = await r.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    return new Response(JSON.stringify({ error: '이번 달 쿠폰이 없어요' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  }

  const coupon = rows[0];
  return new Response(JSON.stringify({
    coupon_code:      coupon.coupon_code,
    discount_amount:  coupon.discount_amount,
    min_order_amount: coupon.min_order_amount,
    expires_at:       coupon.expires_at,
  }), {
    status: 200,
    headers: { ...CORS, 'Content-Type': 'application/json' }
  });
});

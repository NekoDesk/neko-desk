// ═══════════════════════════════════════════════
// NEKO DESK — 안드로이드 비공개 테스트 신청받기
//
// 사이트(goodenergykr.com/nekodesk)의 신청 칸이 여기로 보낸다.
// PC 앱은 예전부터 REST 로 곧장 넣고 있는데, 사이트는 이 프로젝트의 열쇠를
// 들고 있지 않다. 열쇠를 사이트에 새로 심는 대신 이 문을 하나 연다.
//
// 관리자 열쇠를 요구하지 않는다 — 아무나 신청할 수 있어야 하니까. 대신
// 받는 것은 Gmail 주소 하나뿐이고, 같은 주소는 표의 유일 색인이 걸러 낸다.
//
// 배포: supabase functions deploy tester-signup --no-verify-jwt
// ═══════════════════════════════════════════════
import { createClient } from "jsr:@supabase/supabase-js@2";

/** 구글 플레이 비공개 테스트는 구글 계정으로만 초대할 수 있다 */
const GMAIL = /^[^\s@]+@gmail\.com$/i;

Deno.serve(async (req) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body?.email ?? "").trim().toLowerCase();
    const platform = body?.platform === "ios" ? "ios" : "android";

    if (!GMAIL.test(email) || email.length > 254) {
      return json({ ok: false, error: "not_gmail" }, 400);
    }

    // PC 앱과 같은 길로 넣는다 — anon 열쇠 + 표에 걸린 정책.
    //
    // 서비스 역할로 넣으면 시퀀스 권한이 따로 없어 막힌다(그 역할에는 표 권한만
    // 줘 두었다). anon 은 이미 넣기 권한이 있고, 정책이 Gmail 주소만 통과시키므로
    // 여기서 한 번, 표에서 또 한 번 걸러진다.
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
    );

    const { error } = await supabase.from("tester_signups").insert({ email, platform });

    // 23505 = 유일 색인에 걸림. 두 번 눌렀을 뿐이니 성공으로 본다.
    if (error) {
      if (error.code === "23505") return json({ ok: true, already: true });
      return json({ ok: false, error: error.message }, 500);
    }
    return json({ ok: true, already: false });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e) }, 500);
  }
});

-- ═══════════════════════════════════════════════
-- NEKO DESK 동기화 이력 (되돌리기용 안전망)
--   nekodesk_sync 는 한 사람당 한 행을 통째로 덮어쓴다. 그래서 병합이 잘못되면
--   이전 판이 어디에도 남지 않았다 (게스트 합치기로 고양이·알람이 사라진 일).
--   덮어쓰기 직전의 판을 여기에 남겨 둔다.
--
--   남기는 때: 마지막 이력에서 1시간이 지났거나,
--             고양이가 바뀌었거나, 알람·시간표 개수가 줄었을 때 (사고 직전 판은 꼭 남긴다)
--   보관: 14일
--   사용자 앱에서는 읽을 수 없다 (RLS 정책 없음) — 대시보드·서비스 키로만 복구한다.
--
--   Supabase 대시보드 → SQL Editor 에 붙여넣고 Run 하세요.
-- ═══════════════════════════════════════════════

create table if not exists public.nekodesk_sync_history (
  id         bigserial primary key,
  user_id    uuid        not null references auth.users(id) on delete cascade,
  data       jsonb       not null,
  saved_at   timestamptz not null default now(),   -- 이 판이 밀려난 시각
  was_from   timestamptz                           -- 이 판이 올라왔던 시각 (updated_at)
);
create index if not exists nekodesk_sync_history_user_time
  on public.nekodesk_sync_history (user_id, saved_at desc);

alter table public.nekodesk_sync_history enable row level security;
revoke all on table public.nekodesk_sync_history from anon, authenticated;

create or replace function public.nekodesk_sync_keep_history()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  last_at timestamptz;
  shrank  boolean;
begin
  if old.data is null or old.data = '{}'::jsonb then return new; end if;

  select max(saved_at) into last_at
    from public.nekodesk_sync_history where user_id = old.user_id;

  shrank :=
       coalesce(jsonb_array_length(case when jsonb_typeof(new.data->'alarms') = 'array' then new.data->'alarms' end), 0)
     < coalesce(jsonb_array_length(case when jsonb_typeof(old.data->'alarms') = 'array' then old.data->'alarms' end), 0)
    or coalesce(jsonb_array_length(case when jsonb_typeof(new.data->'blocks') = 'array' then new.data->'blocks' end), 0)
     < coalesce(jsonb_array_length(case when jsonb_typeof(old.data->'blocks') = 'array' then old.data->'blocks' end), 0);

  if last_at is null
     or last_at < now() - interval '1 hour'
     or (old.data->'cat'->>'name')  is distinct from (new.data->'cat'->>'name')
     or (old.data->'cat'->>'breed') is distinct from (new.data->'cat'->>'breed')
     or shrank then
    insert into public.nekodesk_sync_history (user_id, data, was_from)
      values (old.user_id, old.data, old.updated_at);
  end if;

  delete from public.nekodesk_sync_history
   where user_id = old.user_id and saved_at < now() - interval '14 days';
  return new;
end $$;

drop trigger if exists nekodesk_sync_keep_history on public.nekodesk_sync;
create trigger nekodesk_sync_keep_history
  before update on public.nekodesk_sync
  for each row execute function public.nekodesk_sync_keep_history();

-- ─── 복구하는 법 ───
-- 1) 이메일로 사용자 찾기
--    select id from auth.users where email = '사용자@gmail.com';
-- 2) 이력 보기 (고양이 이름·알람 개수로 사고 전 판을 고른다)
--    select id, saved_at, data->'cat'->>'name' as cat, jsonb_array_length(data->'alarms') as alarms
--      from public.nekodesk_sync_history where user_id = '<id>' order by saved_at desc;
-- 3) 필요한 것만 되돌리기 (예: 고양이·알람)
--    update public.nekodesk_sync s
--       set data = s.data || jsonb_build_object('cat', h.data->'cat', 'alarms', h.data->'alarms')
--      from public.nekodesk_sync_history h
--     where h.id = <이력 id> and s.user_id = h.user_id;
--    → 사용자 기기는 다음 동기화 때 이 값을 받는다.

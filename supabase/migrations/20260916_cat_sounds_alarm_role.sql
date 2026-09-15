-- 소리 역할에 '알람' 을 더한다.
--
-- 앱·관리자 함수·관리 화면에는 alarm 을 넣었는데 표의 검사 규칙에는 빠져 있어서,
-- 알람 소리를 올리면 이렇게 거부됐다.
--
--   new row for relation "cat_sounds" violates check constraint "cat_sounds_role_check"
--
-- 규칙을 통째로 갈아 끼운다 (있던 다섯 가지는 그대로 두고 alarm 만 더한다).
--
-- 돌리는 법: Supabase 대시보드 > SQL Editor 에 붙여넣고 Run.
--            (이건 진짜 SQL 이라 SQL Editor 가 맞다. .ts 로 끝나는 함수 파일은
--             여기 붙여넣으면 안 되고 CLI 로 배포한다.)

alter table public.cat_sounds
  drop constraint if exists cat_sounds_role_check;

alter table public.cat_sounds
  add constraint cat_sounds_role_check
  check (role in ('touch', 'call1', 'call2', 'water', 'fruit', 'alarm'));

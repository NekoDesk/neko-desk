// ═══════════════════════════════════════════════
// mobile-bridge.js — Electron API의 모바일 대체 구현
// 데스크톱 renderer 코드를 수정 없이 모바일에서 돌리기 위한 셰임.
// 정의하지 않은 메서드는 renderer 쪽 가드(if 체크)에 의해
// 자동으로 폴백 동작하거나 비활성화됨.
// ═══════════════════════════════════════════════
(function () {
  'use strict';

  var APP_VERSION = '3.6.11-mobile';   // prepare-www.js가 빌드할 때 채워 넣는다

  // 여기가 폰이라는 표시. renderer 는 데스크톱 기준으로 짜여 있어서
  // "위젯 창"처럼 폰에 없는 개념을 가려내는 데 쓴다.
  window._isMobileApp = true;

  // renderer 는 데스크톱 폴더 구조(../assets/)를 기본으로 쓴다.
  // 모바일 www 는 한 겹 얕으므로 여기서 바로잡아 준다.
  window.NEKO_ASSET_BASE = 'assets/';
  // 폰에서는 물 알림을 한 시간에 한 번만 (30분마다는 성가시다)
  window.NEKO_WATER_MS = 60 * 60 * 1000;
  var SESSION_KEY = 'neko_mobile_session';
  var STORAGE_KEY = 'nekodesk_v3';        // renderer와 동일한 로컬 저장 키
  var SYNC_TS_KEY = 'neko_sync_pushed_at';
  var DIRTY_KEY = 'neko_sync_dirty';      // 아직 클라우드에 안 올라간 변경 존재 표시 (재시작에도 유지)
  var OWNER_KEY = 'neko_data_owner';      // 이 기기 데이터의 주인 계정 (계정별 데이터 분리)
  var CLAIM_KEY = 'neko_sync_claim';
  var CLAIM_TT_KEY = 'neko_sync_claim_tt';   // 승계할 때 어느 쪽 시간표를 쓸지
  var LAST_PUSH_KEY = 'neko_sync_last_push';   // 마지막으로 올린 내용(비교용)
  var BASE_KEY = 'neko_sync_base';             // 두 기기가 마지막으로 합의한 상태      // 게스트로 쓴 기록을 계정에 합쳐야 함

  // 계정 간 동기화 대상 — renderer의 CLOUD_KEYS와 동일하게 유지할 것
  var SYNC_KEYS = [
    // 기록
    'calendarNotes', 'calendarDeleted', 'ddays', 'memoDoc', 'scheduleMemo', 'diaryEntries', 'wishlist', 'wishlistDone',
    // 고양이·진행 상태
    'cat', 'pts', 'fruits', 'harvestedFruits',
    'waterOff', 'waterFrom', 'waterTo', 'waterCups', 'waterDate',
    'vitaminOn', 'vitaminTime', 'vitaminTimes', 'vitaminGoal', 'vitaminTaken', 'vitaminDate',
    'waterWorkOnly', 'alarms', 'growthLogs', 'ownedAccs', 'redeemedCoupons',
    // 설정
    'schedule', 'workItems', 'scheduleItems', 'blocks', 'fillPlan', 'fillRows', 'fillDays', 'fillReplace', 'ttFrom', 'ttTo', 'pomoOn', 'focusMins', 'breakMins', 'theme', 'language', 'holidayCountry'
  ];

  // 공개 설정만 포함 (비밀키 없음 — Supabase anon key는 공개용으로 설계됨)
  var PUBLIC_CFG = {
    SUPABASE_URL: 'https://hzfjdutqsjvrwmmggrxd.supabase.co',
    SUPABASE_KEY: 'sb_publishable_oHOLpDli-vhkgKDWCyFoyg_muSbJVs8',
    TOSS_CLIENT_KEY: null,
    NICEPAY_MID: null,   // 모바일에서는 인앱 결제창 미지원 → 외부 링크 폴백
    NICEPAY_KEY: null
  };

  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)); }
    catch (e) { return null; }
  }
  function writeSession(s) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  }
  /**
   * 계정별 데이터 분리: 이 기기의 데이터가 다른 계정 것이면 비우고 재시작.
   * 게스트로 쓰다 처음 로그인하면 기존 데이터를 그 계정 것으로 승계.
   * @returns true면 재시작 중이므로 호출측은 중단해야 함
   */
  function ownerTag(s) { return (s && s.uid) ? 'uid:' + s.uid : 'email:' + ((s && s.email) || ''); }
  function ownerMatches(stored, s) {
    if (stored.indexOf('uid:') === 0 && s && s.uid) return stored === 'uid:' + s.uid;
    var se = stored.indexOf('email:') === 0 ? stored.slice(6) : stored;
    return se === (s && s.email);
  }
  function enforceDataOwner(ses) {
    try {
      var tag = ownerTag(ses);
      var owner = localStorage.getItem(OWNER_KEY);
      if (owner === 'guest') owner = null;   // 게스트로 쓴 기록은 처음 로그인하는 계정이 물려받는다
      if (owner && !ownerMatches(owner, ses)) {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(SYNC_TS_KEY);
        localStorage.removeItem(DIRTY_KEY);
        localStorage.removeItem(BASE_KEY);        // 예전 계정과의 합의점도 버린다
        localStorage.removeItem(LAST_PUSH_KEY);
        localStorage.removeItem(CLAIM_KEY);
        localStorage.setItem(OWNER_KEY, tag);
        location.reload();
        return true;
      }
      if (!owner) {
        // 게스트로 쓰던 기록을 이 계정 것으로 승계한다.
        // 클라우드에 이미 기록이 있어도 덮어쓰지 않고 합치도록 표시해 둔다.
        var hasLocal = false;
        try {
          var raw0 = localStorage.getItem(STORAGE_KEY);
          hasLocal = !!raw0 && !isEmptyPayload(JSON.parse(raw0));
        } catch (e2) {}
        if (hasLocal) {
          localStorage.setItem(CLAIM_KEY, '1');
          localStorage.setItem(DIRTY_KEY, '1');
        }
      }
      localStorage.setItem(OWNER_KEY, tag);
    } catch (e) {}
    return false;
  }
  function capPlugin(name) {
    return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null;
  }
  // renderer의 S는 `const`로 선언되어 window에 붙지 않는다.
  // 같은 classic script 스코프를 공유하므로 식별자로 직접 참조해야 함.
  function getS() {
    try { return (typeof S !== 'undefined' && S) ? S : null; } catch (e) { return null; }
  }
  function toast(kind, title, msg) {
    if (typeof window.toast === 'function') window.toast(kind, title, msg);
  }
  // '실질적으로 아무 기록도 없는가' 판단용 (cat처럼 항상 기본값이 있는 키는 제외)
  // 알람·시간표·디데이·메모만 쓰는 계정을 '빈 클라우드'로 보면 기기 것으로 덮어쓴다
  var CONTENT_KEYS = ['calendarNotes', 'diaryEntries', 'wishlist', 'wishlistDone',
    'scheduleMemo', 'growthLogs', 'ownedAccs', 'fruits', 'harvestedFruits', 'pts',
    'alarms', 'blocks', 'ddays', 'memoDoc', 'workItems', 'scheduleItems'];

  /** 기록이 하나도 없는 페이로드인가 (빈 기기가 클라우드를 지우는 것 방지) */
  function isEmptyPayload(d) {
    if (!d || !Object.keys(d).length) return true;
    return CONTENT_KEYS.every(function (k) {
      var v = d[k];
      if (v === null || v === undefined) return true;
      if (typeof v === 'string') return v.trim() === '';
      if (typeof v === 'number') return v === 0;
      if (Array.isArray(v)) return v.length === 0;
      if (typeof v === 'object') return Object.keys(v).length === 0;
      return false;
    });
  }
  // 받기/올리기 결과를 각각 보관해 한쪽이 다른 쪽을 덮어쓰지 않게 한다
  // (예전에는 15초 주기의 '받기'가 업로드 실패 메시지를 지워버려 원인을 알 수 없었음)
  var _stPull = '', _stPush = '';
  function renderSyncStatus() {
    var el = document.getElementById('syncStatus');
    if (!el) return;
    var parts = [];
    if (_stPull) parts.push('받기 ' + _stPull);
    if (_stPush) parts.push('올리기 ' + _stPush);
    // 마지막 확인이 언제였는지 — 멎어 있으면 숫자가 안 올라가서 바로 보인다
    if (_lastPullAt) {
      var age = Math.round((Date.now() - _lastPullAt) / 1000);
      parts.push(age < 60 ? age + '초 전 확인' : Math.round(age / 60) + '분 전 확인');
    }
    el.textContent = '☁️ 동기화: '
      + (parts.length ? parts.join(' · ') : '대기 중');
    try { renderNotiRow(); } catch (e) {}
  }
  function syncStatus(msg) { _stPull = msg; renderSyncStatus(); }
  function pushStatus(msg) { _stPush = msg; renderSyncStatus(); }
  function nowHHMM() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // ═══════════════════════════════════════════════
  // 구글 로그인 (Supabase OAuth + 딥링크)
  // ═══════════════════════════════════════════════
  var LOGIN_CALLBACK = 'nekodesk://auth-callback';
  var _pendingLogin = null;

  function openExternalUrl(url) {
    var Browser = capPlugin('Browser');
    if (Browser) Browser.open({ url: url });
    else window.open(url, '_blank');
  }

  function initDeepLinkListener() {
    var App = capPlugin('App');
    if (!App) return;
    App.addListener('appUrlOpen', function (data) {
      var url = (data && data.url) || '';
      if (url.indexOf(LOGIN_CALLBACK) !== 0) return;
      var Browser = capPlugin('Browser');
      if (Browser) Browser.close().catch(function () {});
      // Supabase는 토큰을 URL 프래그먼트(#access_token=...)로 전달
      var frag = url.split('#')[1] || url.split('?')[1] || '';
      var params = new URLSearchParams(frag);
      var token = params.get('access_token');
      var refresh = params.get('refresh_token');
      var finish = function (result) {
        if (_pendingLogin) { _pendingLogin(result); _pendingLogin = null; }
      };
      if (!token) { finish(null); return; }
      fetch(PUBLIC_CFG.SUPABASE_URL + '/auth/v1/user', {
        headers: { Authorization: 'Bearer ' + token, apikey: PUBLIC_CFG.SUPABASE_KEY }
      })
        .then(function (r) { return r.json(); })
        .then(function (u) {
          if (!u || !u.email) { finish(null); return; }
          var s = {
            email: u.email, guest: false, isAdmin: false,
            token: token, refresh: refresh, uid: u.id
          };
          writeSession(s);
          // 다른 계정의 데이터가 남아있으면 비우고 재시작 (계정별 분리)
          if (enforceDataOwner(s)) return;
          finish(s);
          // 로그인 직후 클라우드 데이터 가져오기
          syncPull(true);
        })
        .catch(function () { finish(null); });
    });
  }

  // ═══════════════════════════════════════════════
  // 클라우드 동기화 (Supabase REST + RLS)
  //   테이블: nekodesk_sync (user_id uuid PK, data jsonb, updated_at)
  // ═══════════════════════════════════════════════
  var _syncReady = false;      // pull 성공 전에는 push 금지 (원격 데이터 덮어쓰기 방지)

  /**
   * 잠잠하면 뜸하게 물어본다.
   *
   * 3초마다 하루 종일 두드리면 수만 번이 된다. 쓰고 있는 동안에는 3초 그대로,
   * 아무 일도 없으면 물러난다. 무슨 일이든 생기면(내가 고쳤거나 받아온 게
   * 있거나 앱을 다시 열었거나) 곧바로 3초로 돌아온다.
   * 올리기는 건드리지 않는다 — 편집한 것은 늘 1초 뒤에 올라간다.
   */
  var PULL_STEPS = [
    [60 * 1000, 3 * 1000],         // 최근 1분 안에 무슨 일이 있었으면 3초
    [5 * 60 * 1000, 10 * 1000]     // 그 뒤 5분까지는 10초
  ];
  var PULL_IDLE_MS = 30 * 1000;    // 계속 조용하면 30초
  var PULL_VISIBLE_MAX = 10 * 1000;  // 단, 화면에 떠 있는 동안에는 10초를 넘기지 않는다
  var _lastActivity = Date.now();
  var _lastPullAt = 0;

  /** 지금 물어볼 때가 됐는가 */
  /** 지금은 얼마 간격으로 물어봐야 하는가 */
  function pullWait() {
    var quiet = Date.now() - _lastActivity;
    var wait = PULL_IDLE_MS;
    for (var i = 0; i < PULL_STEPS.length; i++) {
      if (quiet < PULL_STEPS[i][0]) { wait = PULL_STEPS[i][1]; break; }
    }
    // 앱을 켜 두고 보고 있는 중이라면 PC에서 고친 것이 곧 보여야 한다
    if (wait > PULL_VISIBLE_MAX) wait = PULL_VISIBLE_MAX;
    return wait;
  }

  function pullDue() {
    if (document.hidden) return false;         // 화면을 안 보고 있으면 쉰다
    return Date.now() - _lastPullAt >= pullWait();
  }

  /** 무슨 일이 생겼다 — 다시 자주 물어본다 */
  function bump() { _lastActivity = Date.now(); }

  /**
   * 타이머를 못 믿는다.
   *
   * 안드로이드는 앱이 뒤로 가거나 절전에 들어가면 웹뷰의 setInterval을
   * 얼려 버리고, 돌아와도 곧바로 안 풀리는 기기가 있다. 그러면 받아오기가
   * 통째로 멎어 PC에서 고친 게 안 보인다.
   * 그래서 시계를 직접 재서, 마지막으로 확인한 지 오래됐으면 타이머와
   * 상관없이 그 자리에서 받아온다.
   */
  function kickIfStale(maxAgeMs) {
    if (Date.now() - _lastPullAt < maxAgeMs) return;   // 싼 검사를 먼저
    if (!loggedIn()) return;
    _lastPullAt = Date.now();
    try { syncPull(false); } catch (e) {}
    try { pushIfChanged(); } catch (e) {}
  }

  // 화면을 만지면 그 자리에서 확인한다 — 타이머가 얼어 있어도 이건 돈다
  document.addEventListener('pointerdown', function () {
    bump();
    kickIfStale(3000);
  }, true);

  /**
   * 그림이 그려질 때마다 도는 감시자.
   * requestAnimationFrame은 화면에 보일 때만 돌고 타이머 조이기의 영향을
   * 받지 않아서, setInterval이 얼어도 이쪽은 살아 있다.
   */
  var _wdLast = 0;
  function watchdog() {
    var now = Date.now();
    if (now - _wdLast >= 1000) {          // 그림은 초당 수십 번 그려지므로 1초에 한 번만
      _wdLast = now;
      try { renderSyncStatus(); } catch (e) {}
      try { kickIfStale(pullWait()); } catch (e) {}
    }
    requestAnimationFrame(watchdog);
  }
  requestAnimationFrame(watchdog);
  var _pushTimer = null;

  function loggedIn() {
    var s = readSession();
    return !!(s && !s.guest && s.token);
  }

  /** 만료된 access_token을 refresh_token으로 갱신 */
  var _refreshing = null;   // 동시에 두 번 갱신하지 않도록 — 갱신 토큰은 한 번 쓰면 바뀐다
  function refreshToken() {
    if (_refreshing) return _refreshing;
    _refreshing = _refreshToken().then(
      function (t) { _refreshing = null; return t; },
      function (e) { _refreshing = null; throw e; }
    );
    return _refreshing;
  }
  function _refreshToken() {
    var s = readSession();
    if (!s || !s.refresh) return Promise.resolve(null);
    return fetch(PUBLIC_CFG.SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: PUBLIC_CFG.SUPABASE_KEY },
      body: JSON.stringify({ refresh_token: s.refresh })
    })
      .then(function (r) {
        if (r.ok) return r.json();
        // 400·401·403 = 이 갱신 토큰을 모른다 — 다른 기기에서 계정을 지웠거나
        // 토큰이 끊겼다. 그대로 두면 없는 계정으로 로그인된 것처럼 보인다.
        // 429(잠깐 너무 자주)·5xx·끊김으로는 내보내지 않는다 — 잠깐 안 될 뿐이니까.
        if (r.status === 400 || r.status === 401 || r.status === 403) {
          try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
          try { window.dispatchEvent(new Event('neko-session-expired')); } catch (e) {}
        }
        return null;
      })
      .then(function (d) {
        if (!d || !d.access_token) return null;
        s.token = d.access_token;
        if (d.refresh_token) s.refresh = d.refresh_token;
        writeSession(s);
        return s.token;
      })
      .catch(function () { return null; });
  }

  /**
   * 로그인한 계정이 서버에 아직 있는지 확인하고, 없으면 내보낸다.
   *
   * 토큰은 계정을 지워도 만료 전까지 서명이 유효하다. 그래서 401 이 나지 않고,
   * 저장할 때만 409(없는 user_id 를 가리킴)로 조용히 실패한다 — 화면에는 계속
   * 로그인된 것처럼 보인다. 토큰이 아니라 계정 자체를 물어야 알 수 있다.
   */
  function verifySession() {
    var s = readSession();
    if (!s || s.guest || !s.token) return Promise.resolve(true);
    // 저장된 토큰은 한 시간이면 만료된다. 만료된 토큰으로 물으면 401 이 오는데,
    // 그건 "이 사람을 모른다"가 아니라 "갱신해라"다. 이걸 그대로 내보내면
    // 한참 뒤에 켤 때마다 로그아웃된다. authFetch 가 갱신하고 한 번 더 묻는다.
    return authFetch('/auth/v1/user', { method: 'GET' })
      .then(function (r) {
        // 통신 장애면 그대로 둔다. 갱신이 '모른다'로 끝났으면 거기서 이미 내보낸 뒤다.
        if (!r) return !!readSession();
        if (r.ok) return true;
        // 갱신하고도 401·403·404 = 서버가 정말 이 사람을 모른다.
        if (r.status === 401 || r.status === 403 || r.status === 404) {
          try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
          try { window.dispatchEvent(new Event('neko-session-expired')); } catch (e) {}
          return false;
        }
        return true;
      });
  }

  /** 토큰 자체가 문제(만료·손상)라는 응답인가 — 갱신하면 풀린다 */
  function isBadJwt(r) {
    try {
      return r.clone().json().then(function (j) {
        return !!j && (j.error_code === 'bad_jwt' || /expired/i.test(String(j.msg || j.message || '')));
      }, function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  /** 인증 헤더를 붙여 REST 호출. 토큰이 만료됐으면 갱신 후 1회 재시도. */
  function authFetch(path, opts, retry) {
    var s = readSession();
    if (!s || !s.token) return Promise.resolve(null);
    opts = opts || {};
    // 헤더는 매 호출마다 재구성 — 재시도 시 새 토큰이 반영되도록
    opts.headers = Object.assign({}, opts.headers || {}, {
      apikey: PUBLIC_CFG.SUPABASE_KEY,
      Authorization: 'Bearer ' + s.token,
      'Content-Type': 'application/json'
    });
    var refreshAndRetry = function () {
      return refreshToken().then(function (t) { return t ? authFetch(path, opts, true) : null; });
    };
    return fetch(PUBLIC_CFG.SUPABASE_URL + path, opts).then(function (r) {
      if (retry) return r;
      // 만료된 토큰에 REST(PostgREST)는 401 을, 인증 서버(GoTrue)는 403 bad_jwt 를 준다.
      // 403 을 그냥 넘기면 계정 확인이 '이 사람을 모른다'로 읽고 내보낸다.
      if (r.status === 401) return refreshAndRetry();
      if (r.status === 403) return isBadJwt(r).then(function (bad) { return bad ? refreshAndRetry() : r; });
      return r;
    }).catch(function () { return null; });
  }

  /** 로컬 S에서 동기화 대상만 추출 */
  function collectLocal() {
    // localStorage가 사실상의 원본이다 (saveState가 매번 여기에 쓴다).
    // 메모리의 S를 못 잡는 상황에서도 업로드가 멈추지 않도록 이쪽을 먼저 본다.
    var src = null;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) src = JSON.parse(raw);
    } catch (e) {}
    if (!src) src = getS();
    var out = {};
    if (!src) return out;
    SYNC_KEYS.forEach(function (k) {
      if (src[k] !== undefined) out[k] = src[k];
    });
    return out;
  }

  /** 마지막으로 올린 내용과 달라졌으면 올린다.
   *  saveState 훅이 어떤 이유로 안 걸려도 업로드가 되도록 하는 안전망. */
  function pushIfChanged() {
    if (!loggedIn()) { pushStatus('\ub300\uae30(\ub85c\uadf8\uc778X)'); return; }
    if (!_syncReady) { pushStatus('\ub300\uae30(\ubc1b\uae30\uc804)'); return; }
    if (_pushTimer) { pushStatus('\uc608\uc57d\ub428'); return; }
    var now = '';
    try { now = JSON.stringify(collectLocal()); }
    catch (e) { pushStatus('\uc77d\uae30\uc624\ub958'); return; }
    if (!now || now === '{}') { pushStatus('\ub85c\uceec\ube44\uc5b4\uc788\uc74c'); return; }
    var last = '';
    try { last = localStorage.getItem(LAST_PUSH_KEY) || ''; } catch (e) {}
    if (now === last) { pushStatus('\ubcc0\uacbd\uc5c6\uc74c (' + nowHHMM() + ')'); return; }
    pushStatus('\uc62c\ub9ac\ub294 \uc911...');
    syncPush();
  }

  /** 원격 데이터를 S에 반영하고 화면 갱신 */
  function applyRemote(data) {
    var st = getS();
    if (!data || !st) return false;
    bump();                        // 받아온 게 있다 — 이어서 더 올 수 있다
    var changed = false;
    SYNC_KEYS.forEach(function (k) {
      if (data[k] !== undefined) { st[k] = data[k]; changed = true; }
    });
    if (!changed) return false;
    // 로그인 화면에서 고른 언어가 계정 값에 덮였으면 되돌린다 (renderer 쪽 규칙과 같다)
    try { if (typeof window._reassertGateLang === 'function') window._reassertGateLang(); } catch (e) {}
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(st)); } catch (e) {}
    if (typeof _applyWidgetPending === 'function') _applyWidgetPending();
    // 글을 쓰는 중이면 그리기는 미룬다 — 쓰던 칸이 사라지면 폰 자판이 내려간다
    if (isTyping()) { _repaintPending = true; return true; }
    repaintFromCloud(st);
    return true;
  }

  /** 지금 어딘가에 글을 쓰고 있는가 (자판이 올라와 있는 상태) */
  function isTyping() {
    var a = document.activeElement;
    if (!a) return false;
    var tag = a.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || a.isContentEditable === true;
  }

  var _repaintPending = false;
  function repaintIfIdle() {
    if (!_repaintPending || isTyping()) return;
    _repaintPending = false;
    var s = getS();
    if (s) { try { repaintFromCloud(s); } catch (e) {} }
  }
  // 자판이 내려가면 미뤄 둔 그리기를 처리한다.
  // 포커스 이벤트만 믿으면 놓치는 경우가 있어 확인도 함께 돈다.
  document.addEventListener('focusout', function () { setTimeout(repaintIfIdle, 120); });
  setInterval(repaintIfIdle, 1000);

  /** 받아온 내용을 화면에 반영 */
  function repaintFromCloud(st) {
    try {
      if (typeof window.applyTheme === 'function' && st.theme) window.applyTheme(st.theme);
      if (typeof window.applyLang === 'function') window.applyLang();
      if (typeof window.renderAll === 'function') window.renderAll();
      if (typeof window.updateCatUI === 'function') window.updateCatUI();
      if (typeof window.renderFruits === 'function') window.renderFruits();
      if (typeof window.renderHarvestCount === 'function') window.renderHarvestCount();
      if (typeof window.renderCalendar === 'function') window.renderCalendar();
      if (typeof window.renderWorkItems === 'function') window.renderWorkItems();
      ['ptsDisplay', 'shopPts'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.textContent = st.pts;
      });
      if (typeof window.renderDdays === 'function') window.renderDdays();
      if (typeof window.renderAlarms === 'function') window.renderAlarms();
      // 물·비타민·시간표·타이머 — PC에서 체크한 것이 바로 보이도록
      if (typeof window.renderWaterCups === 'function') window.renderWaterCups();
      if (typeof window.renderVitamins === 'function') window.renderVitamins();
      if (typeof window.renderScheduleItems === 'function') window.renderScheduleItems();
      if (typeof window.renderHomeSchedule === 'function') window.renderHomeSchedule();
      if (typeof window.renderTimetable === 'function') window.renderTimetable();
      if (typeof window.updateCycleUI === 'function') window.updateCycleUI();
      if (typeof window.renderCyclePreview === 'function') window.renderCyclePreview();
      // 메모장은 편집 중이면 건드리지 않는다 (커서가 튀고 입력이 끊긴다)
      var doc = document.getElementById('memoDoc');
      if (doc && document.activeElement !== doc) {
        var incoming = st.memoDoc || '';
        if (doc.innerHTML !== incoming) {
          doc.innerHTML = incoming;
          if (typeof window.memoSnapAll === 'function') setTimeout(window.memoSnapAll, 0);
        }
      }
      var memo = document.getElementById('scheduleMemoTxt');
      if (memo && document.activeElement !== memo) memo.value = st.scheduleMemo || '';
      pushWidget(false);          // PC에서 바뀐 내용도 바탕화면 위젯에 반영
      scheduleNotiSync();         // PC에서 고친 알람 시각도 폰 알림에 반영
    } catch (e) {}
  }

  /**
   * 원격과 로컬을 병합 (로컬 우선).
   * diaryEntries/calendarNotes처럼 날짜별 객체는 항목 단위로 합쳐
   * 양쪽 기기의 기록을 모두 보존한다.
   */
  // ── 일정 병합: 항목별 최신 우선 (main.js와 같은 규칙) ──
  function mergeTombs(a, b) {
    var out = Object.assign({}, a || {});
    Object.keys(b || {}).forEach(function (id) {
      if (!(id in out) || b[id] > out[id]) out[id] = b[id];
    });
    return out;
  }
  function pruneTombs(tombs, keepMs) {
    var cut = Date.now() - (keepMs || 30 * 24 * 60 * 60 * 1000);
    var out = {};
    Object.keys(tombs || {}).forEach(function (id) { if (tombs[id] >= cut) out[id] = tombs[id]; });
    return out;
  }
  function mergeNotes(lNotes, lTombs, rNotes, rTombs) {
    var tombs = mergeTombs(lTombs, rTombs);
    var best = {};
    var collect = function (notes) {
      Object.keys(notes || {}).forEach(function (date) {
        var arr = notes[date];
        if (!Array.isArray(arr)) return;
        arr.forEach(function (it, idx) {
          if (!it || !it.id) return;
          var ts = it.ts || 0;
          var cur = best[it.id];
          if (!cur || ts > cur.ts) {
            best[it.id] = { item: it, date: date, ts: ts, ord: it.ord != null ? it.ord : idx };
          }
        });
      });
    };
    collect(lNotes);
    collect(rNotes);
    var byDate = {};
    Object.keys(best).forEach(function (id) {
      var e = best[id];
      var dead = tombs[id];
      if (dead !== undefined && dead >= e.ts) return;   // 삭제 확정
      if (!byDate[e.date]) byDate[e.date] = [];
      byDate[e.date].push(e);
    });
    var out = {};
    Object.keys(byDate).forEach(function (date) {
      byDate[date].sort(function (a, b) { return (a.ord - b.ord) || (a.ts - b.ts); });
      out[date] = byDate[date].map(function (e) { return e.item; });
    });
    return { notes: out, tombs: pruneTombs(tombs) };
  }
  /** 병합 결과에서 일정 부분만 항목별 규칙으로 덮어쓴다 */
  function applyNotesMerge(merged, local, remote) {
    var r = mergeNotes(
      local && local.calendarNotes, local && local.calendarDeleted,
      remote && remote.calendarNotes, remote && remote.calendarDeleted);
    merged.calendarNotes = r.notes;
    merged.calendarDeleted = r.tombs;
    return merged;
  }

  // ── 3방향 병합 (main.js의 merge3와 같은 규칙) ──
  // base와 비교해야 '내가 지웠다'와 '상대가 더했다'를 구분할 수 있다.
  function jeq(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return a === b; }
  }
  function isPlainObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  /**
   * id가 붙은 목록(시간표 칸·알람·D-day…)은 항목 단위로 합친다.
   *
   * 통째로 합집합을 만들면 두 가지가 망가진다.
   *  - 한쪽이 지운 항목이 다른 쪽에 남아 있어 되살아난다
   *  - 한쪽이 고친 항목이 고치기 전 것과 나란히 둘로 늘어난다
   * 기준선에 있던 id가 한쪽에서 사라졌으면 '지웠다'로 보고 빼고,
   * 기준선에 없던 id는 '새로 넣었다'로 보고 살린다.
   */
  function mergeById(base, local, remote) {
    function key(x) {
      return (x && typeof x === 'object' && x.id !== undefined) ? String(x.id) : null;
    }
    function map(arr) {
      var m = {};
      (Array.isArray(arr) ? arr : []).forEach(function (x) {
        var k = key(x);
        if (k !== null) m[k] = x;
      });
      return m;
    }
    var B = map(base), L = map(local), R = map(remote);
    var out = [], seen = {};
    function put(k) {
      var inB = B.hasOwnProperty(k), inL = L.hasOwnProperty(k), inR = R.hasOwnProperty(k);
      if (inB && (!inL || !inR)) return;             // 어느 한쪽이 지웠다
      if (inL && inR) {
        var v = merge3(inB ? B[k] : undefined, L[k], R[k]);
        if (v !== undefined) out.push(v);
        return;
      }
      if (!inB && inL) { out.push(L[k]); return; }   // 이 기기가 새로 넣었다
      if (!inB && inR) { out.push(R[k]); return; }   // 상대가 새로 넣었다
    }
    function walk(arr) {
      (Array.isArray(arr) ? arr : []).forEach(function (x) {
        var k = key(x);
        if (k === null || seen[k]) return;
        seen[k] = 1;
        put(k);
      });
    }
    walk(local);
    walk(remote);
    return out;
  }

  /** 원소마다 id가 붙은 목록인가 */
  function isIdList(a) {
    return Array.isArray(a) && a.length > 0 && a.every(function (x) {
      return x && typeof x === 'object' && !Array.isArray(x) && x.id !== undefined;
    });
  }

  function merge3(base, local, remote) {
    if (jeq(local, base)) return remote;   // 내가 안 건드렸으면 상대 것 (상대의 삭제도 수용)
    if (jeq(remote, base)) return local;   // 상대가 안 건드렸으면 내 것 (내 삭제도 반영)
    if (isPlainObj(local) && isPlainObj(remote)) {
      var out = {}, keys = {};
      [base, local, remote].forEach(function (o) {
        if (isPlainObj(o)) Object.keys(o).forEach(function (k) { keys[k] = 1; });
      });
      Object.keys(keys).forEach(function (k) {
        var v = merge3(isPlainObj(base) ? base[k] : undefined, local[k], remote[k]);
        if (v !== undefined) out[k] = v;
      });
      return out;
    }
    if (Array.isArray(local) && Array.isArray(remote)) {
      // id가 붙어 있으면 항목 단위로 — 지운 것은 지운 채로, 고친 것은 하나로
      if (isIdList(local) || isIdList(remote)) return mergeById(base, local, remote);
      var arr = local.slice();
      remote.forEach(function (x) {
        for (var i = 0; i < arr.length; i++) { if (jeq(arr[i], x)) return; }
        arr.push(x);
      });
      return arr;
    }
    return local;
  }

  /**
   * 물·비타민은 개수와 함께 '언제 것인지' 날짜를 같이 담는다.
   * 하루가 바뀌면 두 기기가 저마다 0으로 되돌리는데, 3방향 병합은 그것도
   * '내가 고쳤다'로 보기 때문에 상대가 오늘 채운 개수를 0으로 덮어써 버린다.
   * 그래서 날짜를 먼저 보고, 오늘 것을 가진 쪽을 살린다.
   */
  function pickDated(merged, base, local, remote) {
    if (!merged || !local || !remote) return merged;
    var today = new Date().toDateString();
    [['waterDate', 'waterCups'], ['vitaminDate', 'vitaminTaken']].forEach(function (pair) {
      var dk = pair[0], vk = pair[1];
      if (remote[dk] === undefined && local[dk] === undefined) return;
      var lToday = local[dk] === today, rToday = remote[dk] === today;
      if (lToday && !rToday) { merged[dk] = local[dk]; merged[vk] = local[vk]; return; }
      if (rToday && !lToday) { merged[dk] = remote[dk]; merged[vk] = remote[vk]; return; }
      if (!lToday && !rToday) return;                  // 둘 다 지난 날 것 — 건드리지 않는다
      // 둘 다 오늘 것: 기준선에서 실제로 달라진 쪽을 쓴다 (되돌리기도 살리려고)
      var bv = (base && base[dk] === today) ? base[vk] : undefined;
      var lChanged = local[vk] !== bv, rChanged = remote[vk] !== bv;
      merged[dk] = today;
      if (rChanged && !lChanged) merged[vk] = remote[vk];
      else if (lChanged && !rChanged) merged[vk] = local[vk];
      else merged[vk] = Math.max(Number(local[vk]) || 0, Number(remote[vk]) || 0);
    });
    return merged;
  }

  /**
   * '통째로' 다뤄야 하는 설정 목록.
   *
   * vitaminTimes 처럼 시각만 담긴 목록은 id가 없어 항목 단위로 합칠 수가 없다.
   * 그렇다고 합집합을 쓰면 14:00을 15:00으로 고쳤을 때 둘 다 남아 버린다.
   * 이런 키는 목록 전체를 한 값으로 보고, 기준선에서 달라진 쪽 것을 쓴다.
   */
  var WHOLE_KEYS = ['vitaminTimes'];

  function pickWhole(merged, base, local, remote) {
    if (!merged || !local || !remote) return merged;
    WHOLE_KEYS.forEach(function (k) {
      if (local[k] === undefined && remote[k] === undefined) return;
      var b = base ? base[k] : undefined;
      var lChanged = !jeq(local[k], b), rChanged = !jeq(remote[k], b);
      if (rChanged && !lChanged) merged[k] = remote[k];
      else if (lChanged) merged[k] = local[k];        // 내가 고쳤으면 내 것
      else merged[k] = (local[k] !== undefined) ? local[k] : remote[k];
    });
    return merged;
  }

  function readBase() {
    try { return JSON.parse(localStorage.getItem(BASE_KEY)); } catch (e) { return null; }
  }
  function setBase(payload) {
    var b = {};
    SYNC_KEYS.forEach(function (k) { if (payload && payload[k] !== undefined) b[k] = payload[k]; });
    try { localStorage.setItem(BASE_KEY, JSON.stringify(b)); } catch (e) {}
  }

  function mergePayload(remote, local) {
    var out = {};
    SYNC_KEYS.forEach(function (k) {
      var rv = remote ? remote[k] : undefined;
      var lv = local ? local[k] : undefined;
      if (lv === undefined) { if (rv !== undefined) out[k] = rv; return; }
      if (rv && lv && typeof rv === 'object' && typeof lv === 'object'
          && !Array.isArray(rv) && !Array.isArray(lv)) {
        out[k] = Object.assign({}, rv, lv);   // 원격 + 로컬, 겹치면 로컬 우선
      } else {
        out[k] = lv;                          // 그 외는 로컬(내 변경) 우선
      }
    });
    return out;
  }

  // 게스트 기록을 계정에 합칠 때만 쓰는 병합.
  // 원칙: 계정 기록이 주인이다. 게스트 기록은 '계정에 없는 것'만 더한다.
  // (예전엔 부딪히면 기기 값을 써서, 로그인이 풀렸다 다시 로그인하면 기본 고양이가
  //  계정의 고양이를 덮어썼다.) 숫자는 큰 쪽, 메모 본문만 이어 붙인다.
  var CLAIM_JOIN_FIELDS = ['scheduleMemo', 'text', 'memo', 'note', 'content'];
  function claimMergeVal(rv, lv, field) {
    if (rv === undefined || rv === null) return lv;
    if (lv === undefined || lv === null) return rv;
    if (typeof rv === 'number' && typeof lv === 'number') return Math.max(rv, lv);
    if (Array.isArray(rv) && Array.isArray(lv)) {
      var out = rv.slice();
      var ids = {};
      rv.forEach(function (x) { if (x && typeof x === 'object' && x.id != null) ids[String(x.id)] = 1; });
      lv.forEach(function (x) {
        if (x && typeof x === 'object' && x.id != null && ids[String(x.id)]) return; // 같은 항목 — 계정 것 유지
        var s = JSON.stringify(x);
        for (var i = 0; i < out.length; i++) { if (JSON.stringify(out[i]) === s) return; }
        out.push(x);
      });
      return out;
    }
    if (typeof rv === 'string' && typeof lv === 'string') {
      if (CLAIM_JOIN_FIELDS.indexOf(field) < 0) return rv;   // 설정·이름 등은 계정 값
      if (!lv.trim() || rv === lv || rv.indexOf(lv) >= 0) return rv;
      if (!rv.trim()) return lv;
      return rv + '\n' + lv;
    }
    if (typeof rv === 'object' && typeof lv === 'object'
        && !Array.isArray(rv) && !Array.isArray(lv)) {
      var o = Object.assign({}, rv);
      Object.keys(lv).forEach(function (k) {
        o[k] = (k in rv) ? claimMergeVal(rv[k], lv[k], k) : lv[k];
      });
      return o;
    }
    return rv;                                // 모양이 다르면 계정 값
  }
  // 시간표는 합칠 수가 없다 — 고른 쪽 것만 통째로 쓴다 (기본은 계정 시간표).
  // 고른 쪽에 시간표가 없으면 다른 쪽 것을 쓴다 — 어느 경우에도 비워 버리지 않는다.
  var TT_PICK_KEYS = ['blocks', 'ttFrom', 'ttTo', 'ttTall'];
  function hasBlocks(d) { return !!(d && Array.isArray(d.blocks) && d.blocks.length); }
  function claimMerge(remote, local, ttPick) {
    var out = {};
    SYNC_KEYS.forEach(function (k) {
      var v = claimMergeVal(remote ? remote[k] : undefined, local ? local[k] : undefined, k);
      if (v !== undefined) out[k] = v;
    });
    var src = (ttPick === 'local') ? local : remote;
    if (!hasBlocks(src)) src = (src === local) ? remote : local;
    if (src) TT_PICK_KEYS.forEach(function (k) { if (src[k] !== undefined) out[k] = src[k]; });
    return out;
  }

  /** 내 클라우드 행만 삭제 (RLS가 user_id = auth.uid()로 제한).
   *  renderer의 resetAllData()가 초기화할 때 호출한다. */
  window._mobileCloudDeleteMine = function () {
    var s = readSession();
    if (!s || s.guest || !s.uid) return Promise.resolve(false);
    if (_pushTimer) { clearTimeout(_pushTimer); _pushTimer = null; }
    return authFetch('/rest/v1/nekodesk_sync?user_id=eq.' + s.uid, { method: 'DELETE' })
      .then(function (r) { return !!(r && r.ok); })
      .catch(function () { return false; });
  };

  /**
   * 이 기기의 기록을 비울 때 동기화 흔적도 함께 버린다 (renderer 의 _wipeForOwner 가 부른다).
   * 기준선을 남겨 두면 다음 병합이 '비어 있는 이 기기'를 '지운 것'으로 읽어 클라우드까지 비운다.
   */
  window._mobileForgetSync = function (tag) {
    [SYNC_TS_KEY, DIRTY_KEY, BASE_KEY, LAST_PUSH_KEY, CLAIM_KEY].forEach(function (k) {
      try { localStorage.removeItem(k); } catch (e) {}
    });
    try { if (tag) localStorage.setItem(OWNER_KEY, tag); } catch (e) {}
  };

  /**
   * 알람이 울릴 때 폰을 떨게 한다.
   * 아이폰은 브라우저 vibrate 가 없어 Haptics 플러그인을 쓴다. 안드로이드는 둘 다 되지만
   * vibrate 가 무늬(길게-짧게-길게)를 낼 수 있어 그쪽을 먼저 쓴다.
   */
  window._mobileBuzz = function (kind) {
    var H = capPlugin('Haptics');
    if (kind === 'tap') {
      // 진동 모드에서 소리 대신 내는 손맛 — 아주 짧게
      try { if (navigator.vibrate && navigator.vibrate(40)) return; } catch (e) {}
      try { if (H && H.impact) H.impact({ style: 'LIGHT' }); } catch (e) {}
      return;
    }
    try {
      if (navigator.vibrate && navigator.vibrate([250, 120, 250, 120, 400])) return;
    } catch (e) {}
    if (H && H.vibrate) {
      // 아이폰은 한 번에 길게 못 떨어 세 번 나눠 떤다
      [0, 350, 700].forEach(function (ms) {
        setTimeout(function () { try { H.vibrate({ duration: 300 }); } catch (e) {} }, ms);
      });
    }
  };

  /**
   * 게스트로 쓴 기록을 이 계정이 물려받는다고 표시한다 (renderer 가 물어본 뒤에 부른다).
   * opts.blocks 는 어느 쪽 시간표를 쓸지 — local(이 기기) 또는 remote(계정).
   */
  window._mobileMarkClaim = function (opts) {
    try {
      localStorage.setItem(CLAIM_KEY, '1');
      localStorage.setItem(CLAIM_TT_KEY, (opts && opts.blocks === 'local') ? 'local' : 'remote');  // 기본은 계정 시간표
      localStorage.setItem(DIRTY_KEY, '1');
    } catch (e) {}
  };

  /**
   * 폰의 소리 모드(소리·진동·무음)를 받아 둔다. 웹뷰의 소리는 미디어 볼륨으로 나서
   * 진동 모드여도 그냥 나 버리기 때문에, 앱이 소리를 내기 전에 window._ringerMode 를 본다.
   * 안드로이드 네이티브가 처음 한 번 답하고 바뀔 때마다 알려 준다. 앱을 다시 볼 때도 한 번 더 묻는다.
   * 아이폰은 벨소리 스위치를 앱에서 읽을 길이 없어 값이 비고, 앱은 늘 소리로 본다.
   */
  function installRingerWatch() {
    var nb = widgetBridge();
    if (!nb || typeof nb.getRingerMode !== 'function') return;
    var set = function (r) { window._ringerMode = (r && r.mode) || 'normal'; };
    var ask = function () {
      try { nb.getRingerMode().then(set, function () {}); } catch (e) {}
    };
    ask();
    try { nb.addListener('ringerMode', set); } catch (e) {}
    document.addEventListener('visibilitychange', function () { if (!document.hidden) ask(); });
    var App = capPlugin('App');
    if (App) { try { App.addListener('appStateChange', function (st) { if (st && st.isActive) ask(); }); } catch (e) {} }
  }

  /**
   * 서버에서 받은 소리 목록을 안드로이드 위젯에 넘긴다.
   * 위젯은 앱과 다른 프로세스라 파일로 건네야 한다 — 네이티브 쪽이 내려받아
   * 앱 전용 폴더에 두고 경로를 남긴다. 없으면 위젯은 내장 소리를 그대로 쓴다.
   */
  window._pushWidgetSounds = function (m) {
    var nb = widgetBridge();
    if (!nb || !nb.setSounds) return;
    try { nb.setSounds({ json: JSON.stringify(m) }); } catch (e) {}
  };

  /**
   * 계정 자체를 지운다 (로그인 정보 + 클라우드 기록).
   * 계정 삭제는 서비스 역할 열쇠가 있어야 해서 앱에서 직접 못 한다.
   * 함수 쪽에서 토큰으로 본인을 확인한 뒤 그 사람 계정만 지운다.
   */
  window._mobileDeleteAccount = function () {
    var s = readSession();
    if (!s || s.guest || !s.token) return Promise.resolve(false);
    if (_pushTimer) { clearTimeout(_pushTimer); _pushTimer = null; }
    // 토큰을 먼저 새로 받는다. 토큰은 한 시간이면 만료되는데, 만료된 채로 부르면
    // 게이트웨이가 401 을 주고 그 응답에는 CORS 머리글이 없어 브라우저가 통째로
    // 막아 버린다 — 그러면 401 을 보고 갱신해 다시 걸 기회조차 없다.
    return refreshToken()
      .then(function () {
        return authFetch('/functions/v1/delete-account', { method: 'POST', body: '{}' });
      })
      .then(function (r) {
        if (!r) return { ok: false, why: '서버에 닿지 못했어요' };
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (d && d.ok) return { ok: true };
          return { ok: false, why: (d && d.error) ? d.error : ('HTTP ' + r.status) };
        });
      })
      .catch(function (e) { return { ok: false, why: String(e && e.message || e) }; });
  };

  /**
   * 이 기기에 남은 것을 모두 지운다 (계정 삭제 · 데이터 초기화).
   * 앱 기록만 지우면 바탕화면 위젯에는 할 일이 그대로 남아 있어,
   * 지웠다고 생각한 사람이 다시 보게 된다.
   */
  window._mobileWipeLocal = function () {
    [STORAGE_KEY, SESSION_KEY, OWNER_KEY, SYNC_TS_KEY, DIRTY_KEY, CLAIM_KEY,
     BASE_KEY, LAST_PUSH_KEY].forEach(function (k) {
      try { localStorage.removeItem(k); } catch (e) {}
    });
    var nb = widgetBridge();
    if (nb && nb.clear) { try { return Promise.resolve(nb.clear()); } catch (e) {} }
    return Promise.resolve();
  };

  /** 클라우드 → 기기 */
  function syncPull(notify) {
    if (!loggedIn()) return Promise.resolve(false);
    // 올릴 것도 없고 기준선도 있으면 updated_at만 먼저 본다.
    // 바뀐 게 없으면 본문(수십 KB)을 받지 않으므로 자주 돌려도 가볍다.
    var quick = Promise.resolve(false);
    if (!_pushTimer && localStorage.getItem(DIRTY_KEY) !== '1' && readBase()) {
      quick = authFetch('/rest/v1/nekodesk_sync?select=updated_at', { method: 'GET' })
        .then(function (rh) { return rh && rh.ok ? rh.json() : null; })
        .then(function (hrows) {
          if (!hrows) return false;
          _syncReady = true;
          var hts = hrows.length ? String(hrows[0].updated_at || '') : '';
          if (hts && hts === (localStorage.getItem(SYNC_TS_KEY) || '')) {
            syncStatus('최신 (' + nowHHMM() + ')');
            return true;   // 더 받을 것 없음
          }
          return false;
        })
        .catch(function () { return false; });
    }
    return quick.then(function (done) {
      if (done) return false;
      return syncPullFull(notify);
    });
  }

  function syncPullFull(notify) {
    return authFetch('/rest/v1/nekodesk_sync?select=data,updated_at', { method: 'GET' })
      .then(function (r) {
        if (!r || !r.ok) {
          syncStatus('연결 실패' + (r ? ' (HTTP ' + r.status + ')' : ''));
          return null;
        }
        return r.json();
      })
      .then(function (rows) {
        if (rows === null) return false;
        _syncReady = true;                       // 조회 성공 → 이제 push 허용
        var remote = (rows && rows.length) ? rows[0].data : null;
        if (isEmptyPayload(remote)) {
          localStorage.removeItem(CLAIM_KEY);     // 합칠 원격 기록이 없음
          syncPush(true);                        // 클라우드가 비어 있으면 로컬을 올림
          syncStatus('클라우드 비어있음 (' + nowHHMM() + ')');
          return false;
        }
        // 게스트로 쓰던 기록을 이 계정이 물려받는 중인가.
        // 그 기록은 아직 어디에도 올라간 적이 없어서, 아래 '기준선 없음' 갈래로
        // 클라우드를 그대로 받아 버리면 그대로 사라진다. 그래서 먼저 본다.
        var claim = localStorage.getItem(CLAIM_KEY) === '1';
        // 기준선이 없으면(새로 설치·초기화 직후) 비교할 근거가 없다.
        // 병합하면 상대가 지운 항목을 되살리므로, 클라우드를 그대로 받아 기준선으로 삼는다.
        if (!readBase() && !claim) {
          var ok0 = applyRemote(remote);
          setBase(remote);
          localStorage.setItem(SYNC_TS_KEY, String(rows[0].updated_at || ''));
          localStorage.removeItem(CLAIM_KEY);
          syncStatus('받음 (' + nowHHMM() + ')');
          return ok0;
        }
        // 아직 안 올라간 내 변경이 있으면(앱을 껐다 켠 경우 포함) 원격으로 덮어쓰지 않고,
        // 원격과 병합한 결과를 올린다 — 양쪽 기기의 기록이 모두 살아남는다.
        if (claim || _pushTimer || localStorage.getItem(DIRTY_KEY) === '1') {
          var loc = collectLocal();
          var ttPick = localStorage.getItem(CLAIM_TT_KEY) || '';
          var merged = claim ? claimMerge(remote, loc, ttPick)
                             : merge3(readBase(), loc, remote);
          merged = applyNotesMerge(merged, loc, remote);   // 일정은 항목별로 다시 판정
          merged = pickDated(merged, readBase(), loc, remote);  // 물·비타민은 날짜를 먼저 본다
          // 설정 목록은 통째로 — 합치기 중에는 기준선이 없어 기기 값이 이기므로 건너뛴다
          if (!claim) merged = pickWhole(merged, readBase(), loc, remote);
          applyRemote(merged);
          // 기준선은 여기서 옮기지 않는다. 아직 클라우드에 올라가지 않았는데
          // 옮겨 두면 곧이은 올리기가 '나는 안 고쳤다'로 보고 예전 값을 도로 올린다.
          localStorage.removeItem(CLAIM_KEY);
          localStorage.removeItem(CLAIM_TT_KEY);
          if (claim) toast('info', '☁️ 동기화', '게스트로 쓴 기록을 계정에 합쳤어요');
          syncStatus('내 변경 병합 (' + nowHHMM() + ')');
          return syncPush(true);
        }
        // 기기 시계와 서버 시계를 비교하면 시간차로 최신글을 놓칠 수 있음.
        // 서버가 돌려준 값이 마지막으로 본 값과 다르면 갱신한다.
        var remoteTs = String(rows[0].updated_at || '');
        var seenTs = localStorage.getItem(SYNC_TS_KEY) || '';
        if (remoteTs && remoteTs !== seenTs) {
          var ok = applyRemote(remote);
          setBase(remote);
          localStorage.setItem(SYNC_TS_KEY, remoteTs);
          if (ok && notify) toast('info', '☁️ 동기화', 'PC의 최신 내용을 가져왔어요');
          syncStatus('받음 (' + nowHHMM() + ')');
          return ok;
        }
        syncStatus('최신 (' + nowHHMM() + ')');
        return false;
      })
      .catch(function () { syncStatus('연결 오류'); return false; });
  }

  /** 기기 → 클라우드 */
  function syncPush(force) {
    if (!loggedIn()) { pushStatus('로그인 필요'); return Promise.resolve(false); }
    if (!_syncReady && !force) { pushStatus('연결 대기 중'); return Promise.resolve(false); }
    var s = readSession();
    if (!s || !s.uid) { pushStatus('계정 정보 없음 (재로그인 필요)'); return Promise.resolve(false); }
    var local = collectLocal();
    // 업로드는 '통째로 덮어쓰기'이므로, 올리기 직전에 클라우드의 현재 내용을 읽어
    // 병합한다 — 상대 기기가 방금 올린(내가 아직 안 받은) 기록을 지우지 않기 위해.
    var pushed = null;                       // 실제로 올린 것 (기준선은 이걸로 잡아야 한다)
    var pulledIn = false;                    // 올리는 길에 상대 변경을 받아왔는가
    // 텅 빈 기기가 아직 한 번도 올린 적이 없다면(기준선 없음) 올리는 순간 클라우드
    // 기록을 지우게 된다. 확인하기 전까지는 막아 둔다 — 못 읽었으면 막은 채로 둔다.
    var blocked = isEmptyPayload(local) && !readBase();
    var readOk = false;                      // 클라우드를 실제로 읽어 봤는가
    return authFetch('/rest/v1/nekodesk_sync?select=data', { method: 'GET' })
      .then(function (rg) { readOk = !!(rg && rg.ok); return readOk ? rg.json() : null; })
      .then(function (rows) {
        var remote = (rows && rows.length) ? rows[0].data : null;
        // 클라우드도 비어 있으면 지울 것이 없다 — 이때는 올려서 기준선을 만든다.
        // 여기까지 막고 있었던 탓에 기준선이 영영 생기지 않아, 할 일이 없는 기기는
        // 고양이 기분만 바꿔서는 영영 올리지 못했다.
        if (blocked && readOk && isEmptyPayload(remote)) blocked = false;
        if (blocked) return null;
        var payload = remote ? merge3(readBase(), local, remote) : local;
        if (remote) payload = applyNotesMerge(payload, local, remote);   // 일정은 항목별로
        if (remote) payload = pickDated(payload, readBase(), local, remote);
        if (remote) payload = pickWhole(payload, readBase(), local, remote);
        pulledIn = SYNC_KEYS.some(function (k) { return !jeq(local[k], payload[k]); });
        payload._device = 'mobile';              // 어느 기기가 올렸는지 진단용
        pushed = payload;
        var body = { user_id: s.uid, data: payload, updated_at: new Date().toISOString() };
        return authFetch('/rest/v1/nekodesk_sync?on_conflict=user_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(body)
        });
      }).then(function (r) {
      if (blocked) { pushStatus('올릴 내용 없음'); return false; }
      var ok = !!(r && r.ok);
      if (ok) {
        localStorage.removeItem(DIRTY_KEY);
        try { _clearNativeToggles(); } catch (e) {}
        // 서버가 기록한 시각을 그대로 저장해 두어야 다음 비교가 정확함
        r.json().then(function (back) {
          if (back && back[0] && back[0].updated_at) {
            localStorage.setItem(SYNC_TS_KEY, String(back[0].updated_at));
          }
        }).catch(function () {});
        // 올리는 길에 합친 상대 변경을 이 기기 화면에도 반영한다.
        // 이걸 빼먹으면 기준선만 앞서 가고, 다음 병합이 그 차이를 '내가 고쳤다'로 보고
        // 예전 값을 도로 올려 버린다 — 상대가 올린 고양이 기분이 되돌려지던 원인.
        var applied = local;
        if (pulledIn) {
          try { applyRemote(pushed); } catch (e) {}
          applied = {};
          SYNC_KEYS.forEach(function (k) { if (pushed[k] !== undefined) applied[k] = pushed[k]; });
        }
        // 방금 올린 로컬 상태를 기억해 둔다 (다음 비교 기준)
        try { localStorage.setItem(LAST_PUSH_KEY, JSON.stringify(applied)); } catch (e) {}
        setBase(pushed || local);            // 클라우드에 있는 것과 같아야 한다
        pushStatus('완료 (' + nowHHMM() + ')');
      } else {
        pushStatus('실패' + (r ? ' HTTP ' + r.status : ''));
        // 409 는 없는 계정을 가리켰다는 신호일 수 있다 (user_id 외래키 위반).
        // 계정이 살아 있는지 물어보고, 지워졌으면 내보낸다.
        if (r && r.status === 409) verifySession();
      }
      return ok;
    }).catch(function () { pushStatus('오류'); return false; });
  }

  function schedulePush() {
    if (!loggedIn()) return;
    bump();                        // 내가 고쳤다 — 상대 것도 자주 확인한다
    localStorage.setItem(DIRTY_KEY, '1');   // 앱이 죽어도 '안 올라간 변경 있음'이 남도록
    if (!_syncReady) { pushStatus('연결 대기 중'); return; }
    clearTimeout(_pushTimer);
    _pushTimer = setTimeout(function () {
      _pushTimer = null;
      syncPush();
    }, 1000);   // 편집이 멎고 1초 뒤 올림
  }

  /** 예약된 업로드를 기다리지 않고 즉시 실행 (앱이 백그라운드로 갈 때) */
  function flushPush() {
    if (!loggedIn() || !_syncReady) return;
    if (_pushTimer) { clearTimeout(_pushTimer); _pushTimer = null; }
    if (localStorage.getItem(DIRTY_KEY) === '1') { syncPush(); return; }
    pushIfChanged();
  }

  /** saveState에 업로드 훅을 건다. 아직 정의 전이면 잠시 뒤 다시 시도한다. */
  function wrapSaveState(tries) {
    if (typeof window.saveState === 'function') {
      if (!window.saveState._syncWrapped) {
        var orig = window.saveState;
        window.saveState = function () {
          orig.apply(this, arguments);
          schedulePush();
          try { pushWidget(false); } catch (e) {}
          try { scheduleNotiSync(); } catch (e) {}
        };
        window.saveState._syncWrapped = true;
      }
      return;
    }
    if (tries < 10) setTimeout(function () { wrapSaveState(tries + 1); }, 500);
  }


  // ═══════════════════════════════════════════════
  // 폰 알림 — 앱이 꺼져 있어도 울리도록 미리 예약한다
  // ═══════════════════════════════════════════════
  //
  // 앱 안에서 냥 소리를 내는 방식은 화면을 켜 두고 있을 때만 통했다.
  // 안드로이드는 뒤로 간 웹뷰의 타이머를 얼려 버리므로, 알람이 울릴
  // 시각을 시스템에 미리 넘겨 두어야 한다.
  //
  // 시각이 바뀌면 통째로 지우고 다시 넣는다. 개수가 수십 개뿐이라
  // 부분 갱신을 따지는 것보다 이쪽이 틀릴 여지가 적다.

  var NOTI_WORDS = {
    ko: { water: '물 마실 시간', waterBody: '물 한 잔 마시고 와요',
          vita: '영양제 먹을 시간', vitaBody: '오늘 챙길 영양제가 남아 있어요', alarm: '알람' },
    en: { water: 'Water time', waterBody: 'Go grab a glass of water',
          vita: 'Supplement time', vitaBody: "Don't forget today's supplements", alarm: 'Alarm' },
    ja: { water: '水を飲む時間', waterBody: 'コップ一杯どうぞ',
          vita: 'サプリの時間', vitaBody: '今日の分がまだ残っています', alarm: 'アラーム' }
  };

  var NOTI_CHANNEL = 'neko_remind';
  // 아이폰 번들 맨 위 · 안드로이드 res/raw 양쪽에 같은 이름으로 둔다
  var NOTI_SOUND = 'neko_noti.wav';
  var _notiPlugin = null;
  var _notiTimer = null;
  var _notiLastPlan = '';
  var _notiKey = 'noti_checking';   // 설정 화면에 보여 줄 상태 (문구 열쇠)
  var _notiExtra = '';              // 오류 메시지처럼 번역할 수 없는 꼬리말
  var _notiCount = 0;
  var _notiExact = null;            // 정확한 시각으로 울릴 수 있는가 (안드로이드 12+)

  /** 사전에 없으면 열쇠 대신 대비 문구를 쓴다 (사전은 renderer 쪽에 있다) */
  function LL(key, fallback) {
    try {
      if (typeof window.L === 'function') {
        var v = window.L(key);
        if (v && v !== key) return v;
      }
    } catch (e) {}
    return fallback || key;
  }

  /**
   * 안드로이드 12부터 '정확한 시각 알람'은 따로 허용을 받아야 한다.
   *
   * 허용이 없으면 플러그인은 오류를 내지 않고 조용히 '대략 그때쯤' 예약으로
   * 떨어진다(setAndAllowWhileIdle). 그래서 앱은 '허용됨'이라고 적어 두는데
   * 실제로는 몇 분씩 늦게 울렸다. 상태를 물어서 있는 그대로 적는다.
   */
  function checkExactNoti() {
    var N = notiPlugin();
    if (!N || !N.checkExactNotificationSetting) return Promise.resolve(null);
    return N.checkExactNotificationSetting()
      .then(function (st) {
        _notiExact = st && st.exact_alarm ? st.exact_alarm : null;
        return _notiExact;
      })
      .catch(function () { _notiExact = null; return null; });
  }

  function notiSay(key, n, extra) {
    _notiKey = key;
    _notiExtra = extra || '';
    if (n !== undefined) _notiCount = n;
    renderNotiRow();
  }

  /**
   * '폰 알림' 줄을 설정 탭의 동기화 줄 바로 아래에 붙인다.
   *
   * 처음에는 알림 설정 팝업에 넣었는데 화면에 나타나지 않았다. 팝업이
   * 열리는 시점을 가로채는 방식이라 어긋날 자리가 많았다. 동기화 줄은
   * 감시자가 1초마다 다시 그리는 게 확인된 자리라 여기에 붙인다.
   *
   * 권한 요청은 사용자가 버튼을 눌렀을 때 한다 — 앱을 켜자마자 물으면
   * 기기에 따라 창이 안 뜨고 그대로 거절로 남는다.
   */
  function renderNotiRow() {
    var anchor = document.getElementById('syncStatus');
    if (!anchor || !anchor.parentElement) return;
    var box = document.getElementById('nekoNotiRow');
    if (!box) {
      box = document.createElement('div');
      box.id = 'nekoNotiRow';
      box.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;'
        + 'margin:0 0 10px;font-size:12px;color:var(--gray);line-height:1.5';
      anchor.parentElement.insertBefore(box, anchor.nextSibling);
    }
    var need = (_notiKey !== 'noti_ok' && _notiKey !== 'noti_ok_approx');
    var state = LL(_notiKey) + (_notiExtra ? ': ' + _notiExtra : '');
    var cnt = _notiCount ? ' · ' + LL('noti_scheduled', '예약 {n}건').replace('{n}', _notiCount) : '';
    var html = '<span style="flex:1;min-width:0">' + LL('noti_label', '📱 폰 알림') + ': ' + state + cnt + '</span>';
    if (need) {
      html += '<button class="btn btn-y" style="font-size:11px;padding:4px 10px" '
            + 'onclick="window.__nekoAskNoti()">' + LL('noti_enable', '알림 켜기') + '</button>';
    }
    // 알림은 되는데 '정확한 시각'만 막힌 경우 — 늦게 울리는 이유를 여기 적는다
    if (!need && _notiExact && _notiExact !== 'granted') {
      html += '<div style="flex-basis:100%;font-size:11px;color:var(--yellow);line-height:1.5">'
            + LL('noti_exact_off', '⏰ 알람이 몇 분 늦게 울릴 수 있어요. 정확한 시각으로 받으려면 켜 주세요.')
            + '</div>'
            + '<button class="btn btn-y" style="font-size:11px;padding:4px 10px" '
            + 'onclick="window.__nekoAskExact()">' + LL('noti_exact_btn', '정확한 시각으로 받기') + '</button>';
    }
    if (box.innerHTML !== html) box.innerHTML = html;
  }

  // 버튼에서 부를 수 있게 밖으로 낸다
  window.__nekoAskNoti = function () {
    var N = notiPlugin();
    if (!N) return;
    notiSay('noti_asking');
    Promise.resolve(N.requestPermissions ? N.requestPermissions() : null)
      .then(function (st) {
        if (st && st.display === 'granted') { _notiLastPlan = ''; syncNotifications(); }
        else notiSay('noti_denied');
      })
      .catch(function (e) { notiSay('noti_error', undefined, e && e.message ? e.message : String(e)); });
  };

  /**
   * 알람을 새로 만든 그 순간에 확인한다.
   *
   * 알람을 처음 만드는 사람에게는 이때가 가장 알맞다 — 늦게 울리면 안 되는
   * 물건을 방금 만들었으니 왜 켜야 하는지 설명할 필요도 없다.
   */
  function hookAlarmAdd() {
    var orig = window.addAlarm;
    if (typeof orig !== 'function' || orig.__nekoHooked) return;
    var wrapped = function () {
      var before = (window.S && Array.isArray(window.S.alarms)) ? window.S.alarms.length : 0;
      var out = orig.apply(this, arguments);
      var after = (window.S && Array.isArray(window.S.alarms)) ? window.S.alarms.length : 0;
      if (after > before) {
        checkExactNoti().then(function (ex) {
          renderNotiRow();
          nudgeExactOnce(after);
        });
      }
      return out;
    };
    wrapped.__nekoHooked = true;
    window.addAlarm = wrapped;
  }

  // 설정에서 켜고 돌아왔는지 본다. 켰으면 예약을 정확한 시각으로 새로 넣는다.
  function watchExactReturn() {
    var recheck = function () {
      if (document.hidden) return;
      var was = _notiExact;
      checkExactNoti().then(function (now) {
        renderNotiRow();
        // 막혀 있던 것이 풀렸으면 예약을 다시 — 예전 것은 대략 시각으로 들어가 있다
        if (was && was !== 'granted' && now === 'granted') {
          _notiLastPlan = '';
          syncNotifications();
        }
      });
    };
    document.addEventListener('visibilitychange', recheck);
    var App = capPlugin('App');
    if (App) { try { App.addListener('appStateChange', function (st) { if (st && st.isActive) recheck(); }); } catch (e) {} }
  }

  /**
   * 정확한 시각 알람을 켜러 안드로이드 설정 화면으로 보낸다.
   *
   * 앱이 스스로 켤 수는 없다 — 안드로이드가 일부러 사람 손을 거치게 해 두었다.
   * 다만 돌아올 때 결과를 그대로 돌려주므로, 켰으면 그 자리에서 예약을 새로 넣는다.
   * (예전 예약은 이미 '대략 그때쯤' 으로 들어가 있어 새로 넣어야 정확해진다)
   */
  window.__nekoAskExact = function () {
    var N = notiPlugin();
    if (!N || !N.changeExactNotificationSetting) return;
    markExactAsked();
    Promise.resolve(N.changeExactNotificationSetting())
      .then(function (st) {
        _notiExact = st && st.exact_alarm ? st.exact_alarm : _notiExact;
        if (_notiExact === 'granted') { _notiLastPlan = ''; syncNotifications(); }
        renderNotiRow();
      })
      .catch(function () {});
  };

  // ── 처음 깔거나 새로 올렸을 때 알림을 물어본다 ──────────────
  //
  // 설정 안의 줄 하나로는 거기에 그런 것이 있는 줄도 모르고 지나친다.
  // 알림은 켜야 쓸모가 있는 것이라, 깔고 나서 한 번은 제대로 물어본다.
  // 판이 바뀌면(업데이트) 한 번 더 — 그 사이에 새로 생긴 알림이 있을 수 있다.

  var NOTI_VER_KEY = 'neko_noti_asked_ver';

  function notiIntroShow() {
    if (document.getElementById('nekoNotiIntro')) return;

    var wrap = document.createElement('div');
    wrap.id = 'nekoNotiIntro';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9480;background:rgba(0,0,0,0.72);'
      + 'display:flex;align-items:center;justify-content:center;padding:20px';

    var card = document.createElement('div');
    card.style.cssText = 'width:min(320px,92vw);background:var(--panel,#2e2e35);'
      + 'border:2px solid var(--frame,#e87aa4);border-radius:10px;padding:18px 16px;'
      + 'font-family:inherit;text-align:center';

    var h = document.createElement('div');
    h.style.cssText = 'font-size:15px;font-weight:700;color:var(--white,#f4f4f8);margin-bottom:10px';
    h.textContent = LL('noti_intro_title', '🔔 알림을 켤까요?');

    var p = document.createElement('div');
    p.style.cssText = 'font-size:12px;color:var(--gray,#b0b0bc);line-height:1.7;margin-bottom:16px';
    p.textContent = LL('noti_intro_body',
      '알람·물·영양제를 제때 알려 드리려면 알림이 필요해요. 앱을 꺼 두어도 울립니다.');

    var ok = document.createElement('button');
    ok.className = 'btn btn-y';
    ok.style.cssText = 'width:100%;font-size:13px;padding:9px 0;margin-bottom:7px';
    ok.textContent = LL('noti_intro_ok', '알림 켜기');

    var no = document.createElement('button');
    no.className = 'btn';
    no.style.cssText = 'width:100%;font-size:12px;padding:7px 0';
    no.textContent = LL('noti_intro_later', '나중에');

    var close = function () { try { wrap.remove(); } catch (e) {} };
    no.onclick = close;
    ok.onclick = function () {
      close();
      notiIntroAsk();
    };

    card.appendChild(h); card.appendChild(p); card.appendChild(ok); card.appendChild(no);
    wrap.appendChild(card);
    document.body.appendChild(wrap);
  }

  /**
   * 허용을 차례로 받는다.
   *
   * 먼저 알림 자체를 받고(안드로이드 13+ 는 이것도 물어야 한다), 그게 되면
   * 정확한 시각까지 이어서 묻는다. 둘을 한꺼번에 물을 수는 없다 — 하나는
   * 보통 권한이고 하나는 설정 화면이라 가는 길이 다르다.
   */
  function notiIntroAsk() {
    var N = notiPlugin();
    if (!N) return;
    Promise.resolve(N.requestPermissions ? N.requestPermissions() : null)
      .then(function (st) {
        if (!st || st.display !== 'granted') { notiSay('noti_denied'); return null; }
        _notiLastPlan = '';
        syncNotifications();
        return checkExactNoti();
      })
      .then(function (ex) {
        // 알림은 켜졌는데 시각만 대략이면, 이어서 그 화면으로 보낸다
        if (ex && ex !== 'granted' && typeof window.__nekoAskExact === 'function') {
          markExactAsked();
          window.__nekoAskExact();
        }
      })
      .catch(function () {});
  }

  /** 이 판에서 아직 안 물어봤으면 물어본다 */
  function notiIntroIfNew() {
    var run = function (ver) {
      var seen = null;
      try { seen = localStorage.getItem(NOTI_VER_KEY); } catch (e) {}
      if (seen === ver) return;                 // 이 판에서는 이미 물어봤다
      try { localStorage.setItem(NOTI_VER_KEY, ver); } catch (e) {}
      var N = notiPlugin();
      if (!N) return;
      // 이미 다 켜져 있으면 굳이 묻지 않는다
      Promise.resolve(N.checkPermissions ? N.checkPermissions() : { display: 'granted' })
        .then(function (st) {
          var okDisplay = st && st.display === 'granted';
          return checkExactNoti().then(function (ex) {
            if (okDisplay && (!ex || ex === 'granted')) return;   // 손댈 것이 없다
            notiIntroShow();
          });
        })
        .catch(function () {});
    };
    var App = capPlugin('App');
    if (App && App.getInfo) {
      App.getInfo()
        .then(function (i) { run(String((i && i.version) || '?')); })
        .catch(function () { run('?'); });
    } else { run('?'); }
  }

  // 한 번 물어봤는지 (기기마다 따로 적어 둔다 — 계정을 옮겨도 이건 기기 사정이다)
  var EXACT_ASKED_KEY = 'neko_exact_asked';
  function exactAsked() {
    try { return localStorage.getItem(EXACT_ASKED_KEY) === '1'; } catch (e) { return false; }
  }
  function markExactAsked() {
    try { localStorage.setItem(EXACT_ASKED_KEY, '1'); } catch (e) {}
  }

  /**
   * 알람이 있는데 정확한 시각이 막혀 있으면 한 번은 제대로 물어본다.
   *
   * 설정 구석의 한 줄로는 못 보고 지나친다. 알람은 늦으면 소용이 없으니,
   * 알람을 쓰는 사람에게는 눈에 띄게 한 번 알린다. 물어본 뒤로는 설정 줄에만 둔다.
   */
  function nudgeExactOnce(alarmCount) {
    if (!alarmCount || exactAsked()) return;
    if (!_notiExact || _notiExact === 'granted') return;
    markExactAsked();
    try {
      if (typeof window.toast === 'function') {
        window.toast('alert', LL('noti_exact_title', '⏰ 알람이 늦게 울려요'),
                     LL('noti_exact_ask', '설정 탭에서 \'정확한 시각으로 받기\' 를 켜 주세요.'), 9000);
      }
    } catch (e) {}
  }

  /**
   * 알림 플러그인을 잡는다.
   *
   * 이 앱은 번들러를 안 쓰므로 window.Capacitor 는 안드로이드가 넣어 준
   * native-bridge 가 만든 것뿐이다. 기기에 따라 registerPlugin 이 없고
   * Capacitor.Plugins 만 있는 경우가 있어(위젯 쪽은 그 갈래로 잡혔다)
   * 양쪽을 다 본다. 못 찾으면 다음에 다시 해 본다 — 처음 한 번에
   * null 로 굳혀 두면 늦게 올라온 다리를 영영 못 잡는다.
   */
  function notiPlugin() {
    if (_notiPlugin) return _notiPlugin;
    try {
      var C = window.Capacitor;
      if (!C || typeof C.getPlatform !== 'function') return null;
      var plat = C.getPlatform();
      if (plat !== 'android' && plat !== 'ios') return null;
      if (C.Plugins && C.Plugins.LocalNotifications) _notiPlugin = C.Plugins.LocalNotifications;
      else if (typeof C.registerPlugin === 'function') _notiPlugin = C.registerPlugin('LocalNotifications');
    } catch (e) {}
    return _notiPlugin;
  }

  /** 알림 통로를 만든다 — 소리·진동은 사용자가 기기 설정에서 바꿀 수 있다 */
  function ensureNotiChannel(N) {
    if (!N.createChannel) return Promise.resolve();
    return N.createChannel({
      id: NOTI_CHANNEL,
      name: 'NEKO DESK 알림',
      description: '알람 · 물 · 비타민',
      importance: 4,               // 소리를 내며 뜨는 등급
      visibility: 1,
      sound: 'cat01.mp3',          // res/raw/cat01.mp3
      vibration: true
    }).catch(function () {});
  }

  function hhmmToParts(s) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
    return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
  }

  /** 물 알림을 넣을 시각대 (모바일은 한 시간에 한 번) */
  function waterHours(src) {
    if (src.waterOff) return [];                 // 아예 꺼 두었으면 안 넣는다
    var a = parseInt(src.waterFrom, 10), b = parseInt(src.waterTo, 10);
    if (!(a >= 0 && a <= 23)) a = 9;
    if (!(b >= 1 && b <= 24) || b <= a) b = Math.min(24, a + 9);
    if (b - a > 16) b = a + 16;                  // 하루에 너무 많이 넣지 않는다
    var out = [];
    for (var h = a; h < b; h++) out.push(h);
    return out;
  }

  /**
   * 지금 설정으로 넣어야 할 알림 목록을 만든다.
   * id는 종류마다 번호대를 나눠 두어 서로 밟지 않는다.
   */
  function buildNotifications(src) {
    var w = NOTI_WORDS[src.language] || NOTI_WORDS.ko;
    var list = [];

    // 물 — 정시마다
    waterHours(src).forEach(function (h, i) {
      list.push({
        id: 1000 + i,
        title: '💧 ' + w.water,
        body: w.waterBody,
        schedule: { on: { hour: h, minute: 0 }, allowWhileIdle: true }
      });
    });

    // 비타민 — 정해 둔 시각마다
    if (src.vitaminOn !== false) {
      var times = src.vitaminTimes;
      if (!Array.isArray(times) || !times.length) times = src.vitaminTime ? [src.vitaminTime] : [];
      times.forEach(function (tm, i) {
        var p = hhmmToParts(tm);
        if (!p || i >= 20) return;
        list.push({
          id: 2000 + i,
          title: '💊 ' + w.vita,
          body: w.vitaBody,
          schedule: { on: { hour: p.hour, minute: p.minute }, allowWhileIdle: true }
        });
      });
    }

    // 직접 등록한 알람 — 요일 반복
    (Array.isArray(src.alarms) ? src.alarms : []).forEach(function (a, i) {
      if (!a || a.on === false || i >= 30) return;
      var p = hhmmToParts(a.time);
      if (!p) return;
      var label = String(a.label || w.alarm);
      var days = (Array.isArray(a.days) && a.days.length) ? a.days : null;
      if (!days) {
        list.push({
          id: 3000 + i * 8,
          title: '⏰ ' + label, body: label,
          schedule: { on: { hour: p.hour, minute: p.minute }, allowWhileIdle: true }
        });
        return;
      }
      days.forEach(function (d) {
        if (!(d >= 0 && d <= 6)) return;
        list.push({
          id: 3000 + i * 8 + d,
          title: '⏰ ' + label, body: label,
          // Capacitor의 weekday는 일요일이 1
          schedule: { on: { weekday: d + 1, hour: p.hour, minute: p.minute }, allowWhileIdle: true }
        });
      });
    });

    list.forEach(function (n) {
      n.channelId = NOTI_CHANNEL;
      n.schedule.repeats = true;
      // 아이폰은 알림마다 소리를 따로 읽는다 (안드로이드는 위 통로의 소리를 쓴다).
      // 이걸 안 주면 아이폰은 기본 알림음으로 울린다 — 고양이 소리가 안 났던 까닭.
      // MP3 는 아이폰이 알림 소리로 받지 않아 wav 를 따로 둔다.
      n.sound = NOTI_SOUND;
    });
    return list;
  }

  /** 예약을 지금 설정에 맞춘다 (바뀐 게 없으면 아무것도 안 한다) */
  function syncNotifications() {
    var N = notiPlugin();
    if (!N) {
      // 무엇이 없어서 못 잡았는지 그대로 적는다 (다음에 바로 짚을 수 있게)
      var C = window.Capacitor;
      var why = !C ? 'Capacitor 없음'
        : (typeof C.getPlatform !== 'function' ? 'getPlatform 없음'
        : (C.getPlatform() !== 'android' && C.getPlatform() !== 'ios' ? ('platform=' + C.getPlatform())
        : ('Plugins=' + (C.Plugins ? Object.keys(C.Plugins).join(',') : '없음')
           + ' / registerPlugin=' + (typeof C.registerPlugin))));
      notiSay('noti_noplugin', 0, why);
      return;
    }
    var src = null;
    try { src = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) {}
    if (!src) src = getS();
    if (!src) return;

    var list = buildNotifications(src);
    var plan;
    try { plan = JSON.stringify(list); } catch (e) { return; }
    if (plan === _notiLastPlan) return;

    ensureNotiChannel(N).then(function () {
      return N.checkPermissions ? N.checkPermissions() : { display: 'granted' };
    }).then(function (st) {
      if (!st || st.display !== 'granted') {
        notiSay(st && st.display === 'denied' ? 'noti_off' : 'noti_notyet', 0);
        return null;                       // 요청은 버튼을 눌렀을 때만
      }
      // 예전 예약을 걷어내고 새로 넣는다
      return (N.getPending ? N.getPending() : Promise.resolve({ notifications: [] }))
        .then(function (pend) {
          var old = (pend && pend.notifications) || [];
          if (!old.length) return;
          return N.cancel({ notifications: old.map(function (o) { return { id: o.id }; }) });
        })
        .then(function () { return list.length ? N.schedule({ notifications: list }) : null; })
        .then(function () {
          _notiLastPlan = plan;
          // 넣는 데 성공했다고 정확한 시각인 것은 아니다 — 물어보고 적는다
          return checkExactNoti().then(function (ex) {
            notiSay(ex && ex !== 'granted' ? 'noti_ok_approx' : 'noti_ok', list.length);
            // 직접 등록한 알람이 있는 사람에게만 — 물·비타민은 몇 분 늦어도 괜찮다
            var alarms = (window.S && Array.isArray(window.S.alarms)) ? window.S.alarms.length : 0;
            nudgeExactOnce(alarms);
          });
        })
        .catch(function (e) {
          // 정확한 시각 예약이 막힌 기기에서는 대략적인 시각으로라도 넣는다
          list.forEach(function (n) { delete n.schedule.allowWhileIdle; });
          return N.schedule({ notifications: list }).then(function () {
            _notiLastPlan = plan;
            notiSay('noti_ok_approx', list.length);
          });
        });
    }).catch(function (e) {
      notiSay('noti_error', 0, e && e.message ? e.message : String(e));
    });
  }

  /** 설정이 바뀔 때마다 부르되, 연달아 불려도 한 번만 돌게 미룬다 */
  function scheduleNotiSync() {
    if (_notiTimer) clearTimeout(_notiTimer);
    _notiTimer = setTimeout(function () {
      _notiTimer = null;
      syncNotifications();
      // 다리가 아직 안 올라왔을 수 있다 — 몇 번 더 두드려 본다
      if (!_notiPlugin && _notiRetry < 6) { _notiRetry++; scheduleNotiSync(); }
    }, 2000);
  }
  var _notiRetry = 0;

  // ══════════════════════════════════════════════
  // 바탕화면 위젯 — D-day 전부와 어제·오늘·내일 할 일을 내보낸다
  // 네이티브(NekoWidget.java)가 이 내용을 받아 홈 화면에 그린다.
  // ══════════════════════════════════════════════
  var WIDGET_MAX_TODOS = 30;   // 오늘 칸에 보여줄 줄 수 (사실상 전부)
  var WIDGET_MAX_SIDE = 3;     // 어제·내일 칸에 보여줄 줄 수
  var _widgetLast = '';

  // 위젯에 쓰는 낱말 — 앱 언어를 따라간다
  var WIDGET_WORDS = {
    ko: { empty: '오늘 할 일이 없어요', head: '📝 오늘 할 일', done: '완료',
          am: '오전', pm: '오후', yday: '어제', tmr: '내일', none: '없음',
          water: '💧 오늘 마신 물', vita: '💊 영양제', table: '🕐 시간표', ttEmpty: '시간표가 비어 있어요',
          dows: ['일','월','화','수','목','금','토'] },
    en: { empty: 'Nothing scheduled today', head: '📝 Today', done: 'done',
          am: 'AM', pm: 'PM', yday: 'Yesterday', tmr: 'Tomorrow', none: 'None',
          water: '💧 Water today', vita: '💊 Supplements', table: '🕐 Timetable', ttEmpty: 'Timetable is empty',
          dows: ['Su','Mo','Tu','We','Th','Fr','Sa'] },
    ja: { empty: '今日の予定はありません', head: '📝 今日の予定', done: '完了',
          am: '午前', pm: '午後', yday: '昨日', tmr: '明日', none: 'なし',
          water: '💧 今日の水', vita: '💊 サプリ', table: '🕐 時間割', ttEmpty: '時間割がありません',
          dows: ['日','月','火','水','木','金','土'] }
  };

  var _widgetPlugin;   // undefined = 아직 안 찾아봄
  /** 네이티브 위젯 플러그인 — Android·iOS 공용 (없으면 null) */
  function widgetBridge() {
    if (_widgetPlugin !== undefined) return _widgetPlugin;
    _widgetPlugin = null;
    try {
      var C = window.Capacitor;
      if (!C || typeof C.getPlatform !== 'function') return null;
      var plat = C.getPlatform();
      if (plat !== 'android' && plat !== 'ios') return null;
      if (typeof C.registerPlugin === 'function') _widgetPlugin = C.registerPlugin('NekoWidget');
      else if (C.Plugins && C.Plugins.NekoWidget) _widgetPlugin = C.Plugins.NekoWidget;
    } catch (e) {}
    return _widgetPlugin;
  }

  /** 오늘에서 며칠 떨어진 날의 "yyyy-mm-dd" */
  function dayKey(offset) {
    var d = new Date();
    d.setDate(d.getDate() + (offset || 0));
    return d.getFullYear() + '-' +
           ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
           ('0' + d.getDate()).slice(-2);
  }
  function todayKey() { return dayKey(0); }

  /** 그 날짜의 살아 있는 일정을 순서대로 */
  function liveNotes(src, dateKey) {
    var tombs = src.calendarDeleted || {};
    var items = (src.calendarNotes || {})[dateKey];
    if (typeof items === 'string') items = [{ text: items, done: false }];
    if (!Array.isArray(items)) return [];
    return items
      .filter(function (it) { return it && it.text && !(it.id && tombs[it.id]); })
      .slice()
      .sort(function (a, b) { return (a.ord || 0) - (b.ord || 0); });
  }

  /** 어제·내일 칸 하나 분량 */
  function sideData(src, offset, label) {
    var list = liveNotes(src, dayKey(offset));
    return {
      label: label,
      total: list.length,
      todos: list.slice(0, WIDGET_MAX_SIDE).map(function (it) {
        return { text: String(it.text), done: !!it.done };
      })
    };
  }

  /** 예전 설정(출근·점심·퇴근)으로 월~금 칸을 만든다 (위젯이 빈 채로 뜨지 않게) */
  function blocksFromSchedule(src) {
    var s = src.schedule || {};
    if (!s.ws || !s.we) return [];
    var out = [];
    for (var d = 1; d <= 5; d++) {
      if (s.ls && s.le) {
        out.push({ day: d, start: s.ws, end: s.ls, label: '오전', type: 'work' });
        out.push({ day: d, start: s.ls, end: s.le, label: '점심', type: 'rest' });
        out.push({ day: d, start: s.le, end: s.we, label: '오후', type: 'work' });
      } else {
        out.push({ day: d, start: s.ws, end: s.we, label: '업무', type: 'work' });
      }
    }
    return out;
  }

  /** 시간표 격자에 필요한 것 — 칸들과 보여줄 시간 범위 */
  function weekTable(src, w) {
    var mins = function (hhmm) {
      var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
      return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
    };
    // 아직 시간표를 옮기지 않은 기기라면 예전 출근·점심·퇴근에서 만들어 쓴다
    var raw = Array.isArray(src.blocks) ? src.blocks : null;
    if (!raw || !raw.length) raw = blocksFromSchedule(src);

    var blocks = raw
      .filter(function (b) { return b && b.day >= 0 && b.day <= 6 && mins(b.start) >= 0 && mins(b.end) > mins(b.start); })
      .map(function (b) {
        var c = parseInt(b.color, 10);
        return { day: b.day, start: mins(b.start), end: mins(b.end),
                 label: String(b.label || ''), rest: b.type === 'rest',
                 color: (c >= 0 && c <= 5) ? c : -1 };
      });

    // 보여줄 범위 — 앱에서 정한 값을 쓰되 칸이 있으면 거기에 맞춘다
    var from = Math.floor((mins(src.ttFrom) >= 0 ? mins(src.ttFrom) : 8 * 60) / 60);
    var to = Math.ceil((mins(src.ttTo) > 0 ? mins(src.ttTo) : 20 * 60) / 60);
    if (blocks.length) {
      from = Math.floor(Math.min.apply(null, blocks.map(function (b) { return b.start; })) / 60);
      to = Math.ceil(Math.max.apply(null, blocks.map(function (b) { return b.end; })) / 60);
    }
    if (to <= from) to = from + 1;

    return { label: w.table, dows: w.dows, from: from, to: to,
             empty: w.ttEmpty, blocks: blocks.slice(0, 60) };
  }

  /** 위젯에 보낼 내용을 만든다 */
  function buildWidgetData() {
    var src = null;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) src = JSON.parse(raw);
    } catch (e) {}
    if (!src) src = getS() || {};

    var w = WIDGET_WORDS[src.language] || WIDGET_WORDS.ko;
    var out = {
      ddays: [],
      emptyText: w.empty,
      headTitle: w.head,
      doneWord: w.done,
      noneWord: w.none,
      todoTotal: 0,               // 오늘 전체 개수 (화면에는 몇 줄만 보여도)
      todoDone: 0,
      todosDate: todayKey(),      // 위젯이 '어제 것'을 계속 보여주지 않도록
      todos: []
    };

    // D-day — 등록된 것 전부, 대시보드와 같은 날짜순
    out.ddays = (src.ddays || [])
      .filter(function (d) { return d && d.date && d.title; })
      .slice()
      .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); })
      .map(function (d) { return { title: String(d.title), date: String(d.date) }; });

    // 오늘 할 일
    var today = liveNotes(src, todayKey());
    out.todoTotal = today.length;
    out.todoDone = today.filter(function (it) { return !!it.done; }).length;
    out.todos = today.slice(0, WIDGET_MAX_TODOS).map(function (it, idx) {
      var pm = it.ampm === 'pm';
      return {
        id: it.id || ('idx_' + idx),
        text: String(it.text),
        done: !!it.done,
        ampm: pm ? 'pm' : 'am',
        ampmLabel: pm ? w.pm : w.am
      };
    });

    // 어제 · 내일
    out.yesterday = sideData(src, -1, w.yday);
    out.tomorrow = sideData(src, 1, w.tmr);

    // 오늘 마신 물 · 챙겨 먹은 비타민 (날짜가 바뀌었으면 0으로 본다)
    var today = new Date().toDateString();
    var vitaGoal = parseInt(src.vitaminGoal, 10);
    if (!(vitaGoal >= 1 && vitaGoal <= 16)) vitaGoal = 1;
    var waterGoal = parseInt(src.waterGoal, 10);
    if (!(waterGoal >= 1 && waterGoal <= 16)) waterGoal = 8;
    out.health = {
      waterLabel: w.water, waterGoal: waterGoal,
      waterDone: (src.waterDate === today) ? Math.min(waterGoal, Number(src.waterCups) || 0) : 0,
      vitaLabel: w.vita, vitaGoal: vitaGoal,
      vitaDone: (src.vitaminDate === today) ? Math.min(vitaGoal, Number(src.vitaminTaken) || 0) : 0,
    };

    // 오늘 시간표
    out.table = weekTable(src, w);
    out.theme = String(src.theme || 'white');   // 위젯도 앱과 같은 배경 테마로

    // 고양이
    var catSrc = src.cat || {};
    ensureCatImage(catSrc.breed);
    out.cat = {
      // 그림을 아직 못 받았을 때만 쓰는 예비값. 앱에 넣어 둔 네 장 중 하나다.
      breed: CAT_SLUG[catSrc.breed] || 'white',
      image: (_catImg.key === catSrc.breed) ? _catImg.data : null,
      mood: Math.max(0, Math.min(100, Number(catSrc.mood) || 60)),
      name: String(catSrc.name || '냐옹이'),
      pts: Math.max(0, Number(src.pts) || 0)
    };
    return out;
  }

  // ── 위젯에 보낼 고양이 그림 ──────────────────────────
  // 고양이는 Supabase 에서 받아 오는데 위젯은 앱에 넣어 둔 그림만 쓸 수 있었다.
  // 그래서 새로 등록한 고양이는 이 표에 없어 전부 흰냥이로 보였다.
  // 이제 진짜 그림을 글자로 바꿔 함께 보낸다. 처음 넣어 둔 네 마리는
  // 그림을 받기 전까지 쓸 예비값으로만 남긴다.
  var CAT_SLUG = { custom_12: 'white', custom_13: 'tabby', custom_14: 'black', custom_15: 'pink' };
  var _catImg = { key: null, data: null };

  /** 고양이가 바뀌었으면 그림을 받아 둔다. 다 받으면 위젯을 한 번 더 보낸다. */
  function ensureCatImage(breedId) {
    if (!breedId || _catImg.key === breedId) return;
    var b = (window._customBreeds || {})[breedId];
    var url = b && b.image_url;
    if (!url) return;

    _catImg.key = breedId;      // 같은 그림을 거듭 받지 않도록 먼저 표시한다
    _catImg.data = null;
    fetch(url)
      .then(function (r) { return r.ok ? r.blob() : null; })
      .then(function (blob) {
        if (!blob) return '';
        return new Promise(function (res) {
          var fr = new FileReader();
          fr.onloadend = function () { res(String(fr.result || '')); };
          fr.onerror = function () { res(''); };
          fr.readAsDataURL(blob);
        });
      })
      .then(function (dataUrl) {
        if (_catImg.key !== breedId) return;   // 그 사이 다른 고양이로 갈아탔다
        if (!dataUrl) return;
        _catImg.data = dataUrl;
        try { pushWidget(true); } catch (e) {}
      })
      .catch(function () {});
  }

  /** 내용이 달라졌을 때만 네이티브로 넘긴다 */
  function pushWidget(force) {
    var nb = widgetBridge();
    if (!nb) return;                     // 안드로이드가 아니거나 플러그인 없음
    var json;
    try { json = JSON.stringify(buildWidgetData()); } catch (e) { return; }
    if (!force && json === _widgetLast) return;
    _widgetLast = json;
    try {
      var p = nb.push({ json: json });
      // 실패하면 다음 번에 다시 보내도록 기억해 둔 값을 지운다
      if (p && typeof p.catch === 'function') p.catch(function () { _widgetLast = ''; });
    } catch (e) { _widgetLast = ''; }
  }

  var _widgetPending = null;

  function applyWidgetToggles() {
    var nb = widgetBridge();
    if (!nb || !nb.getToggles) return Promise.resolve();
    return nb.getToggles().then(function (result) {
      if (!result) return;
      var toggles = result.toggles;
      if (!Array.isArray(toggles)) toggles = [];
      var waterAdd = Number(result.waterAdd) || 0;
      var vitaAdd = Number(result.vitaAdd) || 0;
      var catFeed = Number(result.catFeed) || 0;
      var catPlay = Number(result.catPlay) || 0;
      if (!toggles.length && waterAdd === 0 && vitaAdd === 0 && !catFeed && !catPlay) return;
      _widgetPending = { toggles: toggles, waterAdd: waterAdd, vitaAdd: vitaAdd, catFeed: catFeed, catPlay: catPlay };
      _applyWidgetPending();
    }).catch(function () {});
  }

  function _clearNativeToggles() {
    var nb = widgetBridge();
    if (nb && nb.clearPendingToggles) {
      try { nb.clearPendingToggles(); } catch (e) {}
    }
    _widgetPending = null;
  }

  function _applyWidgetPending() {
    if (!_widgetPending) return;
    var p = _widgetPending;
    var src = getS(); if (!src) return;
    var changed = false;
    if (p.toggles && p.toggles.length) {
      var notes = src.calendarNotes || {};
      p.toggles.forEach(function (t) {
        var items = notes[t.dateKey];
        if (typeof items === 'string') items = [{ text: items, done: false }];
        if (!Array.isArray(items)) return;
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].id === t.id) {
            if (items[i].done !== t.done) { items[i].done = t.done; changed = true; }
            break;
          }
        }
        notes[t.dateKey] = items;
      });
      src.calendarNotes = notes;
    }
    var today = new Date().toDateString();
    if (p.waterAdd) {
      if (src.waterDate !== today) { src.waterDate = today; src.waterCups = 0; }
      src.waterCups = Math.max(0, Math.min(8, (Number(src.waterCups) || 0) + p.waterAdd));
      p.waterAdd = 0;
      changed = true;
    }
    if (p.vitaAdd) {
      var vGoal = parseInt(src.vitaminGoal, 10);
      if (!(vGoal >= 1)) vGoal = 1;
      if (src.vitaminDate !== today) { src.vitaminDate = today; src.vitaminTaken = 0; }
      src.vitaminTaken = Math.max(0, Math.min(vGoal, (Number(src.vitaminTaken) || 0) + p.vitaAdd));
      p.vitaAdd = 0;
      changed = true;
    }
    if (p.catFeed > 0 || p.catPlay > 0) {
      if (!src.cat) src.cat = {};
      var moodAdd = ((p.catFeed || 0) + (p.catPlay || 0)) * 10;
      src.cat.mood = Math.min(100, Math.max(0, Number(src.cat.mood) || 60) + moodAdd);
      if (p.catFeed > 0) src.pts = Math.max(0, (Number(src.pts) || 0) - p.catFeed * 20);
      p.catFeed = 0;
      p.catPlay = 0;
      changed = true;
    }
    if (changed) {
      if (typeof window.saveState === 'function') window.saveState(src);
      pushWidget(true);
      try { repaintFromCloud(src); } catch (e) {}
    }
  }

  function startWidgetFeed() {
    wrapSaveState(0);
    if (!widgetBridge()) return;
    // 위젯은 이미 자기 SharedPreferences에 올바른 상태를 갖고 있으므로
    // 앱 시작 시 즉시 push하면 토글 반영 전 데이터로 위젯을 덮어쓴다.
    // 초기 push는 initSync → applyWidgetToggles 이후에 한다.
    setInterval(function () { pushWidget(false); }, 30000);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { pushWidget(true); return; }
      try { applyWidgetToggles().then(function () { pushWidget(true); }); } catch (e) {}
    });
    window.addEventListener('pagehide', function () { pushWidget(true); });
    var App = capPlugin('App');
    if (App) {
      App.addListener('appStateChange', function (st) {
        if (!st || !st.isActive) { pushWidget(true); return; }
        try { applyWidgetToggles().then(function () { pushWidget(true); }); } catch (e) {}
      });
    }
  }

  // ══════════════════════════════════════════════
  // 포토부스: 찍은 사진을 폰 갤러리에 저장
  // 웹뷰에서는 <a download> 가 아무 일도 하지 않아서, 캔버스 그림을
  // 네이티브(PhotoPlugin)로 넘겨 MediaStore에 넣는다.
  // ══════════════════════════════════════════════
  var _photoPlugin;
  function photoPlugin() {
    if (_photoPlugin !== undefined) return _photoPlugin;
    _photoPlugin = null;
    try {
      var C = window.Capacitor;
      if (C && typeof C.getPlatform === 'function' && C.getPlatform() === 'android'
          && typeof C.registerPlugin === 'function') {
        _photoPlugin = C.registerPlugin('NekoPhoto');
      }
    } catch (e) {}
    return _photoPlugin;
  }

  function stamp() {
    var d = new Date(), p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
           p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  /** renderer의 capturePhoto를 모바일용으로 감싼다 */
  function wrapCapturePhoto(tries) {
    var nb = photoPlugin();
    if (!nb) return;
    if (typeof window.capturePhoto === 'function' && !window.capturePhoto._mobile) {
      var orig = window.capturePhoto;
      window.capturePhoto = function () {
        var canvas = document.getElementById('photoCanvas');
        // 다이어리 사진 고르기처럼 콜백이 걸린 경우엔 원래 동작 그대로
        var hasCb = false;
        try { hasCb = (typeof _photoBoothCallback !== 'undefined') && !!_photoBoothCallback; }
        catch (e) {}
        if (hasCb || !canvas || !canvas.width) { return orig.apply(this, arguments); }

        var name = 'neko-' + stamp() + '.png';
        var data;
        try { data = canvas.toDataURL('image/png'); }
        catch (e) { toast('alert', '저장 실패', '사진을 만들지 못했어요'); return; }

        nb.save({ data: data, name: name }).then(function () {
          toast('reward', '찰칵!', '갤러리에 저장했어요 · ' + name);
        }).catch(function (err) {
          var m = (err && (err.message || err.errorMessage)) || '';
          toast('alert', '저장 실패', m || '갤러리에 저장하지 못했어요');
        });
      };
      window.capturePhoto._mobile = true;
      return;
    }
    if (tries < 20) setTimeout(function () { wrapCapturePhoto(tries + 1); }, 300);
  }

  function initSync() {
    if (!loggedIn()) {
      syncStatus(readSession() ? '구글 로그인 필요 (지금은 게스트)' : '로그인 필요');
      try {
        applyWidgetToggles().then(function () { pushWidget(true); });
      } catch (e) {}
      return;
    }
    // 앱 시작 시에도 데이터 주인 확인 (다른 계정 데이터면 비우고 재시작)
    var ses = readSession();
    if (ses && ses.email && enforceDataOwner(ses)) return;
    // 다른 기기에서 계정을 지웠을 수 있다 — 먼저 살아 있는지 확인한다
    verifySession();
    syncStatus('연결 중...');
    try {
      _lastPullAt = Date.now();
      syncPull(false).then(function () {
        return applyWidgetToggles();
      }).then(function () {
        pushWidget(true);
        try { pushIfChanged(); } catch (e) {}
      });
    } catch (e) { syncStatus('\uc624\ub958'); }
    setInterval(function () {
      renderSyncStatus();       // 아무 일이 없어도 t가 올라가는 게 보이도록
      // 받기가 넘어져도 올리기는 반드시 돌아야 한다 (따로 감싼다)
      try {
        // 올릴 게 밀려 있으면 주기와 상관없이 확인한다 (병합해서 올려야 하므로)
        if (pullDue() || localStorage.getItem(DIRTY_KEY) === '1' || _pushTimer) {
          _lastPullAt = Date.now();
          syncPull(false);
        }
      } catch (e) { syncStatus('\uc624\ub958: ' + (e && e.message ? e.message : e)); }
      try { pushIfChanged(); }   // 훅이 안 걸렸어도 바뀐 게 있으면 올린다
      catch (e) { pushStatus('\uc624\ub958: ' + (e && e.message ? e.message : e)); }
    }, 3000);   // 확인이 가벼워서 자주 돌아도 부담이 적다
    // 앱을 열면 최신 내용 확인, 백그라운드로 가면 예약된 업로드 즉시 실행
    var App = capPlugin('App');
    if (App) {
      App.addListener('appStateChange', function (st) {
        if (st && st.isActive) {
          bump(); _lastPullAt = Date.now();
          syncPull(false).then(function () { try { applyWidgetToggles(); } catch (e) {} });
        } else flushPush();
      });
    }
    // 앱 상태 신호가 안 오는 기기도 있어서 화면 표시 여부로도 한 번 더 본다
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { flushPush(); return; }
      bump();                        // 다시 보고 있다 — 곧바로 최신을 확인한다
      _lastPullAt = Date.now();
      try {
        syncPull(false).then(function () { try { applyWidgetToggles(); } catch (e) {} });
      } catch (e) {}
    });
  }

  // ═══════════════════════════════════════════════
  // Electron API 셰임
  // ═══════════════════════════════════════════════
  window.electronAPI = {
    // ── 창 제어: 모바일은 단일 화면이므로 전부 no-op ──
    openDashboard: function () {
      var d = document.getElementById('dashboard');
      if (d) d.classList.add('open');
    },
    closeDashboard: function () {},   // 모바일에서 대시보드는 항상 열려있음
    minimizeApp: function () {},
    quitApp: function () {},
    dragWindow: function () {},
    resetWidgetPos: function () {},
    moveToDisplay: function () {},
    enterLoginMode: function () {},
    enterWidgetMode: function () {},

    // ── 로그인 ──
    getSession: function () { return Promise.resolve(readSession()); },
    guestLogin: function () {
      var s = { email: 'guest', guest: true, isAdmin: false };
      writeSession(s);
      return Promise.resolve(s);
    },
    googleLogin: function () {
      return new Promise(function (resolve) {
        if (!capPlugin('App')) { resolve({ error: 'not_configured' }); return; }
        _pendingLogin = resolve;
        // prompt=select_account: 폰에 기본 로그인된 구글 계정이 자동 선택되는 것을 막고
        // 항상 계정 선택 화면을 띄운다 (PC와 다른 계정으로 로그인되는 사고 방지)
        openExternalUrl(
          PUBLIC_CFG.SUPABASE_URL + '/auth/v1/authorize?provider=google&prompt=select_account' +
          '&redirect_to=' + encodeURIComponent(LOGIN_CALLBACK)
        );
        // 3분 내에 콜백이 없으면 실패 처리
        setTimeout(function () {
          if (_pendingLogin === resolve) { _pendingLogin = null; resolve(null); }
        }, 180000);
      });
    },
    /** 로그아웃 전에 못 올린 변경을 올린다 (renderer 의 doLogout 이 부른다) */
    cloudSyncNow: function () {
      if (!loggedIn() || !_syncReady) return Promise.resolve(false);
      if (_pushTimer) { clearTimeout(_pushTimer); _pushTimer = null; }
      return localStorage.getItem(DIRTY_KEY) === '1' ? syncPush() : Promise.resolve(true);
    },
    logout: function () {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(SYNC_TS_KEY);
      localStorage.removeItem(DIRTY_KEY);
      return Promise.resolve(true);
    },

    // ── 설정/버전 ──
    getPublicConfig: function () { return Promise.resolve(PUBLIC_CFG); },
    getAppVersion: function () { return Promise.resolve(APP_VERSION); },

    // ── 외부 링크 (시스템 브라우저로) ──
    openExternal: function (url) { openExternalUrl(url); },

    // ── 분석/업데이트: no-op ──
    gaEvent: function () {},
    installUpdateNow: function () {},

    // ── 이벤트 구독: 모바일에서는 발생하지 않음 ──
    onUpdateStatus: function () {},
    onOpenDashboard: function () {},
    onToggleFollow: function () {},
    onPaymentResult: function () {}

    // 미정의(의도적) → renderer 가드가 폴백 처리:
    //   capturePhoto/choosePhotoDir (포토부스 파일 저장)
    //   openPaymentWindow (인앱 결제 → 외부 링크 폴백)
    //   setIgnoreMouseEvents/setFollow/getDisplays (데스크톱 전용)
    //   getAutoLaunch/setAutoLaunch (부팅 시 자동 실행 — 데스크톱 전용)
  };

  /**
   * 할 일 목록 차례를 폰에 맞게 바꾼다.
   * 캘린더(접을 수 있음) → 날짜별 할 일 → 알람 → D-day
   * 알람과 D-day 는 자주 안 쓰는데 위에 있어서 할 일이 한참 아래로 밀렸다.
   */
  function reorderSchedulePage() {
    var page = document.getElementById('dp-schedule');
    if (!page) return;
    var grid = page.querySelector('.grid2');
    if (!grid) return;

    var calCard = document.getElementById('calLeftGrid');
    calCard = calCard && calCard.closest ? calCard.closest('.card') : null;
    var alarmCard = document.getElementById('alarmList');
    alarmCard = alarmCard && alarmCard.closest ? alarmCard.closest('.card') : null;
    var ddayCard = document.getElementById('ddayList');
    ddayCard = ddayCard && ddayCard.closest ? ddayCard.closest('.card') : null;
    var todoCard = document.getElementById('calRightPanel');
    todoCard = todoCard && todoCard.closest ? todoCard.closest('.card') : null;

    // 캘린더 · 할 일 · 알람 · D-day 차례로 격자에 다시 담는다
    [calCard, todoCard, alarmCard, ddayCard].forEach(function (c) {
      if (c) grid.appendChild(c);
    });

    if (calCard) addCalendarFold(calCard);
  }

  /** 캘린더를 접었다 폈다 (접힘 상태는 기억한다) */
  function addCalendarFold(card) {
    if (card._mFolded) return;
    card._mFolded = true;
    var body = document.getElementById('calLeftGrid');
    if (!body) return;

    var hd = document.createElement('div');
    hd.className = 'm-fold';
    var open = localStorage.getItem('neko_m_cal_open') !== '0';
    var label = document.createElement('span');
    var chev = document.createElement('span');
    chev.className = 'chev';
    hd.appendChild(label);
    hd.appendChild(chev);
    card.insertBefore(hd, card.firstChild);

    var paint = function () {
      label.textContent = '📅 ' + (open ? '달력 접기' : '달력 펼치기');
      chev.textContent = open ? '▲' : '▼';
      body.style.display = open ? '' : 'none';
    };
    hd.onclick = function () {
      open = !open;
      try { localStorage.setItem('neko_m_cal_open', open ? '1' : '0'); } catch (e) {}
      paint();
    };
    // 여러 날에 넣기를 시작할 때 접혀 있으면 펴 준다 (안 그러면 날짜를 못 고른다)
    window.__nekoOpenCal = function () {
      if (open) return;
      open = true;
      try { localStorage.setItem('neko_m_cal_open', '1'); } catch (e) {}
      paint();
    };
    paint();
  }

  // ═══════════════════════════════════════════════
  // 탭 바: 아이콘 위 / 라벨 아래, 균등 너비
  // ═══════════════════════════════════════════════
  function formatTabs() {
    var tabs = document.querySelectorAll('#dashPanel .dash-tabs .dtab');
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (t.querySelector('.mtab-lbl')) continue;      // 이미 변환됨
      var raw = (t.textContent || '').trim();
      if (!raw) continue;
      var sp = raw.indexOf(' ');
      var ico = sp > 0 ? raw.slice(0, sp) : '';
      var lbl = sp > 0 ? raw.slice(sp + 1).trim() : raw;
      t.innerHTML = '';
      if (ico) {
        var si = document.createElement('span');
        si.className = 'mtab-ico'; si.textContent = ico;
        t.appendChild(si);
      }
      var sl = document.createElement('span');
      sl.className = 'mtab-lbl'; sl.textContent = lbl;
      t.appendChild(sl);
    }
  }

  // ═══════════════════════════════════════════════
  // 일정 수정: PC는 더블클릭, 모바일은 길게 누르기
  // ═══════════════════════════════════════════════
  function installLongPressEdit() {
    var timer = null;
    var x0 = 0, y0 = 0;
    var cancel = function () { if (timer) { clearTimeout(timer); timer = null; } };
    document.addEventListener('touchstart', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('.todo-text, [data-ekind]') : null;
      if (!el) return;
      cancel();
      var t0 = e.changedTouches[0];
      x0 = t0 ? t0.clientX : 0;
      y0 = t0 ? t0.clientY : 0;
      // 디데이·알람은 자기 종류와 번호를 달고 있다 — 할 일과 고치는 길이 다르다
      var kind = el.getAttribute && el.getAttribute('data-ekind');
      if (kind) {
        var eid = el.getAttribute('data-eid');
        timer = setTimeout(function () {
          timer = null;
          if (typeof window.editEntityName === 'function') window.editEntityName(kind, eid);
        }, 500);
        return;
      }
      var row = el.closest('.todo-item[data-idx]');
      if (!row) return;
      var idx = Number(row.dataset.idx);
      timer = setTimeout(function () {
        timer = null;
        if (typeof window.editDayItem === 'function') window.editDayItem(idx);
      }, 500);
    }, { passive: true });
    // 손가락이 조금 떨렸다고 그만두면 안 된다 — 아이폰은 가만히 누르고 있어도
    // touchmove 를 잘게 보낸다. 10px 넘게 움직였을 때만 화면을 넘기는 것으로 본다.
    document.addEventListener('touchmove', function (e) {
      if (!timer) return;
      var t = e.changedTouches[0];
      if (!t) return;
      if (Math.abs(t.clientX - x0) + Math.abs(t.clientY - y0) > 10) cancel();
    }, { passive: true });
    ['touchend', 'touchcancel'].forEach(function (ev) {
      document.addEventListener(ev, cancel, { passive: true });
    });
  }

  /**
   * 안내 문구를 폰에 맞춘다.
   *
   * 위에서 일정 수정을 '길게 누르기'로 바꿔 놓고도 문구는 PC 기준인
   * '더블클릭'으로 남아 있었다. 폰에서는 되지 않는 방법을 안내한 셈이다.
   * 동작을 바꾼 자리에서 문구도 함께 바꾼다 — PC 쪽 문구는 건드리지 않는다.
   */
  function fixTouchWording() {
    var T = null;
    try { T = (typeof STRINGS !== 'undefined') ? STRINGS : null; } catch (e) {}
    if (!T) return;
    var swap = {
      ko: [['더블클릭하면 수정할 수 있어요', '길게 누르면 수정할 수 있어요'],
           ['<b>글씨를 더블클릭</b>하면', '<b>글씨를 길게 누르면</b>']],
      en: [['Double-click to edit', 'Press and hold to edit'],
           ['<b>Double-click the text</b> to edit', '<b>Press and hold the text</b> to edit']],
      ja: [['ダブルクリックで編集', '長押しで編集'],
           ['<b>文字をダブルクリック</b>すると', '<b>文字を長押し</b>すると']]
    };
    Object.keys(swap).forEach(function (lang) {
      var d = T[lang];
      if (!d) return;
      ['todo_tip_html'].forEach(function (k) {
        if (typeof d[k] !== 'string') return;
        swap[lang].forEach(function (p) { d[k] = d[k].split(p[0]).join(p[1]); });
      });
    });
    // 이미 그려진 줄에도 반영한다 (다시 그리기를 기다리지 않도록)
    try {
      var hint = (typeof window.L === 'function') ? window.L('todo_edit_hint') : '';
      if (hint) {
        var rows = document.querySelectorAll('.todo-text[data-tip]');
        for (var i = 0; i < rows.length; i++) rows[i].setAttribute('data-tip', hint);
      }
    } catch (e) {}
  }


  /**
   * 폰은 화면이 좁다. 로고와 '실시간 시계와 동기화 중' 줄은 자리만 차지하므로
   * 머리말을 통째로 감춘다 (CSS 쪽에서). 다만 거기 있던 포인트 단추는 쓸 곳이
   * 있으니 홈 카드의 제목 줄로 옮긴다 — 고양이는 홈의 고양이 그림을 누르면 된다.
   */
  // 포인트 단추를 사이클 카드 제목 줄로 옮기던 일 — 이제 renderer 가 처음부터 거기에 둔다.
  // 예전 판에서 온 화면(머리줄에 포인트가 남아 있는 경우)만 옮겨 준다.
  function slimHomeForPhone() {
    var pts = document.querySelector('.dash-header .hdr-btn.pts');
    var title = document.querySelector('#homeCycleCard .card-title');
    if (!pts || !title || pts.parentElement === title) return;
    pts.style.marginRight = 'auto';
    title.insertBefore(pts, title.firstChild);
  }

  // ═══════════════════════════════════════════════
  // 포토부스: 고양이 크기 축소 + 하단 4종 선택줄
  // ═══════════════════════════════════════════════
  // 합성 코드가 프레임 높이의 92%로 그리므로, 원본에 투명 여백을 둘러
  // 화면상 고양이만 작게 보이도록 한다 (합성 로직은 건드리지 않음).
  var PHOTO_CAT_PAD = 2.3;

  function paddedCatUrl(src) {
    return new Promise(function (res) {
      var im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = function () {
        try {
          var w = im.naturalWidth, h = im.naturalHeight;
          var c = document.createElement('canvas');
          c.width = Math.round(w * PHOTO_CAT_PAD);
          c.height = Math.round(h * PHOTO_CAT_PAD);
          var x = c.getContext('2d');
          x.imageSmoothingEnabled = false;
          x.drawImage(im, c.width - w, c.height - h, w, h);   // 오른쪽 아래 정렬
          res(c.toDataURL('image/png'));
        } catch (e) { res(null); }
      };
      im.onerror = function () { res(null); };
      im.src = src;
    });
  }

  function applyPhotoCat(url) {
    var el = document.getElementById('photoCat');
    if (!el || !url) return;
    paddedCatUrl(url).then(function (d) { el.src = d || url; });
  }

  function buildCatPicker() {
    if (document.getElementById('mCatPicker')) return;
    var frame = document.getElementById('photoFrame');
    var breeds = window._customBreeds || {};
    var ids = Object.keys(breeds).filter(function (id) { return breeds[id].image_url; });
    if (!frame || !ids.length) return;

    var bar = document.createElement('div');
    bar.id = 'mCatPicker';
    bar.style.cssText = 'display:flex;gap:6px;justify-content:center;padding:8px 0 0;flex-wrap:wrap';
    var st = getS();
    var curBreed = st && st.cat && st.cat.breed;

    ids.forEach(function (id) {
      var b = document.createElement('button');
      b.style.cssText = 'background:var(--frame-light);border:2px solid ' +
        (id === curBreed ? 'var(--acc)' : 'var(--frame)') +
        ';border-radius:6px;padding:3px;cursor:pointer;line-height:0';
      var im = document.createElement('img');
      im.src = breeds[id].image_url;
      im.style.cssText = 'width:34px;height:41px;image-rendering:pixelated;display:block;object-fit:contain';
      b.appendChild(im);
      b.onclick = function () {
        applyPhotoCat(breeds[id].image_url);
        Array.prototype.forEach.call(bar.children, function (c) { c.style.borderColor = 'var(--frame)'; });
        b.style.borderColor = 'var(--acc)';
      };
      bar.appendChild(b);
    });

    // 촬영 버튼 줄 바로 위에 삽입
    var shoot = frame.querySelector('.btn.btn-g');
    var row = shoot && shoot.parentElement;
    if (row && row.parentElement) row.parentElement.insertBefore(bar, row);
    else frame.appendChild(bar);
  }

  function hookPhotoBooth() {
    if (typeof window.openPhotoBooth !== 'function' || window.openPhotoBooth._mWrapped) return;
    var orig = window.openPhotoBooth;
    window.openPhotoBooth = function () {
      var r = orig.apply(this, arguments);
      setTimeout(function () {
        buildCatPicker();
        var st = getS();
        var cur = st && st.cat && window._customBreeds && window._customBreeds[st.cat.breed];
        if (cur && cur.image_url) applyPhotoCat(cur.image_url);
      }, 120);
      return r;
    };
    window.openPhotoBooth._mWrapped = true;
  }

  // ═══════════════════════════════════════════════
  // 부팅
  // ═══════════════════════════════════════════════
  document.addEventListener('DOMContentLoaded', function () {
    var css = [
      // 대시보드 풀스크린 (창 프레임 개념 제거)
      // 자판이 올라오면 안드로이드가 창을 통째로 밀어 올린다 (adjustPan) — 아이폰과 같은 움직임이다.
      // 그래서 판 높이는 화면 높이 그대로 두면 된다. 줄이면 오히려 밀어 올린 것과 엇갈린다.
      '#dashPanel { width:100vw !important; height:100vh !important; max-height:100vh !important; border-radius:0 !important; }',
      '#dashboard { padding:0 !important; }',
      // 창 최소화/닫기 버튼 숨김 (모바일에선 의미 없음)
      '.dtb-btns { display:none !important; }',
      // 헤더: 고양이 버튼 + 포인트가 좁은 화면에서 넘치지 않도록
      '#dashPanel .dash-header { flex-wrap:wrap !important; gap:6px 8px; }',
      '.hdr-btn { height:30px !important; font-size:12px !important; padding:0 10px !important; }',
      '.hdr-btn.icon { width:34px !important; padding:0 !important; }',
      '.hdr-actions { gap:6px !important; }',
      // body transparent(인라인) 무효화
      'body { background: var(--bg) !important; }',
      // 탭이 텍스트 선택으로 인식되는 것 방지 (이모지 파란 선택 현상)
      '* { -webkit-user-select:none !important; user-select:none !important; -webkit-tap-highlight-color:transparent; }',
      'input, textarea, [contenteditable] { -webkit-user-select:text !important; user-select:text !important; }',
      // ── 탭 바: 균등 너비 + 아이콘/라벨 2줄 ──
      '#dashPanel .dtab {',
      '  flex:1 1 0 !important; min-width:0 !important;',
      '  display:flex !important; flex-direction:column; align-items:center; justify-content:center;',
      '  gap:3px; padding:9px 2px !important; font-size:10px !important;',
      '  line-height:1.2; text-align:center; white-space:nowrap;',
      '}',
      '#dashPanel .dtab .mtab-ico { font-size:17px; line-height:1; }',
      '#dashPanel .dtab .mtab-lbl { font-size:10px; letter-spacing:-0.3px; }',
      // 홈 화면 — 좁은 화면에 맞춰 한 줄로 쌓는다.
      // PC는 창 높이에 딱 맞추는 구조라 폰에서는 내용이 눌려 겹쳤다.
      // 폰에서는 높이를 풀고 위에서 아래로 흐르게 한다.
      // 고양이 박스는 홈의 얼굴이라 남긴다 — 누르면 고양이 탭으로 간다.
      '#dp-home .vita-pills { margin-bottom:9px !important; }',
      '#dp-home .cat-display { display:flex !important; margin-bottom:12px !important;',
      '  padding:16px 8px !important; gap:8px !important; }',
      '#dp-home.dpage.active { display:block !important; height:auto !important; }',
      '#dp-home .grid2 { display:block !important; flex:none !important; height:auto !important; }',
      '#dp-home .grid2 > div { display:block !important; height:auto !important; min-height:0 !important; }',
      '#dp-home .card { height:auto !important; margin-bottom:12px !important; overflow:visible !important; }',
      // 상자 사이 간격은 어느 탭에서나 같아야 한다.
      // 어떤 상자는 margin-top 으로, 어떤 상자는 margin-bottom 으로 띄워 두어 제각각이었다.
      // 깊이도 탭마다 달라(할 일은 .grid2 > div > .card) 자식 선택자로는 안 걸린다.
      '#dashPanel .dpage .card { margin-top:0 !important; margin-bottom:12px !important; }',
      // 격자의 틈과 상자 아래 여백이 겹쳐 두 배가 된다 (12 + 12 = 24).
      // 간격은 상자 여백 하나로만 만든다.
      '#dashPanel .dpage .grid2 { gap:0 !important; }',
      '#dp-home #homeCycleCard, #dp-home #homeWorkCard { height:auto !important; }',
      '#dp-home .cycle-body { flex:none !important; height:auto !important; }',
      '#dp-home .pomo-wrap { flex:none !important; }',
      '#dp-home #homeCycleCol { min-width:0 !important; }',
      '#dp-home .cycle-body { flex-direction:column !important; align-items:stretch !important; gap:14px !important; }',
      '#dp-home .pomo-wrap { min-height:190px !important; }',
      '#dp-home .pomo { max-height:190px !important; }',
      '#dp-home .water-col { margin-right:0 !important; }',
      // 시간표는 홈 맨 아래. 좁으니 칸을 조금 넓게 잡는다
      '#dp-home #homeWorkCard { overflow:visible !important; }',
      // 폰은 화면을 위아래로 넘겨 보는 것이 자연스럽다. 시간표 안에서 또 구르게 하면
      // 손가락이 어디에 걸렸는지 헷갈린다. '보이는 시간'만큼 통째로 펴 둔다.
      '#dp-home .tt-body { max-height:none !important; overflow-y:visible !important; }',
      '#dp-home .tt-head div, #dp-home .tt-times span { font-size:9px !important; }',
      '#dp-home .tt-bar { flex-wrap:wrap !important; }',

      // 캘린더 접기 머리글
      '.m-fold { display:flex; align-items:center; justify-content:space-between;',
      '  cursor:pointer; user-select:none; font-size:13px; color:var(--white);',
      "  font-family:'Galmuri14',monospace; padding:2px 0 8px; }",
      '.m-fold .chev { color:var(--gray); font-size:11px; }',

      // ── 할 일 목록: 좁은 화면에서 잘리지 않게 ──
      '#dp-schedule .grid2 { gap:0 !important; }',
      '#dp-schedule .todo-item { gap:6px !important; flex-wrap:nowrap !important; }',
      '#dp-schedule .todo-item .todo-text { min-width:0 !important; flex:1 1 auto !important;',
      '  white-space:normal !important; word-break:break-word; }',
      '#dp-schedule .todo-item input[type="checkbox"] { width:20px !important; height:20px !important; flex-shrink:0 !important; }',
      '#dp-schedule .todo-handle { flex-shrink:0 !important; padding:2px 3px; font-size:15px !important; }',
      '#dp-schedule .ampm-btn { flex-shrink:0 !important; padding:2px 4px !important; font-size:10px !important; }',
      '#dp-schedule .sch-del-btn { flex-shrink:0 !important; }',
      // 입력 줄: 오전/오후 + 입력칸 + 추가 버튼이 넘치면 두 줄로
      '#dp-schedule .todo-add-row { flex-wrap:wrap !important; gap:6px !important; }',
      '#dp-schedule .todo-add-row input { min-width:0 !important; flex:1 1 140px !important; }',
      '#dp-schedule .todo-add-row .todo-add-btn { flex-shrink:0 !important; }',
      // 패널 안의 어떤 줄도 가로로 삐져나가지 않게
      '#dp-schedule .card { min-width:0 !important; overflow:visible !important; }',
      '#calRightPanel > div { min-width:0 !important; }',
      // 메모장 표: 폰 화면에서는 글씨를 줄여야 세로로 덜 길어진다 (약 60%)
      '#dp-memo .memo-doc th, #dp-memo .memo-doc td { font-size:8px !important; height:20px !important;',
      '  line-height:20px !important; padding:0 4px !important; }',
      // 표는 좁은 화면에서 가로로 넘칠 수 있으니 그 안에서만 스크롤
      '#dp-memo .memo-table-wrap { overflow-x:auto; }',
      // 행·열 추가 버튼은 터치로 누르기 좋게
      '#dp-memo .mt-addcol { width:20px !important; }',
      '#dp-memo .mt-addrow { height:20px !important; }',
      // 가로 스크롤 방지: 어떤 페이지도 기기 폭을 넘지 않게
      'html, body, .dash-body, .dpage { max-width:100vw; overflow-x:hidden !important; }',
      '.dpage * { max-width:100%; box-sizing:border-box; }',

      // 할 일 캘린더는 터치에 맞게 조금 크게 (다이어리는 팝업으로 이동)
      '#dp-schedule .cal-nav { font-size:20px !important; padding:4px 16px !important; }',
      '#calLeftGrid .cal-day { min-height:36px !important; font-size:11px !important; }',
      '#dp-schedule .cal-grid > div { font-size:10px !important; }',
      '#diaryModal .diary-nb { padding:12px !important; }',
      '#diaryModal .diary-lines-area { padding-left:14px !important; }',

      // (할 일 캘린더의 '점만 표시'는 이제 renderer 기본 동작이라 별도 규칙 불필요)

      // ── 고양이 탭: 잘림/찌그러짐 방지 ──
      '#dp-cat [style*="display:flex"] { flex-wrap:wrap !important; }',
      // 고양이 탭의 주인공이라 폰에서도 크게 (기본 120x144 의 1.4배)
      '#dp-cat .big-cat { width:168px !important; height:202px !important; flex-shrink:0 !important; }',
      // PC 는 가로로 두지만 폰은 세로로 쌓는다
      '#dp-cat .cat-main { flex-direction:column !important; align-items:center !important; gap:14px !important; }',
      '#dp-cat .cat-main-right { width:100% !important; }',
      '#dp-cat .cat-pick { max-width:100% !important; }',
      '#dp-cat .breed-row { grid-template-columns:repeat(2,1fr) !important; }',
      '#dp-cat .breed-name { white-space:normal !important; font-size:12px !important; }',
      '#dp-cat .breed-desc { white-space:normal !important; font-size:10px !important; }',
      '#dp-cat #sellFruitBtn { flex-shrink:0 !important; }',
      '#dp-cat input { min-width:0 !important; }',
      // 좁은 화면 대응
      '@media (max-width:700px) {',
      '  .grid2 { grid-template-columns: 1fr !important; }',
      '  .mag-grid { grid-template-columns: repeat(2,1fr) !important; }',
      '  .dash-body { padding: 12px !important; }',
      '}',
      // 좁은 화면에서는 D-day 날짜 칸이 한 줄을 다 쓰게 한다.
      // 날짜와 펼침 화살표가 같이 들어가야 해서 옆에 다른 걸 두면 잘린다.
      '#ddayDate { flex:1 1 100% !important; min-width:0 !important; }',
      // ── 포토부스: 화면에 다 들어오게 ──
      // 세로 화면에서는 내용이 화면보다 길어 위아래가 잘렸다.
      // 위에서부터 쌓고, 넘치면 스크롤되게 하고, 시스템 바 자리를 비워둔다.
      '#photoModal {',
      '  align-items:flex-start !important;',
      '  overflow-y:auto !important;',
      '  -webkit-overflow-scrolling:touch;',
      '  padding-top:calc(env(safe-area-inset-top, 0px) + 8px) !important;',
      '  padding-bottom:calc(env(safe-area-inset-bottom, 0px) + 12px) !important;',
      '}',
      '#photoFrame { width:96% !important; margin:auto !important; }',
      // 사진 찍기는 폰에서 잠시 뺀다 — 권한 안내가 없고 갤러리에도 안 들어간다
      // 아이폰은 글씨를 오래 누르면 선택·복사 손잡이가 떠서 '꾹 누르기'를 가로챈다.
      // 이 자리들은 길게 눌러 고치는 곳이라 선택 자체를 꺼 둔다.
      '.todo-text, [data-ekind] { -webkit-touch-callout:none !important;',
      '  -webkit-user-select:none !important; user-select:none !important; }',
      '#headerPhotoBtn { display:none !important; }',
      '#photoModal { display:none !important; }',
      // 좁은 화면에서 자리만 차지하는 것들 — 제목 줄, 로고 줄, 사이클 고리.
      // 제목 줄에는 창을 줄이고 닫는 단추가 있는데 폰에는 쓸 일이 없다.
      '#dashTitlebar { display:none !important; }',
      '#dashPanel .dash-header { display:none !important; }',
      // 제목 줄이 사라지면 탭 줄이 판의 맨 위가 된다 — 테두리를 여기서 닫아 준다
      // 탭 줄이 판의 맨 위다 — 아래쪽과 같은 곡률로 모서리를 굴리고,
      // 아이콘이 테두리에 붙지 않게 위쪽 여백을 준다.
      '#dashPanel .dash-tabs { border-top:2px solid var(--frame) !important;',
      '  border-radius:8px 8px 0 0 !important; padding:9px 0 0 0 !important; }',
      '#dp-home .pomo-wrap { display:none !important; }',
      '#homeCycleCard .card-title { gap:10px !important; }',
      '[onclick*="openPhotoBooth"] { display:none !important; }',

      // 카메라 그림은 화면 절반을 넘지 않게 — 아래 버튼이 밀려나지 않도록
      '#photoCanvas { max-height:52vh !important; object-fit:contain !important;',
      '  aspect-ratio:auto !important; }',
      '#photoModal button { min-height:34px !important; }'
    ].join('\n');
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);

    // env(safe-area-inset-*)가 0이 아니려면 viewport-fit=cover 가 있어야 한다
    var vp = document.querySelector('meta[name="viewport"]');
    if (vp && vp.content.indexOf('viewport-fit') < 0) {
      vp.setAttribute('content', vp.content + ', viewport-fit=cover');
    }

    // iOS는 입력칸 글씨가 16px보다 작으면 칸을 누를 때 화면을 저 혼자 확대한다.
    // 한 번 확대되면 손가락으로 줄여도 안 돌아가 앱을 껐다 켜야 했다.
    // 배율을 묶어 확대 자체를 막는다. 칸 글씨를 16px로 올려도 막히지만,
    // 시간 고르는 칸(13px)처럼 좁은 자리가 밀려서 이 쪽을 골랐다.
    var isIOS = false;
    try {
      isIOS = !!(window.Capacitor && typeof window.Capacitor.getPlatform === 'function'
                 && window.Capacitor.getPlatform() === 'ios');
    } catch (e) {}
    if (vp && isIOS) {
      vp.setAttribute('content', 'width=device-width, initial-scale=1.0, '
        + 'maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
    }

    initDeepLinkListener();

    // (사이클 영역 숨김은 위 CSS에서 처리)

    // 포토부스에 전/후면 카메라 전환 버튼 주입
    var facing = 'user';
    var bgBtn = document.getElementById('photoBgBlur');
    if (bgBtn && bgBtn.parentElement && navigator.mediaDevices) {
      var flipBtn = document.createElement('button');
      flipBtn.textContent = '🔄 카메라 전환';
      flipBtn.style.cssText = 'font-size:12px;padding:5px 12px;border:2px solid var(--frame);border-radius:4px;background:transparent;color:var(--frame-text);cursor:pointer';
      flipBtn.onclick = function () {
        facing = (facing === 'user') ? 'environment' : 'user';
        var v = document.getElementById('photoVideo');
        if (!v) return;
        if (v.srcObject) v.srcObject.getTracks().forEach(function (t) { t.stop(); });
        navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720, facingMode: facing }, audio: false
        }).then(function (stream) {
          v.srcObject = stream;
          if (v.play) v.play().catch(function () {});
        }).catch(function () {});
      };
      bgBtn.parentElement.appendChild(flipBtn);
    }

    // renderer의 init()이 끝난 뒤 실행되어야 하는 것들
    setTimeout(function () {
      // 1) 다이어리 로컬 복원 — renderer의 loadState가 diaryEntries를 빠뜨림
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        var st0 = getS();
        if (raw && st0) {
          var saved = JSON.parse(raw);
          if (saved.diaryEntries && !Object.keys(st0.diaryEntries || {}).length) {
            st0.diaryEntries = saved.diaryEntries;
                }
        }
      } catch (e) {}

      // 2) 동기화부터 건다. 아래 화면 손질 중에 뭐 하나가 넘어져도
      //    올리기가 멈추지 않도록 — 예전에 그것 때문에 통째로 안 올라갔다.
      try { initSync(); } catch (e) {}

      // 3) 탭 바 2줄 변환 + 언어 전환 후에도 유지
      try {
        formatTabs();
        if (typeof window.applyLang === 'function' && !window.applyLang._mtabWrapped) {
          var origLang = window.applyLang;
          window.applyLang = function () { origLang.apply(this, arguments); formatTabs(); };
          window.applyLang._mtabWrapped = true;
        }
      } catch (e) {}

      // 3-1) 포토부스는 지금 폰에서 빼 두었으므로 손대지 않는다

      // 3-2) 할 일 목록 차례 바꾸기 + 메모장은 맨 아래로
      try { reorderSchedulePage(); } catch (e) {}
      try {
        var page = document.getElementById('dp-schedule');
        var memo = document.getElementById('scheduleMemoTxt');
        var memoCard = memo && memo.closest ? memo.closest('.card') : null;
        if (page && memoCard && memoCard.parentElement !== page) {
          memoCard.style.marginTop = '12px';
          page.appendChild(memoCard);          // 항상 맨 아래
        }
        if (typeof window.dTab === 'function') window.dTab('schedule');
      } catch (e) {}

      // 3-3) 모바일엔 더블클릭이 없다 — 일정을 길게 눌러 수정
      try { installLongPressEdit(); } catch (e) {}
      try { installRingerWatch(); } catch (e) {}
      try { fixTouchWording(); } catch (e) {}
      try { slimHomeForPhone(); } catch (e) {}

      // 4) 바탕화면 위젯에 내용 전달
      try { startWidgetFeed(); } catch (e) {}

      // 5) (사진 찍기를 빼 두어 갤러리 저장 교체도 쓰지 않는다)

      // 6) 알람·물·비타민을 안드로이드에 예약 (앱이 꺼져 있어도 울리도록)
      try { scheduleNotiSync(); } catch (e) {}
      try { watchExactReturn(); } catch (e) {}
      try { hookAlarmAdd(); } catch (e) {}
      try { notiIntroIfNew(); } catch (e) {}

    }, 400);
  });
})();
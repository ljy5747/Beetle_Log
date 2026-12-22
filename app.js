/* ════════ 앱 본체 — 기능 추가/수정은 여기서 ════════ */
const { useState, useEffect, useRef } = React;
/* 설정값과 CSS는 data.js / styles.js 에서 불러옵니다 */
const { KEY, SUPABASE_URL, SUPABASE_KEY, SPECIES, SPECIES_TREE, INSTARS, FEED_TYPES, BOTTLES, FLAGS, GENS, FEED_PRODUCTS, STATUS_COLOR, STATUSES } = window.APP_DATA;
const CSS = window.APP_CSS;


/* ════════════════════ 유틸 ════════════════════ */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, "0");
const fmtD = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => fmtD(new Date());
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return fmtD(d); };
const dday = (iso) => Math.round((new Date(iso + "T00:00:00") - new Date(today() + "T00:00:00")) / 86400000);
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
const num = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; };
const n1 = (v) => (v == null ? "—" : (Math.round(v * 10) / 10).toLocaleString());
const n2 = (v) => (v == null ? "—" : (Math.round(v * 100) / 100).toLocaleString());
const shortDate = (iso) => (iso ? iso.slice(2).replace(/-/g, ".") : "");
/* ♂︎♀︎ 는 폰트에 따라 이모지로 바뀌며 기준선이 내려가므로, 텍스트 표현(U+FE0E)을 강제 */
const symTxt = (s) => String(s || "").replace(/([\u2642\u2640])/g, "$1︎");
/* 병 용량: 저장은 숫자만, 표시할 때 cc 붙임. 기존에 'cc'가 들어간 값도 안전 처리 */
const ccLabel = (v) => { const s = String(v || "").trim(); if (!s) return ""; return /^\d+(\.\d+)?$/.test(s) ? s + "cc" : s; };
/* 푸딩컵 기록은 병 번호에서 제외 (푸딩 다음에 넣은 병이 1병) */
const isPudding = (r) => !!(r && (r.pudding || /푸딩/.test(String(r.bottleSize || ""))));
/* 병갈이 D-day 색상 등급: 7일 이내 빨강 / 8~30일 노랑 / 그 이상 초록 */
const ddClass = (dd) => (dd <= 7 ? " dd-red" : dd <= 30 ? " dd-yellow" : " dd-green");
/* 데이터 '분량' 점수 — 자동 동기화에서 데이터가 확 줄어드는 사고를 감지하는 용도 */
function dataWeight(d) {
  if (!d) return 0;
  const ind = (d.individuals || []).length;
  const recs = (d.individuals || []).reduce((a, i) => a + ((i.bottleRecords || []).length), 0);
  return (d.parents || []).length + (d.lines || []).length + ind + recs;
}

/* 사진을 가로 최대 800px로 줄이고 JPEG로 압축해 base64로 반환 (용량 절약) */
function resizeImage(file, maxW = 800, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* ════════════════════ 클라우드 동기화 (Supabase) ════════════════════ */
const SB_HEADERS = {
  "apikey": SUPABASE_KEY,
  "Authorization": `Bearer ${SUPABASE_KEY}`,
  "Content-Type": "application/json",
};
/* 구글 로그인 계정(user:이메일)은 서버가 본인 확인을 할 수 있도록 로그인 토큰을 함께 보냄.
   동기화 키 방식(로그인 없음)은 기존처럼 공개키로 요청. */
const isAccountKey = (k) => typeof k === "string" && k.startsWith("user:");
async function cloudAuthHeaders(syncKey, forceRefresh) {
  if (!isAccountKey(syncKey)) return SB_HEADERS;
  let s = await authLoadSession();
  if (!s || !s.access) throw new Error("로그인이 필요해요");
  /* 액세스 토큰은 1시간이면 만료 → 50분 지났거나 401을 받았으면 갱신 */
  if (s.refresh && (forceRefresh || !s.at || Date.now() - s.at > 50 * 60 * 1000)) {
    const fresh = await authRefresh(s.refresh);
    if (fresh) s = fresh;
    else if (forceRefresh) throw new Error("로그인이 만료됐어요. 다시 로그인해 주세요");
  }
  return { ...SB_HEADERS, "Authorization": `Bearer ${s.access}` };
}
async function cloudFetch(syncKey, url, opts) {
  let res = await fetch(url, { ...opts, headers: { ...(await cloudAuthHeaders(syncKey, false)), ...(opts.extra || {}) } });
  if (res.status === 401 && isAccountKey(syncKey)) {
    res = await fetch(url, { ...opts, headers: { ...(await cloudAuthHeaders(syncKey, true)), ...(opts.extra || {}) } });
  }
  return res;
}
/* Server snapshots make KML and other-device edits safe to merge. */
const cloudSnapshots = new Map(), cloudUploadQueues = new Map();
const cloudCopy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const cloudEqual = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function mergeCloudData(base, local, remote, path="기록", resolveConflicts="error") {
  if (cloudEqual(local,base)) return cloudCopy(remote);
  if (cloudEqual(remote,base) || cloudEqual(local,remote)) return cloudCopy(local);
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  if (object(base) && object(local) && object(remote)) {
    const out = {};
    for (const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])) {
      const value = mergeCloudData(base[key],local[key],remote[key],path+"."+key,resolveConflicts);
      if (value !== undefined) out[key]=value;
    }
    return out;
  }
  if ([base,local,remote].every(Array.isArray)) {
    if ([base,local,remote].every(a=>a.every(v=>object(v)&&typeof v.id==="string") && new Set(a.map(v=>v.id)).size===a.length)) {
      const maps=[base,local,remote].map(a=>new Map(a.map(v=>[v.id,v]))), out=[];
      for (const id of new Set([...local.map(v=>v.id),...remote.map(v=>v.id),...base.map(v=>v.id)])) {
        const value=mergeCloudData(maps[0].get(id),maps[1].get(id),maps[2].get(id),path+"["+id+"]",resolveConflicts);
        if (value !== undefined) out.push(value);
      }
      return out;
    }
    if ([base,local,remote].every(a=>a.every(v=>typeof v==="string"))) {
      return [...new Set([...local,...remote])].filter(v=>mergeCloudData(base.includes(v),local.includes(v),remote.includes(v),path,resolveConflicts));
    }
  }
  if (resolveConflicts === "local") return cloudCopy(local); // Explicit user choice only; see backup in resolveCloudConflict.
  const error = new Error("다른 기기에서도 같은 기록을 변경했어요. 기기 기록은 안전하게 남아 있습니다.");
  error.code = "BEETLE_SYNC_CONFLICT";
  error.conflictPath = path;
  throw error;
}
async function rememberCloudSnapshot(key,row){ if(row)cloudSnapshots.set(key,cloudCopy(row));else cloudSnapshots.delete(key);try{await idbSet("beetle-cloud-baseline",JSON.stringify({key,row}));}catch(e){} }
async function readCloudRow(syncKey) {
  const res=await cloudFetch(syncKey,`${SUPABASE_URL}/rest/v1/beetlelog_data?user_key=eq.${encodeURIComponent(syncKey)}&select=data,updated_at`,{method:"GET"});
  if(!res.ok)throw new Error(`불러오기 실패 (${res.status})`);
  const rows=await res.json();return rows[0]||null;
}
const legacyRecordFields = ["parents", "lines", "individuals", "customEvents"];
function mergeLegacyRecords(account, legacy) {
  const merged = { ...account };
  for (const field of legacyRecordFields) {
    const records = new Map((account[field] || []).map(record => [record.id, record]));
    for (const record of legacy[field] || []) {
      if (typeof record?.id !== "string" || !record.id) {
        throw new Error("기존 기록에 식별자가 없는 항목이 있어 가져오기를 중단했어요.");
      }
      if (!records.has(record.id)) records.set(record.id, record);
    }
    merged[field] = [...records.values()];
  }
  merged.feedBrands = [...new Set([...(account.feedBrands || []), ...(legacy.feedBrands || [])])];
  return merged;
}
function legacyRecordsCopied(account, legacy) {
  if (!account) return false;
  return Object.entries(legacy).every(([field, value]) => {
    if (Array.isArray(value) && legacyRecordFields.includes(field)) {
      const copies = new Map((account[field] || []).map(record => [record.id, record]));
      return value.every(record => cloudEqual(record, copies.get(record.id)));
    }
    if (field === "feedBrands" && Array.isArray(value)) {
      const brands = new Set(account.feedBrands || []);
      return value.every(brand => brands.has(brand));
    }
    return cloudEqual(account[field], value);
  });
}
async function clearLegacyCloudRecords(sourceKey, sourceRow) {
  if (!sourceKey || isAccountKey(sourceKey)) throw new Error("기존 동기화 키를 확인해 주세요.");
  const version = sourceRow.updated_at == null ? "is.null" : "eq." + encodeURIComponent(sourceRow.updated_at);
  const query = `?user_key=eq.${encodeURIComponent(sourceKey)}&updated_at=${version}&select=updated_at`;
  const res = await cloudFetch(sourceKey, SUPABASE_URL + "/rest/v1/beetlelog_data" + query, {
    method: "PATCH",
    extra: { Prefer: "return=representation" },
    body: JSON.stringify({ data: null }),
  });
  if (!res.ok) throw new Error("기존 코드 기록을 삭제하지 못했어요.");
  return (await res.json()).length === 1;
}
async function writeMergedCloud(syncKey,local,legacy,options={}) {
  const baseline=cloudSnapshots.get(syncKey);
  for(let attempt=0;attempt<3;attempt++){
    const row=await readCloudRow(syncKey);
    if(options.expectedRemoteVersion !== undefined && row?.updated_at !== options.expectedRemoteVersion) throw new Error("다른 기기에서 서버 기록을 다시 변경했어요. 덮어쓰지 않았습니다. 다시 충돌 해결을 실행해 주세요.");
    if(row&&!baseline)throw new Error("먼저 클라우드 불러오기를 해주세요. 기기 기록은 유지됩니다.");
    if((!row&&baseline)||(row?.data===null&&baseline?.data))throw new Error("서버 기록이 없어졌어요. 기기 백업을 확인한 뒤 다시 연결해 주세요.");
    const account=row?mergeCloudData(baseline.data,local,row.data,"기록",options.resolveConflicts||"error"):local;
    const merged=legacy?mergeLegacyRecords(account,legacy):account;
    const query=row?`?user_key=eq.${encodeURIComponent(syncKey)}&updated_at=eq.${encodeURIComponent(row.updated_at)}`:"?on_conflict=user_key";
    const res=await cloudFetch(syncKey,SUPABASE_URL+"/rest/v1/beetlelog_data"+query,{
      method:row?"PATCH":"POST",extra:{Prefer:row?"return=representation":"resolution=ignore-duplicates,return=representation"},
      body:JSON.stringify(row?{data:merged,updated_at:new Date().toISOString()}:[{user_key:syncKey,data:merged,updated_at:new Date().toISOString()}])
    });
    if(!res.ok){let message="";try{message=(await res.json()).message||"";}catch(e){}throw new Error(message||`업로드 실패 (${res.status})`);}
    const saved=(await res.json())[0];
    if(saved){await rememberCloudSnapshot(syncKey,saved);return saved.data;}
  }
  throw new Error("다른 기기에서 저장 중이에요. 잠시 뒤 다시 저장해 주세요. 기기 기록은 유지됩니다.");
}
function cloudUpload(syncKey,data,legacy,options={}){
 const local=cloudCopy(data),previous=cloudUploadQueues.get(syncKey)||Promise.resolve();
 const work=previous.catch(()=>{}).then(()=>writeMergedCloud(syncKey,local,legacy,options));
 cloudUploadQueues.set(syncKey,work);return work.finally(()=>{if(cloudUploadQueues.get(syncKey)===work)cloudUploadQueues.delete(syncKey);});
}
async function cloudDownload(syncKey,options={}){
 const row=await readCloudRow(syncKey);if(options.remember!==false)await rememberCloudSnapshot(syncKey,row);return row;
}

/* ════════════════════ 구글 로그인 (Supabase Auth) ════════════════════ */
/* 로그인 시작: 구글 동의 화면으로 이동 → 끝나면 우리 앱으로 복귀 */
function authStartGoogle() {
  const redirect = window.location.origin + window.location.pathname;
  const url = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirect)}`;
  window.location.href = url;
}
/* 복귀 시 주소(#access_token=...)에서 토큰을 꺼내 저장하고 주소를 깨끗이 정리 */
async function authHandleRedirect() {
  const hash = window.location.hash || "";
  if (!hash.includes("access_token")) return null;
  const p = new URLSearchParams(hash.slice(1));
  const access = p.get("access_token"), refresh = p.get("refresh_token");
  if (!access) return null;
  /* 주소창의 토큰 부분 제거 (새로고침해도 안 남게) */
  history.replaceState(null, "", window.location.origin + window.location.pathname);
  const session = { access, refresh, at: Date.now() };
  try { await idbSet("beetle-auth", JSON.stringify(session)); } catch (e) {}
  return session;
}
/* 저장된 로그인 세션 불러오기 */
async function authLoadSession() {
  try { const s = await idbGet("beetle-auth"); return s ? JSON.parse(s) : null; } catch (e) { return null; }
}
/* 갱신 토큰으로 새 액세스 토큰 발급 (액세스 토큰은 1시간이면 만료되므로) */
async function authRefresh(refreshToken) {
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { "apikey": SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return null;
    const j = await res.json();
    if (!j.access_token) return null;
    const session = { access: j.access_token, refresh: j.refresh_token || refreshToken, at: Date.now() };
    try { await idbSet("beetle-auth", JSON.stringify(session)); } catch (e) {}
    return session;
  } catch (e) { return null; }
}
/* 액세스 토큰으로 내 정보(이메일 등) 조회 */
async function authGetUser(access) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${access}` },
  });
  if (!res.ok) return null;
  return res.json();
}
/* 로그아웃: 저장된 세션 삭제 */
async function authSignOut() {
  try { await idbSet("beetle-auth", ""); } catch (e) {}
}

async function deliverFile(filename, content, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  /* 방법1. iOS 공유 시트 — 앱 내 미리보기에서 가장 잘 동작 */
  try {
    const file = new File([blob], filename, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return "share";
    }
  } catch (e) {
    if (e && e.name === "AbortError") return "share"; /* 사용자가 공유창을 닫음 */
  }
  const url = URL.createObjectURL(blob);
  /* 방법2. ics는 새 창으로 열기 — Safari가 캘린더 등록 화면을 바로 띄움 */
  try {
    if (mime === "text/calendar") {
      const w = window.open(url, "_blank");
      if (w) { setTimeout(() => URL.revokeObjectURL(url), 60000); return "open"; }
    }
  } catch (e) { /* 차단 시 다음 방법으로 */ }
  /* 방법3. 일반 다운로드 */
  try {
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return "download";
  } catch (e) { return "fail"; }
}

async function openCalendar(filename, ics) {
  /* iOS: .ics를 새 창에서 직접 열면 '캘린더에 추가' 화면이 바로 뜸 */
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  /* 방법1. 공유 시트 (파일로 저장 → 탭하면 캘린더) — iOS에서 가장 확실 */
  try {
    const file = new File([blob], filename, { type: "text/calendar" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "교체 일정" });
      return "share";
    }
  } catch (e) { if (e && e.name === "AbortError") return "share"; }
  /* 방법2. 새 창으로 열기 */
  try {
    const url = URL.createObjectURL(blob);
    const w = window.open(url, "_blank");
    if (w) { setTimeout(() => URL.revokeObjectURL(url), 60000); return "open"; }
    /* 방법3. 같은 창에서 data URI로 이동 (팝업 차단 시) */
    if (isIOS) { window.location.href = "data:text/calendar;charset=utf-8," + encodeURIComponent(ics); return "open"; }
    const a = document.createElement("a"); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000); return "download";
  } catch (e) { return "fail"; }
}

function makeICS(summary, dateISO, desc) {
  const d = dateISO.replace(/-/g, "");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//BeetleLog//KO", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", `UID:${uid()}@beetlelog`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${d}`, `SUMMARY:${summary}`, `DESCRIPTION:${desc}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${summary}`, "TRIGGER:PT9H", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}

/* ════════════════════ 계산 ════════════════════ */
const sortedRecs = (ind) => [...(ind.bottleRecords || [])].sort((a, b) => (a.date < b.date ? -1 : 1));
const latestRec = (ind) => { const s = sortedRecs(ind); return s.length ? s[s.length - 1] : null; };
const maxWeight = (ind) => { const ws = (ind.bottleRecords || []).map((r) => num(r.weight)).filter(Boolean); return ws.length ? Math.max(...ws) : null; };
const reduction = (ind) => { const L = num(ind.eclosion?.totalLength), W = num(ind.pupation?.pupaWeight); return L && W ? L / W : null; };
const lossRate = (ind) => { const mw = maxWeight(ind), pw = num(ind.pupation?.pupaWeight); return mw && pw ? (1 - pw / mw) * 100 : null; };
/* 가장 최근 병갈이의 두폭 (없으면 그 이전 기록에서) */
const lastHeadWidth = (ind) => { const s = sortedRecs(ind).map((r) => num(r.headWidth)).filter(Boolean); return s.length ? s[s.length - 1] : null; };
/* 병갈이 기록 중 한 번이라도 해당 플래그가 있었는지 */
/* 사망·분양 개체는 통계·그래프에서 제외 */
const isActive = (ind) => ind.status !== "사망" && ind.status !== "분양";
const hasFlag = (ind, flag) => (ind.flags || []).includes(flag) || (ind.bottleRecords || []).some((r) => (r.flags || []).includes(flag));
const GROWTH_CAUSES = { unknown: "원인 미분류", feed: "먹이원", individual: "개체" };
function growthFlagPatch(ind, cause) {
  const flags = (ind.flags || []).filter(flag => flag !== "성장불량");
  if (cause) flags.push("성장불량");
  return { flags, growthIssueCause: cause || null };
}
function growthFlagLabel(ind) {
  return "성장불량 (" + (GROWTH_CAUSES[ind.growthIssueCause] || GROWTH_CAUSES.unknown) + ")";
}
/* 개체에 표시된 특이사항 전체 (개체 표식 + 병갈이 기록) */
const allFlags = (ind) => {
  const set = [...(ind.flags || [])];
  (ind.bottleRecords || []).forEach((r) => (r.flags || []).forEach((f) => { if (!set.includes(f)) set.push(f); }));
  return set;
};
/* 유충 기간 = 첫 병 투입일 ~ 전용(또는 용화)일 */
const larvaDays = (ind) => {
  const recs = sortedRecs(ind);
  const s = recs.length ? recs[0].date : null;
  if (!s) return null;
  const e = ind.pupation?.prepupaDate || ind.pupation?.pupaDate;
  /* 아직 용화 전이면 오늘까지 경과 일수 (사육 중인 기간) */
  return e ? daysBetween(s, e) : daysBetween(s, today());
};
/* 용화가 끝나 확정된 기간인지 (아직 진행 중이면 false) */
const larvaDaysDone = (ind) => !!(ind.pupation?.prepupaDate || ind.pupation?.pupaDate);
const lastDelta = (ind) => {
  const s = sortedRecs(ind).map((r) => num(r.weight)).filter(Boolean);
  return s.length >= 2 ? s[s.length - 1] - s[s.length - 2] : null;
};

/* ════════════════════ 스파크라인 ════════════════════ */
function Spark({ ind, w = 96, h = 30, big }) {
  const recs = sortedRecs(ind).filter((r) => num(r.weight));
  const vs = recs.map((r) => num(r.weight));
  if (vs.length < 2) return <div className="spark-empty" />;
  const min = Math.min(...vs), max = Math.max(...vs), range = max - min || 1, p = 4;
  const pts = vs.map((v, i) => [p + (i * (w - 2 * p)) / (vs.length - 1), h - p - ((v - min) * (h - 2 * p)) / range]);
  const first = vs[0], last = vs[vs.length - 1];
  return (
    <div className="spark">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
        <polyline points={pts.map((q) => q.join(",")).join(" ")} fill="none" stroke="#6B8E4E" strokeWidth="1.5" strokeLinejoin="round" />
        {pts.map((q, i) => (
          <circle key={i} cx={q[0]} cy={q[1]} r={i === pts.length - 1 ? 3 : 1.7} fill={i === pts.length - 1 ? "#A8884F" : "#6B8E4E"} />
        ))}
      </svg>
      {/* 선만 있으면 변화를 알 수 없어 양 끝 무게를 함께 표시 */}
      <div className="spark-ends mono"><span>{n1(first)}</span><i>→</i><span className="e">{n1(last)}g</span></div>
      {big && <div className="spark-range mono">최대 {n1(max)}g</div>}
    </div>
  );
}

/* ════════════════════ 직접 정렬 (길게 눌러 위아래로 이동) ════════════════════
   ord 값이 있으면 그 순서, 없으면 뒤쪽에 번호순으로 */
const byOrder = (arr) => [...arr].sort((a, b) => {
  const ao = a.ord, bo = b.ord;
  if (ao != null && bo != null) return ao - bo;
  if (ao != null) return -1;
  if (bo != null) return 1;
  return String(a.code || "").localeCompare(String(b.code || ""), "ko", { numeric: true });
});

/* 순서 편집 목록 — '순서 편집' 버튼을 눌렀을 때만 동작 (오작동 방지) */
function Sortable({ items, editing, onReorder, children }) {
  const move = (idx, dir) => {
    const to = idx + dir;
    if (to < 0 || to >= items.length) return;
    const ids = items.map((x) => x.id);
    ids.splice(to, 0, ids.splice(idx, 1)[0]);
    onReorder(ids);
  };
  if (!editing) return <>{items.map((it) => <div key={it.id}>{children(it)}</div>)}</>;
  return (
    <>
      {items.map((it, i) => (
        <div key={it.id} className="s-row">
          <div className="s-body">{children(it)}</div>
          <div className="s-btns">
            <button className="s-mv" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
            <button className="s-mv" disabled={i === items.length - 1} onClick={() => move(i, 1)}>▼</button>
          </div>
        </div>
      ))}
    </>
  );
}

/* ════════════════════ 연도 구분 ════════════════════
   앱을 2026년에 만들었으므로, 연도 값이 없는 기존 데이터는 모두 2026으로 봄
   (기존 데이터를 수정하지 않고 읽을 때만 적용) */
const BASE_YEAR = 2026;
const PAST_YEAR = "~2025"; /* 2026 이전 기록을 모아두는 칸 */
/* Adults are grouped by actual eclosion year when recorded; otherwise use the manually chosen year.
   Breeding lines have no eclosionDate and keep their own registration year. */
const itemYear = (x) => {
  const date = String(x?.eclosionDate || "");
  const match = date.match(/^(\d{4})-\d{2}-\d{2}$/);
  if (match) {
    const year = Number(match[1]);
    if (year >= 1900 && year < BASE_YEAR) return PAST_YEAR;
    if (year >= BASE_YEAR && year <= 2200) return String(year);
  }
  const year = String((x && x.year) || BASE_YEAR);
  return /^\d{4}$/.test(year) && Number(year) < BASE_YEAR ? PAST_YEAR : year;
};
/* 이동 가능한 연도 목록: ~2025, 2026, …, 올해+1 (해가 바뀌면 자동으로 늘어남) */
const yearSeq = () => {
  const now = new Date().getFullYear();
  const max = Math.max(BASE_YEAR + 1, now + 1);
  const out = [PAST_YEAR];
  for (let y = BASE_YEAR; y <= max; y++) out.push(String(y));
  return out;
};
/* 탭 진입 시 기본으로 보여줄 연도 (당해 연도, 범위를 벗어나면 보정) */
const defaultYear = () => {
  const seq = yearSeq();
  const now = String(new Date().getFullYear());
  return seq.includes(now) ? now : seq[seq.length - 1];
};

/* 폼에서 고를 수 있는 연도 목록 */
const yearOptions = () => [...yearSeq()].reverse();

/* ‹ 2026 (12) › — 연도 이동 */
function YearNav({ value, onChange, count }) {
  const seq = yearSeq();
  const i = Math.max(0, seq.indexOf(value));
  return (
    <div className="year-nav">
      <button className="year-arrow" disabled={i <= 0} onClick={() => i > 0 && onChange(seq[i - 1])}>‹</button>
      <div className="year-cur">
        <span className="year-n mono">{seq[i]}</span>
        <span className="year-c">{count}</span>
      </div>
      <button className="year-arrow" disabled={i >= seq.length - 1} onClick={() => i < seq.length - 1 && onChange(seq[i + 1])}>›</button>
    </div>
  );
}


/* Account-specific notification preferences. Existing Supabase Auth JWT + RLS. */
const defaultNotificationPreferences = {
  push_enabled: false, breeding_enabled: true, reminder_enabled: true,
  record_change_enabled: false, advance_days: 1, notification_hour: 9
};
async function notificationPreferencesRequest(method, userId, values) {
  const session = await authLoadSession();
  if (!session?.access) throw new Error("구글 로그인이 필요해요.");
  let authHeaders = await cloudAuthHeaders("user:authenticated", false);
  const url = SUPABASE_URL + "/rest/v1/notification_preferences" +
    (method === "GET" ? "?select=push_enabled,breeding_enabled,reminder_enabled,record_change_enabled,advance_days,notification_hour&limit=1" : "?on_conflict=user_id");
  const headers = { ...authHeaders, "Content-Type": "application/json" };
  if (method === "POST") headers.Prefer = "resolution=merge-duplicates,return=minimal";
  const result = await fetch(url, { method, headers,
    ...(method === "POST" ? {body: JSON.stringify({user_id:userId,...values,updated_at:new Date().toISOString()})} : {}) });
  if (!result.ok) throw new Error("알림 설정 서버 오류 (" + result.status + ")");
  return method === "GET" ? (await result.json())[0] || null : true;
}


/* Browser notification smoke test and concise daily summary formatter. */
function beetleNotificationSummary(items) {
  const tasks = (Array.isArray(items) ? items : []).map(x => String(x || "").trim()).filter(Boolean);
  if (!tasks.length) return "예정된 할 일이 없습니다.";
  if (tasks.length > 3) return tasks.length + "건 해야 합니다.";
  return tasks.map(x => x + " 해야 합니다.").join("\n");
}
async function beetleTestDeviceNotification() {
  if (!("serviceWorker" in navigator) || !("Notification" in window) || !window.isSecureContext) {
    throw new Error("이 브라우저는 알림을 지원하지 않아요.");
  }
  // iOS Safari: installed Home Screen web app is required for notification permission.
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !window.navigator.standalone && !window.matchMedia("(display-mode: standalone)").matches) {
    throw new Error("아이폰에서는 Safari 공유 → 홈 화면에 추가 후 BeetleLog 앱에서 실행해주세요.");
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") throw new Error("기기의 알림 권한이 허용되지 않았어요.");
  const reg = await navigator.serviceWorker.register("./push-sw.js", {scope:"./"});
  await navigator.serviceWorker.ready;
  await reg.showNotification("BeetleLog 테스트 알림", {
    body: "알림 표시 테스트에 성공했습니다. 서버 푸시 발송은 아직 연결 전입니다.",
    icon:"./icons/app-icon-180.png",
    tag:"beetlelog-device-test",
    data:{url:"./index.html"}
  });
}


/* Authenticated Web Push: explicit opt-in, never auto-prompt. */
async function beetleRemotePush(action, payload) {
  const h=await cloudAuthHeaders("user:authenticated",false);
  const res=await fetch(SUPABASE_URL+"/functions/v1/beetle-push",{
    method:"POST",headers:{...h,"Content-Type":"application/json"},body:JSON.stringify({action,...payload})
  });
  const result=await res.json().catch(()=>({}));
  if(!res.ok||!result.ok)throw new Error(result.error||"원격 푸시 요청 실패 ("+res.status+")");
  return result;
}
async function beetleRegisterRemotePush() {
  if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("이 기기는 원격 푸시를 지원하지 않아요.");
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1;
  if(ios&&!navigator.standalone&&!window.matchMedia("(display-mode: standalone)").matches)throw new Error("아이폰에서는 홈 화면에 추가한 앱에서 실행해 주세요.");
  // Must ask permission before asynchronous operations to preserve iOS user gesture.
  const permission=Notification.permission==="granted"?"granted":await Notification.requestPermission();
  if(permission!=="granted")throw new Error("알림 권한을 허용해야 합니다.");
  const h=await cloudAuthHeaders("user:authenticated",false);
  const keyResponse=await fetch(SUPABASE_URL+"/functions/v1/beetle-push",{headers:h});
  if(!keyResponse.ok)throw new Error("서버 공개키를 가져오지 못했어요.");
  const {publicKey}=await keyResponse.json();
  if(!publicKey)throw new Error("원격 푸시 키 미설정");
  const registration=await navigator.serviceWorker.register("./push-sw.js",{scope:"./"});
  const ready=await navigator.serviceWorker.ready;
  let subscription=await ready.pushManager.getSubscription();
  if(!subscription){
    const padded=publicKey.padEnd(Math.ceil(publicKey.length/4)*4,"=");
    const binary=atob(padded.replace(/-/g,"+").replace(/_/g,"/"));
    const key=Uint8Array.from(binary,c=>c.charCodeAt(0));
    subscription=await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  }
  const json=subscription.toJSON();
  await beetleRemotePush("subscribe",{endpoint:json.endpoint,keys:json.keys});
  return true;
}
async function beetleSendRemoteTest() { return await beetleRemotePush("test",{}); }

/* ════════════════════ 유충 카드 (라인 목록 / 교체 대상 목록에서 공용) ════════════════════ */
function LarvaCard({ ind, crownM, crownF, lineCode, onOpen, onBottle }) {
  const lr = latestRec(ind), mw = maxWeight(ind), dl = lastDelta(ind);
  const dd = ind.status === "유충" && lr?.nextDate ? dday(lr.nextDate) : null;
  const red = reduction(ind);
  const dead = ind.status === "사망";
  const isCrown = ind.id === crownM || ind.id === crownF;
  return (
    <div id={"larva-" + ind.id} className={"card" + (dead ? " dead" : "") + (isCrown ? " crown" : "")} onClick={onOpen}>
      <div className="card-l">
        <div className="tagrow">
          {isCrown && <span className="crown-ic" title="기대주">👑</span>}
          <span className={"tag mono" + (dead ? " strike" : "")}>{ind.code}</span>
          <span className="chip" style={{ color: STATUS_COLOR[ind.status], borderColor: STATUS_COLOR[ind.status] + "55" }}>{ind.status}</span>
          {dd != null && <span className={"chip dd" + ddClass(dd)}>{dd <= 0 ? `D+${-dd} 지남` : `D-${dd}`}</span>}
          {allFlags(ind).map((fl) => <span key={fl} className="chip flag-mini">{fl === "성장불량" ? growthFlagLabel(ind) : fl}</span>)}
        </div>
        <div className="card-sub">
          {lineCode && <><b style={{ color: "var(--dim)", fontWeight: 700 }}>{lineCode}</b> · </>}
          {ind.sex !== "미구분" && (
            <><span className={ind.sex.includes("수") ? "sx-m" : "sx-f"}>{ind.sex.includes("수") ? "♂︎" : "♀︎"}</span>
            <b style={{ color: "var(--text)", fontWeight: 700, marginLeft: 3 }}>{ind.sex.includes("수") ? "수컷" : "암컷"}</b>
            {lr && " · "}</>
          )}
          {lr ? `최근 ${shortDate(lr.date)}` : (ind.sex === "미구분" ? "기록 전" : "")}
        </div>
        {lr && (lr.feedBrand || lr.feedType || lr.bottleSize) && (
          <div className="card-feed">{[lr.feedBrand || lr.feedType, ccLabel(lr.bottleSize), lr.pudding ? "푸딩컵" : null].filter(Boolean).join(" · ")}</div>
        )}
        <div className="card-val mono">
          {ind.status === "우화" && num(ind.eclosion?.totalLength) ? (
            <>{n1(num(ind.eclosion.totalLength))}<small>mm</small>{red && <em> 환원율 {n2(red)}</em>}</>
          ) : lr && num(lr.weight) ? (
            <>{n1(num(lr.weight))}<small>g</small>
              {dl != null && <em className={dl >= 0 ? "up" : "down"}> {dl >= 0 ? "▲" : "▼"}{n1(Math.abs(dl))}</em>}
              {mw && num(lr.weight) < mw && <em> 최대 {n1(mw)}g</em>}
              {lastHeadWidth(ind) && <em> 두폭 {n1(lastHeadWidth(ind))}</em>}</>
          ) : <span className="dim">기록 없음</span>}
        </div>
      </div>
      <div className="card-r">
        <Spark ind={ind} />
        {ind.status === "유충" && (
          <button className="btn tiny" onClick={(e) => { e.stopPropagation(); onBottle(); }}>+ 교체</button>
        )}
      </div>
    </div>
  );
}

/* ════════════════════ 라인 부모(부·모) 정보 카드 ════════════════════ */
function LineParentCard({ p, role, onOpen }) {
  const male = role === "부";
  if (!p) return (
    <div className="pcard empty">
      <div className="pcard-ph sp-ph"><span>{male ? "부 미지정" : "모 미지정"}</span></div>
      <div className="pcard-r"><div className="pcard-role dim"><span className={male ? "sx-m" : "sx-f"}>{male ? "♂︎" : "♀︎"}</span> 종충 미지정</div>
        <div className="pcard-sub">라인 수정에서 종충을 골라주세요</div></div>
    </div>
  );
  const ratio = num(p.totalLength) && num(p.jawLength) ? num(p.jawLength) / num(p.totalLength) * 100 : null;
  const meas = [
    num(p.totalLength) && ["총장", n1(num(p.totalLength)) + "mm"],
    num(p.jawLength) && ["턱", n1(num(p.jawLength)) + "mm"],
    num(p.jawWidth) && ["악폭", n1(num(p.jawWidth)) + "mm"],
    num(p.jawThick) && ["악후", n1(num(p.jawThick)) + "mm"],
    num(p.headWidth) && ["두폭", n1(num(p.headWidth)) + "mm"],
    num(p.thoraxWidth) && ["흉폭", n1(num(p.thoraxWidth)) + "mm"],
    ratio && ["턱비율", n1(ratio) + "%"],
  ].filter(Boolean);
  return (
    <div className={"pcard" + (male ? " male" : " female")} onClick={onOpen}>
      <SpeciesPhoto photo={p.photo} species={p.species} sex={p.sex} className="pcard-ph" />
      <div className="pcard-r">
        <div className="pcard-top">
          <span className="pcard-role"><span className={male ? "sx-m" : "sx-f"}>{male ? "♂︎" : "♀︎"}</span> 종충</span>
          <span className="tag mono">{p.code}</span>
          {p.gen && <span className="chip gen mono">{p.gen}</span>}
          {p.status === "사망" && <span className="chip" style={{ color: "#9A9088", borderColor: "#9A908855" }}>사망</span>}
        </div>
        <div className="pcard-sub">{[p.species, p.line, p.origin].filter(Boolean).join(" · ") || "정보 미입력"}</div>
        {meas.length > 0 ? (
          <div className="pcard-meas mono">
            {meas.map(([k, v]) => <span key={k}><i>{k}</i> <b>{v}</b></span>)}
          </div>
        ) : <div className="pcard-sub dim">측정값 미입력</div>}
      </div>
    </div>
  );
}

/* ════════════════════ 라인 암수 통계 ════════════════════ */
function LineSexStats({ kids }) {
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const rows = [
    { key: "수", label: "♂︎ 수컷", color: "#5A7A9A" },
    { key: "암", label: "♀︎ 암컷", color: "#A8884F" },
  ].map((r) => {
    const mine = kids.filter((i) => isActive(i) && (i.sex || "").includes(r.key));
    const ws = mine.filter((i) => i.status === "유충").map((i) => num(latestRec(i)?.weight)).filter(Boolean);
    const pw = mine.map((i) => num(i.pupation?.pupaWeight)).filter(Boolean);
    const tl = mine.map((i) => num(i.eclosion?.totalLength)).filter(Boolean);
    return { ...r, n: mine.length, w: avg(ws), wN: ws.length, p: avg(pw), pN: pw.length, t: avg(tl), tN: tl.length };
  }).filter((r) => r.n > 0);
  if (!rows.length) return null;
  const cell = { flex: 1, textAlign: "right" };
  const cnt = (n) => n > 0 ? <small style={{ color: "var(--dim)", fontWeight: 600 }}> ({n})</small> : null;
  return (
    <div className="panel">
      <div className="p-t">암수 통계 <small style={{ fontWeight: 600, textTransform: "none", letterSpacing: 0 }}>· 괄호 = 마릿수</small></div>
      <div style={{ display: "flex", fontSize: 11, color: "var(--dim)", fontWeight: 700, marginBottom: 6 }}>
        <span style={{ flex: 1.1 }}></span>
        <span style={cell}>유충무게</span><span style={cell}>번데기</span><span style={cell}>성충길이</span>
      </div>
      {rows.map((r) => (
        <div key={r.key} className="mono" style={{ display: "flex", alignItems: "baseline", padding: "4px 0", fontSize: 14 }}>
          <span style={{ flex: 1.1, color: r.color, fontWeight: 800, fontSize: 13 }}>{r.label} <small style={{ color: "var(--dim)", fontWeight: 600 }}>{r.n}</small></span>
          <span style={cell}>{r.w ? <><b>{n1(r.w)}</b><small style={{ color: "var(--dim)" }}>g</small>{cnt(r.wN)}</> : <span className="dim">—</span>}</span>
          <span style={cell}>{r.p ? <><b>{n1(r.p)}</b><small style={{ color: "var(--dim)" }}>g</small>{cnt(r.pN)}</> : <span className="dim">—</span>}</span>
          <span style={cell}>{r.t ? <><b>{n1(r.t)}</b><small style={{ color: "var(--dim)" }}>mm</small>{cnt(r.tN)}</> : <span className="dim">—</span>}</span>
        </div>
      ))}
    </div>
  );
}

/* ════════════════════ 라인 무게 그래프 (병갈이 회차 기준 꺾은선) ════════════════════ */
function LineWeightChart({ kids }) {
  /* 투입한 병이 1번 병. 푸딩컵 기록은 병 번호에서 제외 (푸딩 다음 병이 1병) */
  const series = kids.filter(isActive).map((ind) => {
    const ws = sortedRecs(ind).filter((r) => !isPudding(r)).map((r) => num(r.weight)).filter(Boolean);
    return { ind, pts: [{ n: 1, w: 0 }, ...ws.map((w, i) => ({ n: i + 2, w }))], recN: ws.length };
  }).filter((s) => s.recN >= 1);
  if (!series.length) return null;
  const maxN = Math.max(...series.map((s) => s.recN + 1)); /* 마지막 병 번호 */
  const maxW = Math.max(...series.flatMap((s) => s.pts.map((p) => p.w)));
  if (!maxN || !maxW) return null;
  const W = 340, H = 230, pl = 30, pr = 34, pt = 14, pb = 24;
  const X = (n) => pl + ((n - 1) / Math.max(1, maxN - 1)) * (W - pl - pr);
  const Y = (w) => pt + (1 - w / maxW) * (H - pt - pb);
  const colorOf = (ind) => (ind.sex || "").includes("수") ? "#5A7A9A" : (ind.sex || "").includes("암") ? "#A8884F" : "#B8B2A6";
  /* 유충 번호 끝자리 (예: 26SA01 → 01) */
  const tail = (code) => { const m = String(code).match(/(\d+)\s*$/); return m ? m[1] : String(code).slice(-3); };
  /* 암수 평균 (살아있는 유충의 최근 무게) — 가로 점선 */
  const avgOf = (sexKey) => {
    const ws = kids.filter((i) => isActive(i) && (i.sex || "").includes(sexKey) && i.status === "유충")
      .map((i) => num(latestRec(i)?.weight)).filter(Boolean);
    return ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : null;
  };
  const avgM = avgOf("수"), avgF = avgOf("암");
  const nM = series.filter((s) => (s.ind.sex || "").includes("수")).length;
  const nF = series.filter((s) => (s.ind.sex || "").includes("암")).length;
  const nU = series.length - nM - nF;
  /* 암수 1등(최근 무게 최대)만 번호 라벨 */
  const topOf = (sexKey) => {
    const mine = series.filter((s) => (s.ind.sex || "").includes(sexKey));
    if (!mine.length) return null;
    return mine.reduce((best, s) => (s.pts[s.pts.length - 1].w > best.pts[best.pts.length - 1].w ? s : best));
  };
  const topM = topOf("수"), topF = topOf("암");
  const topIds = [topM, topF].filter(Boolean).map((s) => s.ind.id);
  return (
    <>
    <div className="panel" style={{ marginBottom: 6 }}>
      <div className="p-t">무게 그래프
        <small style={{ fontWeight: 700, textTransform: "none", letterSpacing: 0, marginLeft: 8 }}>
          {nM > 0 && <span style={{ color: "#5A7A9A" }}>♂︎{nM} </span>}
          {nF > 0 && <span style={{ color: "#A8884F" }}>♀︎{nF} </span>}
          {nU > 0 && <span style={{ color: "#B8B2A6" }}>미구분{nU}</span>}
        </small>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
        {/* 가로 눈금선 + Y축 라벨 (0 / 중간 / 최대) */}
        {[0, maxW / 2, maxW].map((w, i) => (
          <g key={i}>
            <line x1={pl} y1={Y(w)} x2={W - pr} y2={Y(w)} stroke="#E7E3DC" strokeWidth="1" />
            <text x={pl - 4} y={Y(w) + 3.5} fontSize="9.5" fill="#8A8378" textAnchor="end" fontFamily="ui-monospace,monospace">{n1(w)}</text>
          </g>
        ))}
        {/* X축 회차 라벨 (0 ~ maxN) */}
        {Array.from({ length: maxN }, (_, i) => i + 1).map((n) => (
          <text key={n} x={X(n)} y={H - 8} fontSize="9.5" fill="#8A8378" textAnchor="middle" fontFamily="ui-monospace,monospace">{n}병</text>
        ))}
        {/* 암수 평균 가로 점선 (라벨은 왼쪽에) */}
        {avgM && (
          <g>
            <line x1={pl} y1={Y(avgM)} x2={W - pr} y2={Y(avgM)} stroke="#5A7A9A" strokeWidth="1.3" strokeDasharray="5 4" opacity="0.8" />
            <text x={pl + 3} y={Y(avgM) - 4} fontSize="9" fill="#5A7A9A" fontWeight="700" fontFamily="ui-monospace,monospace">♂︎평균 {n1(avgM)}</text>
          </g>
        )}
        {avgF && (
          <g>
            <line x1={pl} y1={Y(avgF)} x2={W - pr} y2={Y(avgF)} stroke="#A8884F" strokeWidth="1.3" strokeDasharray="5 4" opacity="0.8" />
            <text x={pl + 3} y={Y(avgF) - 4} fontSize="9" fill="#A8884F" fontWeight="700" fontFamily="ui-monospace,monospace">♀︎평균 {n1(avgF)}</text>
          </g>
        )}
        {/* 각 유충 꺾은선 (1등은 진하게) */}
        {series.map((s) => {
          const last = s.pts[s.pts.length - 1];
          const isTop = topIds.includes(s.ind.id);
          return (
            <g key={s.ind.id}>
              <polyline points={s.pts.map((p) => `${X(p.n)},${Y(p.w)}`).join(" ")}
                fill="none" stroke={colorOf(s.ind)} strokeWidth={isTop ? 2.2 : 1.4} strokeLinejoin="round" opacity={isTop ? 0.95 : 0.45} />
              {s.pts.slice(1).map((p, i) => (
                <circle key={i} cx={X(p.n)} cy={Y(p.w)} r={p.n === last.n ? (isTop ? 3.2 : 2.4) : 1.6} fill={colorOf(s.ind)} opacity={isTop ? 0.95 : 0.5} />
              ))}
            </g>
          );
        })}
        {/* 번호 라벨 — 암수 1등만 (오른쪽 끝이면 점 왼쪽에 표시) */}
        {[topM, topF].filter(Boolean).map((s) => {
          const last = s.pts[s.pts.length - 1];
          const nearRight = X(last.n) > W - 92;
          return (
            <text key={s.ind.id} x={nearRight ? X(last.n) - 7 : X(last.n) + 7} y={Y(last.w) + 3.5}
              fontSize="10" fill={colorOf(s.ind)} fontWeight="800" fontFamily="ui-monospace,monospace"
              textAnchor={nearRight ? "end" : "start"}>👑{tail(s.ind.code)} ({n1(last.w)}g)</text>
          );
        })}
      </svg>
    </div>
    <div className="hint" style={{ margin: "0 4px 14px" }}>👑번호 = 암수 1등(최근 무게) · 점선 = 암수 평균 · 가로축 = 병 번호(투입한 병이 1병)</div>
    </>
  );
}

/* ════════════════════ 사진 (본인 사진 → 종 디폴트 → 종 이름 빈칸) ════════════════════
   종 디폴트 사진: icons/species/<종이름>.png 로 올리면 자동 표시됩니다 */
const KING_STAG_DEFAULT_PHOTO = "icons/species/king-stag-default.jpg";
const KING_STAG_FEMALE_PHOTO = "icons/species/king-stag-female-default.jpg";
const isFemaleStag = (sex) => /^(F|female)$/i.test(String(sex || "").trim()) || /암컷|♀/.test(String(sex || ""));
const kingStagDefaultPhoto = (sex) => isFemaleStag(sex) ? KING_STAG_FEMALE_PHOTO : KING_STAG_DEFAULT_PHOTO;
const isKingStagSpecies = (species) =>
  /왕사슴벌레|dorcus[ ._-]*hopei|binodulosus|オオクワ|オオクワガタ/i.test(String(species || ""));
function SpeciesPhoto({ photo, species, sex, className }) {
  const [err, setErr] = useState(false);
  // Individual photos always win. This illustration is only a display fallback.
  if (photo) return <img src={photo} alt="" className={className} />;
  if (isKingStagSpecies(species))
    return <img src={kingStagDefaultPhoto(sex)} alt={`왕사슴벌레 ${isFemaleStag(sex) ? "암컷" : "수컷"} 기본 이미지`} className={className} />;
  if (!species || err) return (
    <div className={(className || "") + " sp-ph"}><span>{species || "종 미입력"}</span></div>
  );
  return <img src={"icons/species/" + encodeURIComponent(species) + ".png"} alt={species} className={className} onError={() => setErr(true)} />;
}

/* ════════════════════ 누대수(세대) 계산 ════════════════════
   WD(와일드) → WF1 → F2 → F3 …  /  혈통·산지가 다르면 CBF1
   레벨: WD=0, WF1·F1·CBF1=1, F2·CBF2=2 … */
function genLevel(g) {
  const s = String(g || "").trim().toUpperCase();
  if (!s) return null;
  if (s === "WD") return 0;
  const m = s.match(/(\d+)\s*$/);
  return m ? parseInt(m[1]) : null;
}
const isWD = (g) => String(g || "").trim().toUpperCase() === "WD";
const norm = (v) => String(v || "").trim();

/* 부·모 성충을 받아 자식 라인의 누대수를 계산 */
function calcGen(fa, mo) {
  if (!fa || !mo) return "";
  const gf = norm(fa.gen), gm = norm(mo.gen);
  if (!gf || !gm) return "";
  const sameOrigin = norm(fa.origin) !== "" && norm(fa.origin) === norm(mo.origin);
  const sameLine = norm(fa.line) !== "" && norm(fa.line) === norm(mo.line);
  /* 와일드끼리 */
  if (isWD(gf) && isWD(gm)) return sameOrigin ? "WF1" : "CBF1";
  /* 한쪽만 와일드 → 이종교배 */
  if (isWD(gf) || isWD(gm)) return "CBF1";
  const lf = genLevel(gf), lm = genLevel(gm);
  if (lf == null || lm == null) return "";
  /* 같은 혈통이면서 산지도 같아야 세대가 올라감 */
  if (sameLine && sameOrigin) {
    const next = Math.min(lf, lm) + 1;
    /* 접두어(WF/CBF/F)는 부모가 같은 계통일 때 그대로 이어감 — WF1×WF1 → WF2 */
    const pre = (g) => (g.toUpperCase().match(/^(CBF|WF|F)/) || ["F"])[0];
    const pf = pre(gf), pm = pre(gm);
    return (pf === pm ? pf : "F") + next;
  }
  return "CBF1"; /* 혈통 또는 산지가 다름 */
}

/* ════════════════════ 자동 백업 스냅샷 (최근 5개 순환 보관) ════════════════════ */
const SNAP_KEY = "beetle-snapshots", SNAP_MAX = 1;
async function snapList() {
  try { const raw = await idbGet(SNAP_KEY); const a = raw ? JSON.parse(raw) : []; return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}
/* 사진(base64)은 용량이 커서 스냅샷에는 항상 제외 — 되돌릴 때 현재 사진을 다시 붙여줍니다 */
function snapShrink(data) {
  const lite = JSON.parse(JSON.stringify(data));
  let had = false;
  (lite.parents || []).forEach((p) => { if (p.photo) { p.photo = ""; had = true; } });
  /* 교체 기록 사진도 제외 (개수가 많아 백업이 커짐) */
  (lite.individuals || []).forEach((i) => {
    (i.bottleRecords || []).forEach((r) => { if (r.photo) { r.photo = ""; had = true; } });
  });
  return { data: lite, noPhoto: had };
}
/* 되돌릴 때: 스냅샷에 없는 사진을 현재 데이터에서 같은 개체끼리 복원 */
function snapMergePhotos(snapData, current) {
  const byId = {}, byCode = {};
  const ck = (p) => (p.code || "") + "\u0000" + (p.species || ""); /* 종이 다르면 같은 번호도 별개 */
  (current.parents || []).forEach((p) => { if (p.photo) { byId[p.id] = p.photo; if (p.code) byCode[ck(p)] = p.photo; } });
  const out = JSON.parse(JSON.stringify(snapData));
  (out.parents || []).forEach((p) => { if (!p.photo) p.photo = byId[p.id] || byCode[ck(p)] || ""; });
  /* 교체 기록 사진도 현재 데이터에서 같은 기록끼리 복원 */
  const recPhoto = {};
  (current.individuals || []).forEach((i) => {
    (i.bottleRecords || []).forEach((r) => { if (r.photo) recPhoto[i.id + "|" + r.id] = r.photo; });
  });
  (out.individuals || []).forEach((i) => {
    (i.bottleRecords || []).forEach((r) => { if (!r.photo) r.photo = recPhoto[i.id + "|" + r.id] || ""; });
  });
  return out;
}
async function snapSave(data, reason) {
  try {
    const w = dataWeight(data);
    if (!w) return; /* 빈 데이터는 보관하지 않음 */
    const list = await snapList();
    const last = list[list.length - 1];
    /* 같은 날 이미 있고 내용이 비슷하면 갱신, 아니면 새로 추가 */
    const { data: body, noPhoto } = snapShrink(data);
    const entry = { at: Date.now(), weight: w, reason: reason || "자동", noPhoto, data: body };
    const sameDay = last && new Date(last.at).toDateString() === new Date().toDateString() && last.reason === entry.reason;
    const next = sameDay ? [...list.slice(0, -1), entry] : [...list, entry];
    while (next.length > SNAP_MAX) next.shift();
    await idbSet(SNAP_KEY, JSON.stringify(next));
  } catch (e) { /* 용량 초과 등은 조용히 무시 */ }
}

/* ════════════════════ 공용 UI ════════════════════ */
const F = ({ label, children, half }) => (
  <div className={"field" + (half ? " half" : "")}>
    <div className="label">{label}</div>
    {children}
  </div>
);

/* 균사/톱밥 브랜드 선택: 탭하면 샵별 제품 목록이 펼쳐지고, 맨 아래 직접 입력 */
/* 최근 90일간 그 먹이 종류에서 많이 쓴 제품 상위 5개 */
function topFeeds(individuals, feedType, limit = 5) {
  const since = addDays(today(), -90);
  const cnt = {};
  (individuals || []).forEach((i) => {
    (i.bottleRecords || []).forEach((r) => {
      if (!r.feedBrand || (r.feedType || "균사") !== feedType) return;
      if (r.date && r.date < since) return;
      cnt[r.feedBrand] = (cnt[r.feedBrand] || 0) + 1;
    });
  });
  return Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a.localeCompare(b, "ko"))
    .slice(0, limit).map((name) => ({ name, n: cnt[name] }));
}

function FeedPicker({ feedType, value, brands, onChange, placeholder, individuals }) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const groups = (FEED_PRODUCTS && FEED_PRODUCTS[feedType]) || [];
  const pick = (shop, item) => { onChange(`${shop} ${item}`); setOpen(false); setManual(false); };
  /* 직접 입력 모드거나, 목록에 없는 값이 이미 들어있으면 입력창 표시 */
  if (manual) {
    return (
      <div>
        <input className="in" list="dl-brands" value={value} autoFocus
          onChange={(e) => onChange(e.target.value)} placeholder={placeholder || "직접 입력"} />
        <button className="btn tiny mt" onClick={() => { setManual(false); setOpen(true); }}>← 목록에서 선택</button>
        <datalist id="dl-brands">{brands.map((b) => <option key={b} value={b} />)}</datalist>
      </div>
    );
  }
  return (
    <div>
      <button className="picker-btn" onClick={() => setOpen(!open)}>
        <span className={value ? "" : "dim"}>{value || placeholder || "탭하여 선택"}</span>
        <span className="picker-arrow">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="picker-panel">
          {(() => {
            const tops = topFeeds(individuals, feedType);
            if (tops.length === 0) return null;
            return (
              <div className="picker-group">
                <div className="picker-shop">자주 쓰는 {feedType}</div>
                <div className="picker-items">
                  {tops.map((t) => (
                    <button key={t.name} className={"picker-item" + (value === t.name ? " on" : "")}
                      onClick={() => { onChange(t.name); setOpen(false); setManual(false); }}>
                      {t.name}<span className="picker-n">{t.n}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
          {groups.length === 0 && <div className="picker-empty">등록된 제품이 없어요. 직접 입력해주세요.</div>}
          {groups.map((g) => (
            <div key={g.shop} className="picker-group">
              <div className="picker-shop">{g.shop}</div>
              <div className="picker-items">
                {g.items.map((item) => {
                  const full = `${g.shop} ${item}`;
                  return (
                    <button key={item} className={"picker-item" + (value === full ? " on" : "")} onClick={() => pick(g.shop, item)}>{item}</button>
                  );
                })}
              </div>
            </div>
          ))}
          <button className="picker-manual" onClick={() => { setManual(true); setOpen(false); }}>✏️ 직접 입력</button>
        </div>
      )}
    </div>
  );
}

function ConfirmBtn({ label, onConfirm, className }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (armed) { const t = setTimeout(() => setArmed(false), 2600); return () => clearTimeout(t); } }, [armed]);
  return (
    <button className={className} onClick={() => { if (armed) { onConfirm(); setArmed(false); } else setArmed(true); }}>
      {armed ? "한 번 더 누르면 실행됩니다" : label}
    </button>
  );
}

function Modal({ title, onClose, onSave, children }) {
  return (
    <div className="overlay">
      <div className="modal">
        <div className="mhead">
          <button className="hbtn" onClick={onClose}>취소</button>
          <div className="mtitle">{title}</div>
          <button className="hbtn primary" onClick={onSave}>저장</button>
        </div>
        <div className="mbody">{children}</div>
      </div>
    </div>
  );
}

/* 단순 목록 펼침 선택 (종 등): 탭하면 목록 펼침, 맨 아래 직접 입력 */
/* ════════════════════ 종 선택 (중분류 2단계) ════════════════════
   왕사슴벌레·넓적사슴벌레는 체장/극태/와일드/미분류를 한 번 더 고름 */
function SpeciesPicker({ value, onChange, placeholder }) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(null); /* 중분류 고르는 중인 종 */
  const [manual, setManual] = useState(false);
  if (manual) {
    return (
      <div>
        <input className="in" value={value} autoFocus onChange={(e) => onChange(e.target.value)} placeholder="직접 입력" />
        <button className="btn tiny mt" onClick={() => { setManual(false); setOpen(true); }}>← 목록에서 선택</button>
      </div>
    );
  }
  const pick = (v) => { onChange(v); setOpen(false); setGroup(null); };
  return (
    <div>
      <button className="picker-btn" onClick={() => { setOpen(!open); setGroup(null); }}>
        <span className={value ? "" : "dim"}>{value || placeholder || "탭하여 선택"}</span>
        <span className="picker-arrow">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="picker-panel">
          <div className="picker-items" style={{ padding: "11px 12px" }}>
            {group ? (
              <>
                <button className="picker-item back" onClick={() => setGroup(null)}>‹ {group.name}</button>
                {group.sub.map((sv) => {
                  const full = `${group.name}(${sv})`;
                  return <button key={sv} className={"picker-item" + (value === full ? " on" : "")} onClick={() => pick(full)}>{sv}</button>;
                })}
              </>
            ) : (
              SPECIES_TREE.map((sp) => (
                <button key={sp.name} className={"picker-item" + (value === sp.name ? " on" : "") + (sp.sub ? " has-sub" : "")}
                  onClick={() => (sp.sub ? setGroup(sp) : pick(sp.name))}>
                  {sp.name}{sp.sub && <span className="picker-more">›</span>}
                </button>
              ))
            )}
          </div>
          <button className="picker-manual" onClick={() => { setManual(true); setOpen(false); }}>직접 입력하기</button>
        </div>
      )}
    </div>
  );
}

function SimplePicker({ options, value, onChange, placeholder }) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  if (manual) {
    return (
      <div>
        <input className="in" value={value} autoFocus onChange={(e) => onChange(e.target.value)} placeholder={placeholder || "직접 입력"} />
        <button className="btn tiny mt" onClick={() => { setManual(false); setOpen(true); }}>← 목록에서 선택</button>
      </div>
    );
  }
  return (
    <div>
      <button className="picker-btn" onClick={() => setOpen(!open)}>
        <span className={value ? "" : "dim"}>{value || placeholder || "탭하여 선택"}</span>
        <span className="picker-arrow">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="picker-panel">
          <div className="picker-items" style={{ padding: "11px 12px" }}>
            {options.map((opt) => (
              <button key={opt} className={"picker-item" + (value === opt ? " on" : "")} onClick={() => { onChange(opt); setOpen(false); }}>{opt}</button>
            ))}
          </div>
          <button className="picker-manual" onClick={() => { setManual(true); setOpen(false); }}>✏️ 직접 입력</button>
        </div>
      )}
    </div>
  );
}

/* ════════════════════ 성충 등록/수정 폼 ════════════════════ */
function ParentForm({ initial, existingCodes, allParents, preset, onSave, onClose }) {
  const [f, setF] = useState({
    code: "", sex: "수컷 ♂", species: "", line: "", origin: "", gen: "",
    totalLength: "", jawLength: "", jawWidth: "", jawThick: "", headWidth: "", thoraxWidth: "", eclosionDate: "", source: "", memo: "", photo: "",
    sireId: "", damId: "", year: "",
    ...(preset || {}), /* 종/혈통 폴더 안에서 추가하면 그 값이 미리 채워짐 */
    ...(initial || {}),
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const [photoBusy, setPhotoBusy] = useState(false);
  const pickPhoto = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    setPhotoBusy(true);
    try { const dataUrl = await resizeImage(file); set("photo", dataUrl); }
    catch { alert("사진을 불러오지 못했어요"); }
    setPhotoBusy(false);
    e.target.value = "";
  };
  const isEdit = !!initial;
  const isGeuktae = (f.species || "").includes("극태");
  const isDanchi = (f.species || "").includes("단치");
  /* 측정 항목은 필요한 것만 켜서 입력 (값이 이미 있거나 극태면 자동으로 켜짐) */
  const [msOn, setMsOn] = useState({
    jaw: !!(initial && initial.jawLength),
    head: !!(initial && initial.headWidth),
    thorax: !!(initial && initial.thoraxWidth),
    jawwt: !!(initial && (initial.jawWidth || initial.jawThick)) || (initial ? false : false),
  });
  useEffect(() => { if (isGeuktae) setMsOn((p) => (p.jawwt ? p : { ...p, jawwt: true })); }, [isGeuktae]);
  const save = () => {
    if (!f.code.trim()) return alert("관리번호는 필수입니다");
    /* 관리번호는 '같은 종' 안에서만 중복을 막음 (종이 다르면 같은 번호 사용 가능) */
    const dup = (allParents || []).some((p) =>
      p.id !== (initial && initial.id) &&
      norm(p.code) === norm(f.code) &&
      norm(p.species) === norm(f.species));
    if (dup) return alert(`'${f.code.trim()}' 번호는 ${norm(f.species) || "종 미입력"}에 이미 있어요`);
    const registrationYear=f.eclosionDate ? itemYear(f) : String(f.year || "");
    if (!registrationYear || !yearSeq().includes(registrationYear)) return alert("우화일이 없다면 성충의 연도를 지정해 주세요.");
    onSave({ ...f, year: registrationYear, code: f.code.trim() });
  };
  return (
    <Modal title={isEdit ? "성충 정보 수정" : "성충 등록"} onClose={onClose} onSave={save}>
      <F label="사진">
        <label className="photo-pick">
          {f.photo ? (
            <img src={f.photo} alt="" className="photo-prev" />
          ) : isKingStagSpecies(f.species) ? (
            <div className="photo-empty" style={{position:"relative",padding:0,overflow:"hidden"}}>
              <img src={kingStagDefaultPhoto(f.sex)} alt={`왕사슴벌레 ${isFemaleStag(f.sex) ? "암컷" : "수컷"} 기본 이미지`} className="photo-prev" />
              <span style={{position:"absolute",bottom:6,right:6,background:"#fffE",borderRadius:6,padding:"4px 7px",fontSize:11,color:"#34271B"}}>
                {photoBusy ? "처리 중…" : "📷 내 사진 올리기"}
              </span>
            </div>
          ) : (
            <div className="photo-empty">{photoBusy ? "처리 중…" : "📷 사진 추가 (탭하여 선택)"}</div>
          )}
          <input type="file" accept="image/*" style={{ display: "none" }} onChange={pickPhoto} />
        </label>
        {f.photo && (
          <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => set("photo", "")}>사진 제거</button>
        )}
      </F>
      <div className="row">
        <F label="관리번호 *" half><input className="in mono" value={f.code} onChange={(e) => set("code", e.target.value)} placeholder="P-01" /></F>
        <F label="성별" half>
          <select className="in" value={f.sex} onChange={(e) => set("sex", e.target.value)}>
            <option>수컷 ♂</option><option>암컷 ♀</option>
          </select>
        </F>
      </div>
      <F label="종"><SpeciesPicker value={f.species} onChange={(v) => set("species", v)} placeholder="탭하여 선택" /></F>
      <div className="row">
        <F label="혈통 / 계보" half><input className="in" value={f.line} onChange={(e) => set("line", e.target.value)} /></F>
        <F label="산지" half><input className="in" value={f.origin} onChange={(e) => set("origin", e.target.value)} /></F>
      </div>
      <F label={f.eclosionDate ? "우화 연도 (자동)" : "성충 연도 (직접 선택)"}>
        {f.eclosionDate ? (
          <div className="in" style={{display:"flex",alignItems:"center"}}>{itemYear(f) === PAST_YEAR ? "~2025년" : itemYear(f) + "년"} · 우화일 기준</div>
        ) : (
          <SimplePicker options={yearOptions()} value={String(f.year || "")} onChange={(v) => set("year", v)} placeholder="연도 선택" />
        )}
        <div className="hint" style={{marginTop:6}}>{f.eclosionDate ? "우화일을 수정하면 연도도 자동으로 변경돼요." : "우화일이 없는 성충은 사용할 연도를 직접 지정해 주세요."}</div>
      </F>
      <F label="누대수">
        <SimplePicker options={GENS} value={f.gen} onChange={(v) => set("gen", v)} placeholder="탭하여 선택 (WD=와일드)" />
        <div className="hint" style={{ marginTop: 6 }}>
          와일드는 <b>WD</b>. 이 값으로 라인의 누대수가 자동 계산돼요 —
          같은 혈통·산지끼리면 세대가 올라가고(WF1→F2→F3), 다르면 <b>CBF1</b>이 돼요.
        </div>
      </F>
      <div className="sect">측정값</div>
      <F label="총장(체장) mm"><input className="in mono" inputMode="decimal" value={f.totalLength} onChange={(e) => set("totalLength", e.target.value)} /></F>
      {/* 필요한 항목만 켜서 입력 */}
      <div className="chiprow" style={{ marginTop: -4, marginBottom: 12 }}>
        {[["jaw", "턱 길이"], ["head", "두폭"], ["thorax", "흉폭"], ["jawwt", "악폭·악후"]].map(([k, label]) => (
          <button key={k} className={"chipbtn" + (msOn[k] ? " on" : "")}
            onClick={() => setMsOn((p) => ({ ...p, [k]: !p[k] }))}>{msOn[k] ? "− " : "+ "}{label}</button>
        ))}
      </div>
      {msOn.jaw && (
        <>
          <F label="턱 길이 mm"><input className="in mono" inputMode="decimal" value={f.jawLength} onChange={(e) => set("jawLength", e.target.value)} /></F>
          {num(f.totalLength) && num(f.jawLength) && (
            <div className="hint" style={{ marginTop: -4, marginBottom: 11 }}>
              턱 비율 <b>{n1(num(f.jawLength) / num(f.totalLength) * 100)}%</b> (턱÷체장){isDanchi ? " · 단치 평가" : ""}
            </div>
          )}
        </>
      )}
      {msOn.jawwt && (
        <>
          {isGeuktae && <div className="hint" style={{ marginTop: -4, marginBottom: 8, color: "#937640" }}>극태 종 — 악폭·악후를 기록하세요</div>}
          <div className="row">
            <F label="악폭 mm" half><input className="in mono" inputMode="decimal" value={f.jawWidth} onChange={(e) => set("jawWidth", e.target.value)} /></F>
            <F label="악후 mm" half><input className="in mono" inputMode="decimal" value={f.jawThick} onChange={(e) => set("jawThick", e.target.value)} /></F>
          </div>
        </>
      )}
      {msOn.head && (
        <F label="두폭 mm"><input className="in mono" inputMode="decimal" value={f.headWidth} onChange={(e) => set("headWidth", e.target.value)} /></F>
      )}
      {msOn.thorax && (
        <F label="흉폭 mm"><input className="in mono" inputMode="decimal" value={f.thoraxWidth} onChange={(e) => set("thoraxWidth", e.target.value)} /></F>
      )}
      <div className="sect">부모 (혈통 연결)</div>
      {(!allParents || allParents.length === 0) && <div className="hint" style={{ marginTop: -4, marginBottom: 11 }}>다른 성충을 등록하면 이 성충의 부모로 연결할 수 있어요</div>}
      <div className="row">
        <F label="부 성충 ♂︎" half>
          <select className="in" value={f.sireId || ""} onChange={(e) => set("sireId", e.target.value)}>
            <option value="">미지정</option>
            {(allParents || []).filter((p) => p.sex.includes("수") && p.id !== (initial && initial.id)).map((p) => (
              <option key={p.id} value={p.id}>{[p.code, p.species, num(p.totalLength) ? `${n1(num(p.totalLength))}mm` : null].filter(Boolean).join(" · ")}</option>
            ))}
          </select>
        </F>
        <F label="모 성충 ♀︎" half>
          <select className="in" value={f.damId || ""} onChange={(e) => set("damId", e.target.value)}>
            <option value="">미지정</option>
            {(allParents || []).filter((p) => p.sex.includes("암") && p.id !== (initial && initial.id)).map((p) => (
              <option key={p.id} value={p.id}>{[p.code, p.species, num(p.totalLength) ? `${n1(num(p.totalLength))}mm` : null].filter(Boolean).join(" · ")}</option>
            ))}
          </select>
        </F>
      </div>

      <div className="sect">기타</div>
      <div className="row">
        <F label="우화일" half><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.eclosionDate || ""} onChange={(e) => set("eclosionDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("eclosionDate", "")}>지우기</button></div></F>
        <F label="입수처" half><input className="in" value={f.source} onChange={(e) => set("source", e.target.value)} placeholder="자가 / 샵명" /></F>
      </div>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>
    </Modal>
  );
}

/* ════════════════════ 성충 사육이력 행 입력 폼 ════════════════════ */
function GrowthRowForm({ initial, brands, onSave, onClose, onDelete, individuals }) {
  const [f, setF] = useState({
    date: today(), instar: "", feedType: "균사", feedBrand: "", bottleSize: "", weight: "", memo: "",
    ...(initial || {}),
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const save = () => { if (!f.date) return alert("날짜는 필수입니다"); const { nextDays, ...rest } = f; onSave(rest); };
  return (
    <Modal title={initial ? "사육 이력 수정" : "사육 이력 추가"} onClose={onClose} onSave={save}>
      <div className="row">
        <F label="날짜 *" half><input type="date" className="in" value={f.date} onChange={(e) => set("date", e.target.value)} /></F>
        <F label="령" half>
          <select className="in" value={f.instar} onChange={(e) => set("instar", e.target.value)}>
            <option value="">선택</option>{INSTARS.map((i) => <option key={i}>{i}</option>)}
          </select>
        </F>
      </div>
      <div className="row">
        <F label="무게 g" half><input className="in mono" inputMode="decimal" value={f.weight} onChange={(e) => set("weight", e.target.value)} placeholder="16.0" /></F>
        <F label="병 용량" half>
          <div className="cc-wrap">
            <input className="in mono" inputMode="numeric" value={f.bottleSize}
              onChange={(e) => set("bottleSize", e.target.value.replace(/[^0-9]/g, ""))} placeholder="800" />
            <span className="cc-suffix">cc</span>
          </div>
        </F>
      </div>
      <div className="row">
        <F label="먹이 종류" half>
          <select className="in" value={f.feedType} onChange={(e) => set("feedType", e.target.value)}>
            {FEED_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </F>
        <F label="브랜드" half><FeedPicker feedType={f.feedType} value={f.feedBrand} brands={brands} individuals={individuals} onChange={(v) => set("feedBrand", v)} placeholder="탭하여 선택" /></F>
      </div>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>
      {onDelete && (
        <div style={{ marginTop: 20, paddingTop: 14, borderTop: "1px dashed var(--line)", textAlign: "center" }}>
          <ConfirmBtn className="btn danger sm" label="이 이력 삭제" onConfirm={onDelete} />
        </div>
      )}
      <datalist id="dl-brands">{brands.map((b) => <option key={b} value={b} />)}</datalist>
    </Modal>
  );
}

/* ════════════════════ 라인 등록/수정 폼 ════════════════════ */
function LineForm({ initial, parents, existingCodes, onSave, onClose, onRenumber, hasLarvae, defaultYear: dy }) {
  const [f, setF] = useState({
    code: "", fatherId: "", motherId: "", species: "", origin: "", gen: "",
    pairDate: "", setDate: "", breakdownDate: "", memo: "", year: dy || "",
    ...(initial || {}),
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const isEdit = !!initial;
  const currentSire = parents.find(p => p.id === f.fatherId);
  const currentDam = parents.find(p => p.id === f.motherId);
  // Independent year selectors: use the linked adults' year when editing a line.
  const [sireYear, setSireYear] = useState(() => currentSire ? itemYear(currentSire) : String(initial?.year || dy || defaultYear()));
  const [damYear, setDamYear] = useState(() => currentDam ? itemYear(currentDam) : String(initial?.year || dy || defaultYear()));
  const years = [...new Set([...yearOptions(), ...parents.map(itemYear), sireYear, damYear])].filter(Boolean);
  const yearLabel = y => y === PAST_YEAR ? "~2025년" : y === "all" ? "전체 연도" : y + "년";
  const availableSires = parents.filter(p => (p.sex || "").includes("수") && (sireYear === "all" || itemYear(p) === sireYear));
  const availableDams = parents.filter(p => (p.sex || "").includes("암") && (damYear === "all" || itemYear(p) === damYear));
  const missingSire = !!f.fatherId && !parents.some((p) => p.id === f.fatherId);
  const missingDam = !!f.motherId && !parents.some((p) => p.id === f.motherId);
  const parentOptionLabel = p => [p.code,p.species,num(p.totalLength) ? `${n1(num(p.totalLength))}mm` : null,p.line,yearLabel(itemYear(p))].filter(Boolean).join(" · ");
  const pick = (role, pid) => {
    const p = parents.find((x) => x.id === pid);
    setF((prev) => {
      const next = {
        ...prev, [role]: pid,
        species: prev.species || p?.species || "",
        origin: prev.origin || p?.origin || "",
      };
      /* 부·모가 모두 정해지면 누대수 자동 계산 (직접 수정 가능) */
      const fa = parents.find((x) => x.id === next.fatherId);
      const mo = parents.find((x) => x.id === next.motherId);
      const auto = calcGen(fa, mo);
      if (auto) next.gen = auto;
      return next;
    });
  };
  const save = () => {
    if (!f.code.trim()) return alert("라인명은 필수입니다");
    if (!isEdit && existingCodes.includes(f.code.trim())) return alert("이미 사용 중인 라인명입니다");
    onSave({ ...f, code: f.code.trim() });
  };
  return (
    <Modal title={isEdit ? "라인 정보 수정" : "새 라인 만들기"} onClose={onClose} onSave={save}>
      <F label="라인명 *"><input className="in mono" value={f.code} onChange={(e) => set("code", e.target.value)} placeholder="26-A" /></F>
      <F label="연도">
        <SimplePicker options={yearOptions()} value={String(f.year || BASE_YEAR)} onChange={(v) => set("year", v)} placeholder="탭하여 선택" />
        <div className="hint" style={{ marginTop: 6 }}>라인 연도와 종충의 우화 연도는 서로 달라도 괜찮아요.</div>
      </F>
      <div className="sect">성충 조합</div>
      {parents.length === 0 && <div className="hint" style={{ marginTop: -4, marginBottom: 11 }}>성충 탭에서 부모를 먼저 등록하면 여기서 선택할 수 있어요</div>}
      <div className="row">
        <F label="♂︎ 수컷 연도" half>
          <select className="in" value={sireYear} onChange={(e) => setSireYear(e.target.value)}>
            {years.map(y => <option key={y} value={y}>{yearLabel(y)}</option>)}
            <option value="all">전체 연도</option>
          </select>
        </F>
        <F label="♀︎ 암컷 연도" half>
          <select className="in" value={damYear} onChange={(e) => setDamYear(e.target.value)}>
            {years.map(y => <option key={y} value={y}>{yearLabel(y)}</option>)}
            <option value="all">전체 연도</option>
          </select>
        </F>
      </div>
      <div className="row">
        <F label="♂︎ 종충" half>
          <select className="in" value={currentSire && (sireYear === "all" || itemYear(currentSire) === sireYear) ? f.fatherId : ""} onChange={(e) => pick("fatherId", e.target.value)}>
            <option value="">미지정</option>
            {availableSires.map(p => <option key={p.id} value={p.id}>{parentOptionLabel(p)}</option>)}
          </select>
          {currentSire && sireYear !== "all" && itemYear(currentSire) !== sireYear && <div className="hint">기존 선택 유지: {currentSire.code} ({yearLabel(itemYear(currentSire))})</div>}
          {!availableSires.length && <div className="hint">선택한 연도에 수컷 성충이 없어요.</div>}
        </F>
        <F label="♀︎ 종충" half>
          <select className="in" value={currentDam && (damYear === "all" || itemYear(currentDam) === damYear) ? f.motherId : ""} onChange={(e) => pick("motherId", e.target.value)}>
            <option value="">미지정</option>
            {availableDams.map(p => <option key={p.id} value={p.id}>{parentOptionLabel(p)}</option>)}
          </select>
          {currentDam && damYear !== "all" && itemYear(currentDam) !== damYear && <div className="hint">기존 선택 유지: {currentDam.code} ({yearLabel(itemYear(currentDam))})</div>}
          {!availableDams.length && <div className="hint">선택한 연도에 암컷 성충이 없어요.</div>}
        </F>
      </div>
      {(missingSire || missingDam) && (
        <div className="hint" style={{marginTop:8,color:"#B35A41"}}>
          ⚠️ 기존에 연결한 {missingSire && missingDam ? "부모 성충" : missingSire ? "수컷 종충" : "암컷 종충"}이 현재 성충 목록에 없습니다. 삭제된 성충은 선택 목록에 나오지 않아요. 새 종충을 선택하거나 미지정으로 변경해 주세요.
        </div>
      )}
      <div className="row">
        <F label="종" half><SpeciesPicker value={f.species} onChange={(v) => set("species", v)} placeholder="탭하여 선택" /></F>
        <F label="산지" half><input className="in" value={f.origin} onChange={(e) => set("origin", e.target.value)} /></F>
      </div>
      <F label="누대수">
        <SimplePicker options={GENS} value={f.gen} onChange={(v) => set("gen", v)} placeholder="부·모를 고르면 자동 계산돼요" />
        {(() => {
          const fa = parents.find((x) => x.id === f.fatherId), mo = parents.find((x) => x.id === f.motherId);
          const auto = calcGen(fa, mo);
          if (!auto) return <div className="hint" style={{ marginTop: 6 }}>부·모 성충에 누대수를 입력해두면 자동으로 계산돼요</div>;
          return (
            <div className="hint" style={{ marginTop: 6 }}>
              자동 계산 <b className="mono">{auto}</b>
              {f.gen !== auto && <button className="btn tiny" style={{ marginLeft: 8 }} onClick={() => set("gen", auto)}>적용</button>}
            </div>
          );
        })()}
      </F>
      <div className="sect">날짜</div>
      <F label="페어링일"><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.pairDate || ""} onChange={(e) => set("pairDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("pairDate", "")}>지우기</button></div></F>
      <F label="산란 셋팅일"><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.setDate || ""} onChange={(e) => set("setDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("setDate", "")}>지우기</button></div></F>
      <F label="산란 해체일"><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.breakdownDate || ""} onChange={(e) => set("breakdownDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("breakdownDate", "")}>지우기</button></div></F>
      {f.setDate && !f.breakdownDate && (
        <div className="hint" style={{ marginTop: -4, marginBottom: 11 }}>
          비워두면 캘린더에 <b className="mono">{addDays(f.setDate, 30)}</b> 해체 예정으로 표시돼요 (셋팅 +1달). 실제 해체일을 넣으면 그 날짜로 바뀝니다.
        </div>
      )}
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>
      {isEdit && hasLarvae && (
        <>
          <div className="sect">유충 관리</div>
          <button className="btn" style={{ width: "100%" }} onClick={onRenumber}>유충 번호 일괄 변경</button>
          <div className="hint" style={{ marginTop: 7 }}>이 라인 유충들의 관리번호 앞부분(접두어)을 한 번에 바꿔요. 예: A-01 → B-01</div>
        </>
      )}
    </Modal>
  );
}

/* ════════════════════ 번호 일괄 변경 폼 (접두어 바꾸기) ════════════════════ */
function RenumberForm({ line, larvae, onSave, onClose }) {
  const splitCode = (code) => {
    const m = String(code).match(/^(.*?)(\d+)\s*$/); /* 접두어 + 끝 숫자 */
    return m ? { prefix: m[1], num: m[2] } : { prefix: code, num: "" };
  };
  const guessPrefix = (() => {
    const counts = {};
    larvae.forEach((i) => { const p = splitCode(i.code).prefix; counts[p] = (counts[p] || 0) + 1; });
    let best = "", bestN = -1;
    Object.keys(counts).forEach((p) => { if (counts[p] > bestN) { best = p; bestN = counts[p]; } });
    return best;
  })();
  const [newPrefix, setNewPrefix] = useState(guessPrefix);
  const sorted = [...larvae].sort((a, b) => a.code.localeCompare(b.code, "ko", { numeric: true }));
  const preview = sorted.map((i) => {
    const { num } = splitCode(i.code);
    const newCode = num ? `${newPrefix}${num}` : `${newPrefix}${i.code}`;
    return { id: i.id, old: i.code, neu: newCode };
  });
  const newCodes = preview.map((p) => p.neu);
  const dupCode = newCodes.find((c, idx) => newCodes.indexOf(c) !== idx);
  const save = () => {
    if (dupCode) return alert(`'${dupCode}' 번호가 겹쳐요. 접두어를 다시 확인해주세요`);
    onSave(preview.filter((p) => p.old !== p.neu).map((p) => ({ id: p.id, code: p.neu })));
  };
  return (
    <Modal title={`${line.code} 번호 일괄 변경`} onClose={onClose} onSave={save}>
      <div className="hint" style={{ marginTop: -2, marginBottom: 12 }}>
        끝 번호(01, 02…)는 그대로 두고 <b>앞부분(접두어)만</b> 한 번에 바꿔요. 예: <b className="mono">A-01</b> → 접두어 <b className="mono">B-</b> → <b className="mono">B-01</b>
      </div>
      <F label="새 접두어"><input className="in mono" value={newPrefix} onChange={(e) => setNewPrefix(e.target.value)} placeholder="예: B-" /></F>
      <div className="sect">변경 미리보기 ({preview.length}마리)</div>
      <div className="panel" style={{ maxHeight: 280, overflowY: "auto" }}>
        {preview.map((p) => (
          <div key={p.id} className="kv-row">
            <span className="kv-k mono" style={{ width: "auto", flex: 1 }}>{p.old}</span>
            <span className="dim">→</span>
            <span className="kv-v mono" style={{ flex: 1, textAlign: "right", color: p.old !== p.neu ? "var(--gold-d)" : "var(--dim)", fontWeight: 700 }}>{p.neu}</span>
          </div>
        ))}
      </div>
      {dupCode && <div className="hint" style={{ color: "#B4503F" }}>⚠️ '{dupCode}' 번호가 겹쳐요. 접두어를 확인해주세요</div>}
    </Modal>
  );
}

/* ════════════════════ 유충 일괄 추가 폼 ════════════════════ */
function LarvaAddForm({ line, existingCodes, onSave, onClose }) {
  /* 기존 번호에서 접두어와 다음 번호를 이어받음 (예: SK-20 → 접두어 "SK-", 다음 21) */
  const parsed = existingCodes.map((c) => {
    const m = String(c).match(/^(.*?)(\d+)\s*$/);
    return m ? { prefix: m[1], num: parseInt(m[2]), pad: m[2].length } : null;
  }).filter(Boolean);
  /* 가장 많이 쓰인 접두어를 기본값으로 */
  const guessPrefix = (() => {
    if (!parsed.length) return "";
    const cnt = {};
    parsed.forEach((p) => { cnt[p.prefix] = (cnt[p.prefix] || 0) + 1; });
    return Object.keys(cnt).reduce((a, b) => (cnt[b] > cnt[a] ? b : a));
  })();
  /* 그 접두어를 쓰는 번호들 중 가장 큰 값 다음부터 */
  const sameGroup = parsed.filter((p) => p.prefix === guessPrefix);
  const nextStart = sameGroup.length ? Math.max(...sameGroup.map((p) => p.num)) + 1 : 1;
  const [f, setF] = useState({ prefix: guessPrefix, start: String(nextStart), count: "1", sex: "미구분", memo: "" });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const start = parseInt(f.start), count = parseInt(f.count);
  const valid = isFinite(start) && start >= 0 && isFinite(count) && count >= 1 && count <= 100;
  /* 기존 번호와 같은 자릿수로 맞춤 (01 / 001 등) */
  const padLen = sameGroup.length ? Math.max(2, ...sameGroup.map((p) => p.pad)) : 2;
  const padN = (n) => String(n).padStart(padLen, "0");
  const codes = valid ? Array.from({ length: count }, (_, i) => `${f.prefix}${padN(start + i)}`) : [];
  const dup = codes.find((c) => existingCodes.includes(c));
  const save = () => {
    if (!valid) return alert("시작 번호와 마릿수를 확인해주세요 (1~100마리)");
    if (dup) return alert(`'${dup}' 번호가 이미 이 라인에 있어요. 시작 번호를 바꿔주세요`);
    onSave(codes.map((code) => ({ code, sex: f.sex, memo: f.memo })));
  };
  return (
    <Modal title={`${line.code} 라인에 유충 추가`} onClose={onClose} onSave={save}>
      <div className="row">
        <F label="번호 접두어" half><input className="in mono" value={f.prefix} onChange={(e) => set("prefix", e.target.value)} placeholder="(선택) A-" /></F>
        <F label="시작 번호" half><input className="in mono" inputMode="numeric" value={f.start} onChange={(e) => set("start", e.target.value)} /></F>
      </div>
      <F label="마릿수">
        <input className="in mono" inputMode="numeric" value={f.count} onChange={(e) => set("count", e.target.value)} />
        <div className="chiprow">
          {[1, 5, 10, 20].map((n) => <button key={n} className="chipbtn" onClick={() => set("count", String(n))}>{n}마리</button>)}
        </div>
      </F>
      <F label="성별 (일괄 적용)">
        <select className="in" value={f.sex} onChange={(e) => set("sex", e.target.value)}>
          <option>미구분</option><option>수컷 ♂</option><option>암컷 ♀</option>
        </select>
      </F>
      <F label="공통 메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>
      {valid && (
        <div className="hint" style={{ fontSize: 13 }}>
          생성될 번호: <b className="mono">{codes[0]}</b>{count > 1 && <> ~ <b className="mono">{codes[codes.length - 1]}</b></>} ({count}마리)
          {dup && <span style={{ color: "#B4503F" }}> · ⚠️ 중복 번호 있음</span>}
        </div>
      )}
    </Modal>
  );
}

/* ════════════════════ 유충 정보 수정 폼 ════════════════════ */
function LarvaEditForm({ initial, lines, onSave, onClose }) {
  const [f, setF] = useState({ code: initial.code, sex: initial.sex || "미구분", status: initial.status, lineId: initial.lineId, memo: initial.memo || "" });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const save = () => {
    if (!f.code.trim()) return alert("관리번호는 필수입니다");
    onSave({ ...f, code: f.code.trim() });
  };
  return (
    <Modal title="유충 정보 수정" onClose={onClose} onSave={save}>
      <div className="row">
        <F label="관리번호 *" half><input className="in mono" value={f.code} onChange={(e) => set("code", e.target.value)} /></F>
        <F label="성별" half>
          <select className="in" value={f.sex} onChange={(e) => set("sex", e.target.value)}>
            <option>미구분</option><option>수컷 ♂</option><option>암컷 ♀</option>
          </select>
        </F>
      </div>
      <F label="상태">
        <select className="in" value={f.status} onChange={(e) => set("status", e.target.value)}>
          {STATUSES.map((s) => <option key={s}>{s}</option>)}
        </select>
      </F>
      <F label="소속 라인">
        <select className="in" value={f.lineId} onChange={(e) => set("lineId", e.target.value)}>
          {lines.map((l) => <option key={l.id} value={l.id}>{l.code}{l.species ? ` · ${l.species}` : ""}</option>)}
        </select>
      </F>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>

    </Modal>
  );
}

/* ════════════════════ 병갈이 폼 ════════════════════ */
function BottleForm({ initial, brands, onSave, onClose, onDelete, individuals }) {
  const [f, setF] = useState({
    date: today(), instar: "", weight: "", headWidth: "",
    feedType: "균사", feedBrand: "", bottleSize: "", nextDate: "", memo: "", flags: [], pudding: false, photo: "",
    ...(initial || {}),
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const [photoBusy, setPhotoBusy] = useState(false);
  /* 교체 기록은 개수가 많아 사진을 작게 압축해 저장 */
  const pickPhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setPhotoBusy(true);
    try { set("photo", await resizeImage(file, 560, 0.62)); }
    catch (err) { alert("사진을 불러오지 못했어요"); }
    setPhotoBusy(false);
    e.target.value = "";
  };
  const save = () => { if (!f.date) return alert("날짜는 필수입니다"); const { nextDays, ...rest } = f; onSave(rest); };
  return (
    <Modal title={initial ? "교체 기록 수정" : "교체 기록"} onClose={onClose} onSave={save}>
      <div className="row">
        <F label="교체 날짜 *" half><input type="date" className="in" value={f.date} onChange={(e) => set("date", e.target.value)} /></F>
        <F label="령" half>
          <select className="in" value={f.instar} onChange={(e) => set("instar", e.target.value)}>
            <option value="">선택</option>{INSTARS.map((i) => <option key={i}>{i}</option>)}
          </select>
        </F>
      </div>
      <div className="row">
        <F label="유충 무게 g" half><input className="in mono" inputMode="decimal" value={f.weight} onChange={(e) => set("weight", e.target.value)} placeholder="34.2" /></F>
        <F label="두폭 mm" half><input className="in mono" inputMode="decimal" value={f.headWidth} onChange={(e) => set("headWidth", e.target.value)} /></F>
      </div>
      <div className="row">
        <F label="먹이 종류" half>
          <select className="in" value={f.feedType} onChange={(e) => set("feedType", e.target.value)}>
            {FEED_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </F>
        <F label="병 용량" half>
          <div className="cc-wrap">
            <input className="in mono" inputMode="numeric" value={f.bottleSize}
              onChange={(e) => set("bottleSize", e.target.value.replace(/[^0-9]/g, ""))} placeholder="1400" />
            <span className="cc-suffix">cc</span>
          </div>
          <div className="chiprow">
            {BOTTLES.map((b) => <button key={b} className="chipbtn" onClick={() => set("bottleSize", b)}>{b}</button>)}
          </div>
        </F>
      </div>
      <F label="푸딩컵">
        <button className={"chipbtn" + (f.pudding ? " on" : "")} onClick={() => set("pudding", !f.pudding)}>
          {f.pudding ? "✓ 푸딩컵" : "+ 푸딩컵"}
        </button>
        <div className="hint" style={{ marginTop: 6 }}>푸딩컵으로 먹인 기록이면 켜주세요. 그래프에서 <b>푸딩 다음에 넣은 병이 1병</b>으로 잡혀요.</div>
      </F>
      <F label="브랜드 · 제품명"><FeedPicker feedType={f.feedType} value={f.feedBrand} brands={brands} individuals={individuals} onChange={(v) => set("feedBrand", v)} placeholder="탭하여 선택" /></F>
      <F label="다음 교체 예정일">
        <input type="date" className="in" value={f.nextDate} onChange={(e) => set("nextDate", e.target.value)} />
        <div className="row" style={{ marginTop: 8, alignItems: "center", gap: 8 }}>
          <input className="in mono" inputMode="numeric" style={{ flex: "0 0 96px" }}
            value={f.nextDays || ""} placeholder="일수"
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9]/g, "");
              setF((p) => ({ ...p, nextDays: v, nextDate: v ? addDays(p.date || today(), parseInt(v)) : p.nextDate }));
            }} />
          <span className="hint" style={{ margin: 0 }}>
            일 뒤{f.nextDays ? <> → <b className="mono">{addDays(f.date || today(), parseInt(f.nextDays))}</b></> : " (숫자만 입력하면 자동 계산)"}
          </span>
        </div>
        <div className="chiprow">
          {[40, 90, 100, 120].map((d) => (
            <button key={d} className="chipbtn" onClick={() => setF((p) => ({ ...p, nextDays: String(d), nextDate: addDays(p.date || today(), d) }))}>+{d}일</button>
          ))}
        </div>
        <div className="hint">예정일을 정하면 캘린더 탭에 자동으로 표시돼요</div>
      </F>
      <F label="사진">
        <label className="photo-pick">
          {f.photo ? (
            <img src={f.photo} alt="" className="photo-prev sm" />
          ) : (
            <div className="photo-empty sm">{photoBusy ? "처리 중…" : "📷 사진 추가 (탭하여 선택)"}</div>
          )}
          <input type="file" accept="image/*" style={{ display: "none" }} onChange={pickPhoto} />
        </label>
        {f.photo && (
          <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => set("photo", "")}>사진 제거</button>
        )}
      </F>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} placeholder="식흔 상태 등" /></F>
      {onDelete && (
        <div style={{ marginTop: 20, paddingTop: 14, borderTop: "1px dashed var(--line)", textAlign: "center" }}>
          <ConfirmBtn className="btn danger sm" label="이 기록 삭제" onConfirm={onDelete} />
        </div>
      )}
      <datalist id="dl-brands">{brands.map((b) => <option key={b} value={b} />)}</datalist>
    </Modal>
  );
}

/* ════════════════════ 일괄 병갈이 폼 ════════════════════ */
function BulkBottleForm({ larvae, brands, onSave, onClose, individuals }) {
  /* 유충 상태인 개체만 대상, 기본은 전체 선택 */
  const targets = larvae.filter((i) => i.status === "유충");
  const [picked, setPicked] = useState(() => new Set(targets.map((i) => i.id)));
  const [f, setF] = useState({
    date: today(), instar: "", feedType: "균사", feedBrand: "", bottleSize: "", nextDate: "", memo: "",
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const toggle = (id) => setPicked((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = picked.size === targets.length;
  const save = () => {
    if (!f.date) return alert("날짜는 필수입니다");
    if (picked.size === 0) return alert("적용할 유충을 1마리 이상 선택해주세요");
    const { nextDays, ...rest } = f;
    onSave([...picked], rest);
  };
  return (
    <Modal title="일괄 교체" onClose={onClose} onSave={save}>
      {targets.length === 0 ? (
        <div className="hint">교체할 수 있는 유충(상태=유충)이 없어요.</div>
      ) : (
        <>
          <div className="sect">공통 입력값 (선택한 유충에 동일 적용)</div>
          <div className="row">
            <F label="교체 날짜 *" half><input type="date" className="in" value={f.date} onChange={(e) => set("date", e.target.value)} /></F>
            <F label="령" half>
              <select className="in" value={f.instar} onChange={(e) => set("instar", e.target.value)}>
                <option value="">선택</option>{INSTARS.map((i) => <option key={i}>{i}</option>)}
              </select>
            </F>
          </div>
          <div className="row">
            <F label="먹이 종류" half>
              <select className="in" value={f.feedType} onChange={(e) => set("feedType", e.target.value)}>
                {FEED_TYPES.map((t) => <option key={t}>{t}</option>)}
              </select>
            </F>
            <F label="병 용량" half>
          <div className="cc-wrap">
            <input className="in mono" inputMode="numeric" value={f.bottleSize}
              onChange={(e) => set("bottleSize", e.target.value.replace(/[^0-9]/g, ""))} placeholder="1400" />
            <span className="cc-suffix">cc</span>
          </div>
          <div className="chiprow">
            {BOTTLES.map((b) => <button key={b} className="chipbtn" onClick={() => set("bottleSize", b)}>{b}</button>)}
          </div>
        </F>
          </div>
          <F label="브랜드 · 제품명"><FeedPicker feedType={f.feedType} value={f.feedBrand} brands={brands} individuals={individuals} onChange={(v) => set("feedBrand", v)} placeholder="탭하여 선택" /></F>
          <F label="다음 교체 예정일">
            <input type="date" className="in" value={f.nextDate} onChange={(e) => set("nextDate", e.target.value)} />
            <div className="row" style={{ marginTop: 8, alignItems: "center", gap: 8 }}>
              <input className="in mono" inputMode="numeric" style={{ flex: "0 0 96px" }}
                value={f.nextDays || ""} placeholder="일수"
                onChange={(e) => {
                  const v = e.target.value.replace(/[^0-9]/g, "");
                  setF((p) => ({ ...p, nextDays: v, nextDate: v ? addDays(p.date || today(), parseInt(v)) : p.nextDate }));
                }} />
              <span className="hint" style={{ margin: 0 }}>
                일 뒤{f.nextDays ? <> → <b className="mono">{addDays(f.date || today(), parseInt(f.nextDays))}</b></> : " (숫자만 입력)"}
              </span>
            </div>
            <div className="chiprow">
              {[40, 90, 100, 120].map((d) => (
                <button key={d} className="chipbtn" onClick={() => setF((p) => ({ ...p, nextDays: String(d), nextDate: addDays(p.date || today(), d) }))}>+{d}일</button>
              ))}
            </div>
          </F>
          <F label="공통 메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} placeholder="유충별 무게는 저장 후 각각 입력하세요" /></F>

          <div className="sect" style={{ display: "flex", alignItems: "center" }}>
            적용 대상 {picked.size}/{targets.length}
            <button className="btn tiny" style={{ marginLeft: "auto" }} onClick={() => setPicked(allOn ? new Set() : new Set(targets.map((i) => i.id)))}>
              {allOn ? "전체 해제" : "전체 선택"}
            </button>
          </div>
          <div className="pick-grid">
            {targets.map((i) => (
              <button key={i.id} className={"pick-chip" + (picked.has(i.id) ? " on" : "")} onClick={() => toggle(i.id)}>
                {picked.has(i.id) ? "✓ " : ""}{i.code}
              </button>
            ))}
          </div>
          <div className="hint">무게·두폭은 개체마다 다르니, 일괄 저장 후 각 유충에서 따로 입력하면 돼요.</div>
        </>
      )}
    </Modal>
  );
}

/* ════════════════════ 용화 폼 ════════════════════ */
function PupationForm({ initial, onSave, onClose, onCancelRecord }) {
  const [f, setF] = useState({ prepupaDate: "", pupaDate: "", pupaWeight: "", memo: "", ...(initial || {}) });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  return (
    <Modal title="용화 기록" onClose={onClose} onSave={() => onSave(f)}>
      <div className="row">
        <F label="전용일" half><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.prepupaDate || ""} onChange={(e) => set("prepupaDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("prepupaDate", "")}>지우기</button></div></F>
        <F label="용화일" half><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.pupaDate || ""} onChange={(e) => set("pupaDate", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("pupaDate", "")}>지우기</button></div></F>
      </div>
      <F label="번데기 무게 g — 환원율 기준값"><input className="in mono" inputMode="decimal" value={f.pupaWeight} onChange={(e) => set("pupaWeight", e.target.value)} /></F>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} placeholder="원더링 여부 등" /></F>
      {initial && onCancelRecord && (
        <div style={{marginTop:20,paddingTop:14,borderTop:"1px dashed var(--line)"}}>
          <div className="hint">날짜만 지우려면 위의 지우기 버튼을 사용하세요. 기록 취소는 용화 데이터 전체를 삭제하고 유충 단계로 복원합니다. 우화 기록이 있으면 먼저 우화 기록을 취소해야 합니다.</div>
          <ConfirmBtn className="btn danger sm mt" label="용화 기록 취소 · 유충으로 복원" onConfirm={onCancelRecord}/>
        </div>
      )}
    </Modal>
  );
}

/* ════════════════════ 우화 폼 ════════════════════ */
function EclosionForm({ initial, species, onSave, onClose, onCancelRecord }) {
  const [f, setF] = useState({ date: "", totalLength: "", jawLength: "", jawWidth: "", jawThick: "", headWidth: "", thoraxWidth: "", abdomenLength: "", defect: false, memo: "", ...(initial || {}) });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const sp = species || "";
  const isGeuktae = sp.includes("극태");
  const isDanchi = sp.includes("단치");
  /* 극태면 악폭·악후 자동 표시. 아니어도 사용자가 펼칠 수 있게 */
  const [showJaw, setShowJaw] = useState(isGeuktae || !!(initial && (initial.jawWidth || initial.jawThick)));
  return (
    <Modal title="우화 기록" onClose={onClose} onSave={() => onSave(f)}>
      <F label="우화일"><div className="row" style={{gap:6,alignItems:"center"}}><input type="date" className="in" style={{flex:1,minWidth:0}} value={f.date || ""} onChange={(e) => set("date", e.target.value || "")} /><button type="button" className="btn tiny" onClick={() => set("date", "")}>지우기</button></div></F>
      <div className="row">
        <F label="총장(체장) mm" half><input className="in mono" inputMode="decimal" value={f.totalLength} onChange={(e) => set("totalLength", e.target.value)} /></F>
        <F label="턱 길이 mm" half><input className="in mono" inputMode="decimal" value={f.jawLength} onChange={(e) => set("jawLength", e.target.value)} /></F>
      </div>
      {num(f.totalLength) && num(f.jawLength) && (
        <div className="hint" style={{ marginTop: -4 }}>
          턱 비율 <b>{n1(num(f.jawLength) / num(f.totalLength) * 100)}%</b> (턱÷체장){isDanchi ? " · 단치 평가" : ""}
        </div>
      )}
      {showJaw ? (
        <>
          {isGeuktae && <div className="hint" style={{ marginTop: 2, marginBottom: 8, color: "#937640" }}>극태 종 — 악폭·악후를 기록하세요</div>}
          <div className="row">
            <F label="악폭 mm" half><input className="in mono" inputMode="decimal" value={f.jawWidth} onChange={(e) => set("jawWidth", e.target.value)} /></F>
            <F label="악후 mm" half><input className="in mono" inputMode="decimal" value={f.jawThick} onChange={(e) => set("jawThick", e.target.value)} /></F>
          </div>
        </>
      ) : (
        <button className="btn tiny" style={{ marginBottom: 13 }} onClick={() => setShowJaw(true)}>+ 악폭·악후 입력</button>
      )}
      <div className="row">
        <F label="두폭 mm" half><input className="in mono" inputMode="decimal" value={f.headWidth} onChange={(e) => set("headWidth", e.target.value)} /></F>
        <F label="흉폭 mm" half><input className="in mono" inputMode="decimal" value={f.thoraxWidth} onChange={(e) => set("thoraxWidth", e.target.value)} /></F>
      </div>
      <F label="배 길이 mm"><input className="in mono" inputMode="decimal" value={f.abdomenLength} onChange={(e) => set("abdomenLength", e.target.value)} /></F>
      <F label="우화부전">
        <button className={"toggle" + (f.defect ? " on" : "")} onClick={() => set("defect", !f.defect)}>
          {f.defect ? "있음" : "없음"}
        </button>
      </F>
      <F label="메모"><textarea className="in ta" value={f.memo} onChange={(e) => set("memo", e.target.value)} /></F>
      {initial && onCancelRecord && (
        <div style={{marginTop:20,paddingTop:14,borderTop:"1px dashed var(--line)"}}>
          <div className="hint">날짜만 지우려면 위의 지우기 버튼을 사용하세요. 기록 취소는 우화일·체장·측정값을 포함한 우화 기록 전체를 삭제하고, 용화 기록이 있으면 용화 단계로 돌아갑니다.</div>
          <ConfirmBtn className="btn danger sm mt" label="우화 기록 취소 · 이전 단계로 복원" onConfirm={onCancelRecord}/>
        </div>
      )}
    </Modal>
  );
}

/* ════════════════════ 엑셀 내보내기 ════════════════════ */
/* 라인당 1개 시트: KML 스타일 유충 사육표. 앱의 가져오기 양식과는 별도인 읽기용 내보내기. */
async function exportXLSX(data) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "BeetleLog";
  wb.created = new Date();
  const parents = new Map((data.parents || []).map(p => [p.id, p]));
  const lines = Array.isArray(data.lines) ? data.lines : [];
  const individuals = Array.isArray(data.individuals) ? data.individuals : [];
  const usedNames = new Set();
  const safeName = raw => {
    const base = (String(raw || "미지정").replace(/[\\/?*\[\]:]/g, "_").trim() || "미지정").slice(0, 31);
    let name = base, n = 2;
    while (usedNames.has(name.toLowerCase())) {
      const suffix = "_" + n++;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    usedNames.add(name.toLowerCase());
    return name;
  };
  const text = v => v == null ? "" : String(v);
  const numeric = v => {
    if (v == null || v === "") return null;
    const n = Number(String(v).replace(/(?:mm|g|cc)\s*$/i, "").trim());
    return Number.isFinite(n) ? n : null;
  };
  const parentLabel = p => {
    if (!p) return "—";
    const size = numeric(p.totalLength);
    return [p.code || "", size == null ? "" : size + "mm"].filter(Boolean).join(" · ") || "—";
  };
  const palette = { navy:"243B50", pale:"EEF4F6", teal:"3B6B70", white:"FFFFFF", border:"CCD6D9", muted:"586875" };
  const border = { style:"thin", color:{argb:"FF"+palette.border} };
  const writeCell = (ws, row, col, value, kind) => {
    const cell = ws.getCell(row, col);
    cell.value = value == null ? "" : value;
    cell.alignment = { horizontal:kind==="weight"?"right":"center", vertical:"middle", wrapText:true, indent:kind==="weight"?1:0 };
    cell.border = {top:border,bottom:border,left:border,right:border};
    if (kind==="weight" && typeof value==="number") cell.numFmt = "0.##";
    return cell;
  };
  const lineGroups = lines.map(line => ({line, members:individuals.filter(ind => ind.lineId === line.id)}));
  // Unknown/missing line references are preserved instead of silently omitted.
  const assigned = new Set(lines.map(l => l.id));
  const orphans = individuals.filter(ind => !assigned.has(ind.lineId));
  if (orphans.length) lineGroups.push({line:{code:"미분류",species:"",origin:"",gen:""},members:orphans});
  if (!lineGroups.length) lineGroups.push({line:{code:"라인 없음"},members:[]});
  for (const {line, members} of lineGroups) {
    const numberOfBottles = Math.max(1, ...members.map(ind => (ind.bottleRecords || []).length));
    const cols = 4 + numberOfBottles * 4 + 5;
    const last = cols;
    const ws = wb.addWorksheet(safeName(line.code), {
      views:[{state:"frozen",xSplit:4,ySplit:9}],
      pageSetup:{orientation:"landscape",fitToPage:true,fitToWidth:1,fitToHeight:0}
    });
    ws.properties.defaultRowHeight = 23;
    ws.mergeCells(1,1,1,last);
    const title = ws.getCell(1,1);
    title.value = text(line.code || "미분류") + "  |  라인별 유충 사육기록";
    title.font = {name:"맑은 고딕",size:16,bold:true,color:{argb:"FF"+palette.white}};
    title.fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FF"+palette.navy}};
    title.alignment = {horizontal:"center",vertical:"middle"};
    ws.getRow(1).height = 39;
    ws.mergeCells(3,1,3,last);
    ws.getCell(3,1).value = "BeetleLog · 라인별 사육 기록";
    ws.getCell(3,1).font = {name:"맑은 고딕",size:10,color:{argb:"FF"+palette.muted}};
    ws.getCell(3,1).alignment = {horizontal:"center",vertical:"middle"};
    ws.getRow(3).height = 25;
    // Hidden IDs enable safe round-trip editing without adding visible worksheets.
    ws.getCell(2,1).value = "BL_LINE_ID:" + (line.id || "");
    ws.getRow(2).hidden = true;

    const father = parents.get(line.fatherId), mother = parents.get(line.motherId);
    const info = [
      ["라인",line.code || "미분류","종",line.species || "","혈통 / 산지",[line.gen,line.origin].filter(Boolean).join(" · ")],
      ["부모 수컷",parentLabel(father),"부모 암컷",parentLabel(mother),"유충 수",members.length + "마리"]
    ];
    for (let i=0;i<2;i++) {
      const row=5+i;
      info[i].forEach((value,j)=>{
        const cell=writeCell(ws,row,j+1,value);
        if(j%2===0) {
          cell.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF"+palette.pale}};
          cell.font={bold:true,color:{argb:"FF"+palette.teal}};
        }
      });
      ws.getRow(row).height=27;
    }
    ws.getRow(7).height=12;
    const mainHeads = ["관리번호","성별","상태","두폭(mm)"];
    mainHeads.forEach((h,j)=>{ws.mergeCells(8,j+1,9,j+1);writeCell(ws,8,j+1,h);});
    for(let b=0;b<numberOfBottles;b++){
      const start=5+b*4;
      ws.mergeCells(8,start,8,start+3);
      writeCell(ws,8,start,(b+1)+"병 기록");
      ["투입일","먹이원","용량(cc)","무게(g)"].forEach((h,j)=>writeCell(ws,9,start+j,h));
    }
    const finalStart=5+numberOfBottles*4;
    ws.mergeCells(8,finalStart,8,last);
    writeCell(ws,8,finalStart,"최종 / 관리 상태");
    ["전용일","용화일","우화일","총장(mm)","비고"].forEach((h,j)=>writeCell(ws,9,finalStart+j,h));
    for(let row=8;row<=9;row++){
      ws.getRow(row).height=29;
      for(let col=1;col<=last;col++){
        const c=ws.getCell(row,col);
        c.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF"+(row===8?palette.navy:palette.teal)}};
        c.font={name:"맑은 고딕",bold:true,color:{argb:"FF"+palette.white},size:10};
        c.alignment={horizontal:"center",vertical:"middle",wrapText:true};
      }
    }
    const identityCol = last + 1, recordsCol = last + 2;
    ws.getColumn(identityCol).hidden = true;
    ws.getColumn(recordsCol).hidden = true;
    ws.getCell(9,identityCol).value = "__BL_INDIVIDUAL_ID";
    ws.getCell(9,recordsCol).value = "__BL_BOTTLE_IDS";
    for(let idx=0;idx<members.length;idx++){
      const ind=members[idx], recs=sortedRecs(ind), row=10+idx;
      const latestWithWidth=[...recs].reverse().find(r => numeric(r.headWidth)!=null);
      const width=numeric(latestWithWidth?.headWidth) ?? numeric(ind.eclosion?.headWidth);
      const sex=String(ind.sex||"");
      const shortSex=sex.includes("수")?"♂":sex.includes("암")?"♀":sex||"미구분";
      const basics=[ind.code||"",shortSex,ind.status||"",width];
      ws.getCell(row,identityCol).value = ind.id || "";
      ws.getCell(row,recordsCol).value = JSON.stringify(recs.map(r=>r.id || ""));
      basics.forEach((v,j)=>writeCell(ws,row,j+1,v));
      for(let b=0;b<numberOfBottles;b++){
        const r=recs[b]||{},start=5+b*4;
        writeCell(ws,row,start,r.date||"");
        writeCell(ws,row,start+1,r.feedBrand||r.feedType||"");
        writeCell(ws,row,start+2,numeric(r.bottleSize) ?? ccLabel(r.bottleSize || ""));
        writeCell(ws,row,start+3,numeric(r.weight), "weight");
      }
      const out=[ind.pupation?.prepupaDate||"",ind.pupation?.pupaDate||"",ind.eclosion?.date||"",numeric(ind.eclosion?.totalLength),ind.memo||""];
      out.forEach((v,j)=>writeCell(ws,row,finalStart+j,v));
      if(idx%2===1) for(let col=1;col<=last;col++) ws.getCell(row,col).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFF7FAFB"}};
      ws.getRow(row).height=27;
    }
    const colWidths=[18,9,11,13];
    for(let b=0;b<numberOfBottles;b++)colWidths.push(15,19,12,12);
    colWidths.push(15,15,15,13,32);
    colWidths.forEach((w,i)=>{ws.getColumn(i+1).width=w;});
    // Column groups have a merged first header row; avoid invalid table structures.
    ws.printOptions = {horizontalCentered:true};
    ws.pageSetup.printTitlesRow = "1:9";
  }
  const out = await wb.xlsx.writeBuffer();
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return deliverFile("BeetleLog_라인별_사육기록_"+today()+".xlsx",new Blob([out],{type:mime}),mime);
}


/* Import the exact grouped, per-line XLSX emitted by exportXLSX.
 * A2 and trailing hidden columns contain optional stable IDs. Existing v3 files without IDs are supported.
 * This parser is transactional in memory: validation errors leave the input data untouched.
 */
function parseLineXLSXWorkbook(workbook, current) {
  const rowsOf = name => XLSX.utils.sheet_to_json(workbook.Sheets[name], {header:1,defval:"",raw:true,blankrows:true});
  const str = v => v == null ? "" : String(v).trim();
  const blanks = v => str(v)==="" || str(v)==="—" || str(v)==="-";
  const days = v => {
    if (blanks(v)) return "";
    let result = "";
    if (v instanceof Date && !isNaN(v.getTime())) result = v.toISOString().slice(0,10);
    else if (typeof v === "number" || /^\d{5}(?:\.\d+)?$/.test(str(v))) {
      const n = Number(v);
      if (n < 20000 || n > 90000) throw Error("날짜 일련번호가 올바르지 않습니다: "+n);
      result = new Date(Date.UTC(1899,11,30)+Math.floor(n)*86400000).toISOString().slice(0,10);
    } else {
      const m = str(v).match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
      if (!m) throw Error("날짜는 YYYY-MM-DD 형식으로 입력해 주세요: "+str(v));
      result = m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
    }
    if (new Date(result+"T00:00:00Z").toISOString().slice(0,10)!==result) throw Error("유효하지 않은 날짜: "+result);
    return result;
  };
  const number = (v, field) => {
    if (blanks(v)) return "";
    const raw = str(v).replace(/,/g,"").replace(/\s*(mm|g|cc)$/i,"").trim();
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100000) throw Error(field+" 숫자가 올바르지 않습니다: "+str(v));
    return String(n);
  };
  const nonblank = v => !blanks(v);
  const update = (obj, field, value) => {
    if (value === "" || value == null) return;
    if (str(obj[field]) !== str(value)) obj[field] = value;
  };
  const groups = [];
  for (const name of workbook.SheetNames) {
    if (["성충","라인","유충","병갈이기록","사용법","목록"].includes(name)) continue;
    const rows = rowsOf(name);
    const a = rows[7] || [], b = rows[8] || [];
    if (str(a[0]) !== "관리번호" || str(a[1]) !== "성별" || str(a[2]) !== "상태" || str(a[3]) !== "두폭(mm)") continue;
    let count=0, cursor=4;
    while(str(b[cursor])==="투입일" && str(b[cursor+1])==="먹이원" && str(b[cursor+2])==="용량(cc)" && str(b[cursor+3])==="무게(g)") {
      count++;cursor+=4;
      if(count>60)throw Error(name+": 병 기록은 최대 60개까지 가져올 수 있어요.");
    }
    if (!count || ["전용일","용화일","우화일","총장(mm)","비고"].some((h,i)=>str(b[cursor+i])!==h)) {
      throw Error(name+": 병 기록이나 최종 기록의 열 제목을 확인해 주세요.");
    }
    groups.push({name,rows,count,final:cursor});
  }
  if (!groups.length) return null; // Old four-sheet workbook: use legacy parser.
  if (groups.length !== workbook.SheetNames.filter(n=>!["사용법","목록"].includes(n)).length) {
    throw Error("새 라인별 엑셀과 다른 형식의 시트가 섞여 있습니다.");
  }
  if(groups.length>200)throw Error("한 파일에 포함할 수 있는 라인은 최대 200개입니다.");
  const data = JSON.parse(JSON.stringify(current));
  data.lines = Array.isArray(data.lines)?data.lines:[];
  data.individuals = Array.isArray(data.individuals)?data.individuals:[];
  const report = {parentsNew:0,parentsUpd:0,linesNew:0,linesUpd:0,larvaeNew:0,larvaeUpd:0,bottleNew:0,bottleUpd:0,skipped:0};
  const usedLines=new Set(),usedIndividuals=new Set(),usedRecords=new Set();
  for(const {name,rows,count,final} of groups) {
    const rawLineId=str(rows[1]?.[0]).replace(/^BL_LINE_ID:/,"");
    const lineName=str(rows[4]?.[1]) || name;
    if (!lineName || lineName==="라인 없음") throw Error(name+": 라인명을 입력해 주세요.");
    let line = rawLineId ? data.lines.find(l=>l.id===rawLineId) : null;
    if(rawLineId && !line)throw Error(name+": 원본 라인을 찾을 수 없습니다. 다른 계정의 파일인지 확인해 주세요.");
    if(!line) {
      const matches=data.lines.filter(l=>l.code===lineName);
      if(matches.length>1)throw Error(name+": 라인명이 중복되어 대상을 찾을 수 없어요.");
      line=matches[0]||null;
    }
    if(line && usedLines.has(line.id)) throw Error(name+": 같은 라인이 다른 시트에도 있습니다.");
    const lineSpecies=str(rows[4]?.[3]);
    if(line) {
      if(lineName!==line.code && data.lines.some(l=>l!==line && l.code===lineName))throw Error(name+": 다른 라인과 이름이 중복돼요.");
      const before=JSON.stringify(line);
      update(line,"code",lineName);
      update(line,"species",lineSpecies);
      if(JSON.stringify(line)!==before)report.linesUpd++;
    } else {
      if(data.lines.some(l=>l.code===lineName))throw Error(name+": 중복 라인명입니다.");
      line={id:uid(),code:lineName,species:lineSpecies,gen:"",origin:"",fatherId:"",motherId:"",memo:""};
      data.lines.push(line);report.linesNew++;
    }
    usedLines.add(line.id);
    const idxId = (rows[8]||[]).findIndex(v=>str(v)==="__BL_INDIVIDUAL_ID");
    const idxRecords = (rows[8]||[]).findIndex(v=>str(v)==="__BL_BOTTLE_IDS");
    if((idxId>=0)!==(idxRecords>=0))throw Error(name+": 엑셀의 내부 연결 열이 손상되었습니다.");
    if(idxId>=0 && (idxId!==final+5||idxRecords!==final+6))throw Error(name+": 내부 연결 열 위치가 변경되었습니다.");
    if(rows.length>1510)throw Error(name+": 한 시트에는 1500개체까지 등록할 수 있습니다.");
    for(let rowNum=9;rowNum<rows.length;rowNum++){
      const row=rows[rowNum]||[],code=str(row[0]);
      if (!code) {
        if(row.slice(1,final+5).some(nonblank))throw Error(name+" "+(rowNum+1)+"행: 관리번호가 비어 있습니다.");
        continue;
      }
      if(code.length>100)throw Error(name+" "+(rowNum+1)+"행: 관리번호가 너무 깁니다.");
      const originalId=idxId>=0 ? str(row[idxId]) : "";
      let originalIds=[];
      if(idxRecords>=0 && nonblank(row[idxRecords])) {
        try {originalIds=JSON.parse(str(row[idxRecords]));}catch{throw Error(name+" "+(rowNum+1)+"행: 병 기록 연결 정보가 손상됐습니다.");}
        if(!Array.isArray(originalIds)||originalIds.length>60)throw Error(name+" "+(rowNum+1)+"행: 병 기록 ID 형식 오류");
      }
      let ind=originalId ? data.individuals.find(i=>i.id===originalId) : null;
      if(originalId && (!ind||ind.lineId!==line.id))throw Error(name+" "+(rowNum+1)+"행: 기존 개체 연결 정보가 맞지 않습니다.");
      if(!ind) {
        const match=data.individuals.filter(i=>i.lineId===line.id && i.code===code);
        if(match.length>1)throw Error(name+" "+code+": 중복 관리번호를 먼저 정리해 주세요.");
        ind=match[0]||null;
      }
      if(ind&&usedIndividuals.has(ind.id))throw Error(name+" "+code+": 파일 안에서 개체가 중복됐습니다.");
      if(ind&&code!==ind.code&&data.individuals.some(i=>i.lineId===line.id&&i!==ind&&i.code===code))throw Error(name+": 수정한 관리번호가 기존 개체와 중복됩니다.");
      const sex=str(row[1]),status=str(row[2]),width=number(row[3],"두폭");
      if(sex && !["♂","♀","수컷","암컷","미구분","수컷 ♂","암컷 ♀"].includes(sex))throw Error(name+" "+code+": 성별은 수컷·암컷·미구분 중 선택해 주세요.");
      if(status && !["유충","용화","우화","사망","분양"].includes(status))throw Error(name+" "+code+": 상태가 올바르지 않습니다.");
      const wasExisting=!!ind;
      const before=ind?JSON.stringify(ind):"";
      if(!ind) {
        ind={id:uid(),lineId:line.id,code,sex:"미구분",status:"유충",memo:"",bottleRecords:[],pupation:null,eclosion:null};
        data.individuals.push(ind);
      }
      update(ind,"code",code);
      if(sex)update(ind,"sex",sex.includes("♂")||sex==="수컷"?"수컷 ♂":sex.includes("♀")||sex==="암컷"?"암컷 ♀":"미구분");
      update(ind,"status",status);
      ind.bottleRecords=Array.isArray(ind.bottleRecords)?ind.bottleRecords:[];
      const originalRecs=[...ind.bottleRecords].sort((a,b)=>String(a?.date||"").localeCompare(String(b?.date||"")));
      let lastWithWidth = null;
      for(let b=0;b<count;b++){
        const start=4+4*b;
        const values=row.slice(start,start+4);
        if(!values.some(nonblank))continue; // Empty exported bottle group never removes records.
        const date=days(values[0]),feed=str(values[1]),capacity=number(values[2],"용량"),weight=number(values[3],"무게");
        const recordId=str(originalIds[b]);
        let rec=recordId?ind.bottleRecords.find(r=>r.id===recordId):null;
        if(recordId&&!rec)throw Error(name+" "+code+" "+(b+1)+"병: 기록 ID가 현재 데이터와 일치하지 않습니다.");
        if(!rec&&!recordId){
          rec = ind.bottleRecords.find(r=>r.date===date&&date);
          if(!rec&&!originalId)rec=originalRecs[b]||null; // Accept older v3 exports without IDs.
        }
        const isNew=!rec;
        if(isNew&&!date)throw Error(name+" "+code+" "+(b+1)+"병: 새 병 기록에는 투입일이 필요합니다.");
        if(!rec) {
          if(ind.bottleRecords.some(r=>r.date===date))throw Error(name+" "+code+": 같은 날짜의 병 기록이 중복됩니다.");
          rec={id:uid(),date,instar:"",weight:"",headWidth:"",feedType:"균사",feedBrand:"",bottleSize:"",pudding:false,nextDate:"",flags:[],memo:""};
          ind.bottleRecords.push(rec);
        }
        if(usedRecords.has(rec.id))throw Error(name+" "+code+": 동일 병 기록이 중복 입력됐습니다.");
        usedRecords.add(rec.id);
        const recBefore=isNew?"":JSON.stringify(rec);
        update(rec,"date",date);
        update(rec,"feedBrand",feed);
        update(rec,"bottleSize",capacity);
        update(rec,"weight",weight);
        if(JSON.stringify(rec)!==recBefore) {
          if(isNew)report.bottleNew++;else report.bottleUpd++;
        }
        lastWithWidth=rec;
      }
      if(width) {
        const previouslyMeasured=[...originalRecs].reverse().find(r=>nonblank(r.headWidth));
        // An unedited export must round-trip without moving head width to a newer bottle record.
        const widthChanged = str(previouslyMeasured?.headWidth ?? ind.eclosion?.headWidth)!==str(width);
        if(!widthChanged) { /* preserve the original measurement position */ }
        else if(lastWithWidth)update(lastWithWidth,"headWidth",width);
        else if(ind.bottleRecords.length) {
          const last=[...ind.bottleRecords].sort((a,b)=>String(a.date||"").localeCompare(String(b.date||""))).at(-1);
          if(last)update(last,"headWidth",width);
        } else throw Error(name+" "+code+": 두폭을 입력하려면 병 기록이 1건 이상 필요합니다.");
      }
      const prepupa=days(row[final]),pupa=days(row[final+1]),emerge=days(row[final+2]),length=number(row[final+3],"총장"),memo=str(row[final+4]);
      if(prepupa||pupa){
        ind.pupation=ind.pupation||{};
        update(ind.pupation,"prepupaDate",prepupa);
        update(ind.pupation,"pupaDate",pupa);
      }
      if(emerge||length) {
        ind.eclosion=ind.eclosion||{};
        update(ind.eclosion,"date",emerge);
        update(ind.eclosion,"totalLength",length);
      }
      update(ind,"memo",memo);
      if(wasExisting) {
        // Updating head width on existing records also counts as a modified larva.
        if(JSON.stringify(ind)!==before) report.larvaeUpd++;
      } else report.larvaeNew++;
      usedIndividuals.add(ind.id);
    }
  }
  return {next:data,report,format:"line"};
}

/* ════════════════════ 엑셀 가져오기 양식 다운로드 ════════════════════ */
async function downloadTemplate() {
  /* 드롭다운 목록 준비 */
  const speciesOpts = SPECIES;
  const sexParent = ["수컷", "암컷"];
  const sexLarva = ["수컷", "암컷", "미구분"];
  const statusOpts = ["유충", "용화", "우화", "사망", "분양"];
  const instarOpts = INSTARS;
  const feedTypeOpts = FEED_TYPES;
  const bottleOpts = BOTTLES;
  /* 균사+톱밥 브랜드를 "샵 제품" 형태로 합치기 */
  const brandOpts = [];
  Object.keys(FEED_PRODUCTS || {}).forEach((cat) => {
    (FEED_PRODUCTS[cat] || []).forEach((g) => {
      (g.items || []).forEach((it) => brandOpts.push(`${g.shop} ${it}`));
    });
  });
  /* 엑셀 드롭다운은 목록 문자열이 255자를 넘으면 깨지므로, 숨김 시트에 목록을 넣고 범위로 참조 */
  const wb = new ExcelJS.Workbook();

  /* 숨김 시트: 드롭다운 원본 목록 */
  const listSheet = wb.addWorksheet("목록");
  const lists = {
    종: speciesOpts, 성별P: sexParent, 성별L: sexLarva, 상태: statusOpts,
    령: instarOpts, 먹이종류: feedTypeOpts, 병용량: bottleOpts, 브랜드: brandOpts,
    누대수: GENS, 생존: ["생존", "사망"],
  };
  const colNames = Object.keys(lists);
  colNames.forEach((name, ci) => {
    const colLetter = String.fromCharCode(65 + ci); /* A, B, C... */
    listSheet.getCell(`${colLetter}1`).value = name;
    lists[name].forEach((v, ri) => { listSheet.getCell(`${colLetter}${ri + 2}`).value = v; });
  });
  const rangeOf = (name) => {
    const ci = colNames.indexOf(name);
    const colLetter = String.fromCharCode(65 + ci);
    return `목록!$${colLetter}$2:$${colLetter}$${lists[name].length + 1}`;
  };
  listSheet.state = "veryHidden"; /* 사용자에게 안 보이게 */

  /* 드롭다운을 특정 열에 N행까지 적용하는 헬퍼 */
  const ROWS = 200;
  const applyDV = (ws, colLetter, listName) => {
    for (let r = 2; r <= ROWS; r++) {
      ws.getCell(`${colLetter}${r}`).dataValidation = {
        type: "list", allowBlank: true, formulae: [rangeOf(listName)],
      };
    }
  };

  /* 헤더만 채우고 시트 만들기 */
  const makeSheet = (name, headers) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(headers);
    ws.getRow(1).font = { bold: true };
    headers.forEach((h, i) => { ws.getColumn(i + 1).width = Math.max(12, Math.min(22, h.length + 4)); });
    return ws;
  };
  const colL = (i) => String.fromCharCode(65 + i); /* 0→A */
  /* 헤더 이름 → 값 매핑으로 예시행 생성 (열 개수 자동 정렬) */
  const rowFor = (headers, obj) => headers.map((h) => (obj[h] !== undefined ? obj[h] : ""));

  /* 사용법 */
  const guide = wb.addWorksheet("사용법");
  [
    ["이 파일의 각 시트(성충/라인/유충/병갈이기록)를 채운 뒤, 앱 ⚙️설정 → '엑셀 불러오기'로 올리세요."],
    ["색 있는 칸(종·성별·상태·령·먹이종류·브랜드·병용량)은 셀을 누르면 ▼ 목록에서 고를 수 있어요. (PC 엑셀 권장)"],
    ["라인의 '부/모 관리번호'는 성충 시트의 관리번호와 같아야 연결됩니다."],
    ["유충의 '소속 라인명'은 라인 시트의 라인명과 같아야 연결됩니다."],
    ["병갈이기록: 한 유충이 여러 번 병갈이했으면 줄을 여러 개 적으세요(관리번호+소속라인으로 찾음)."],
    ["같은 항목은 최신 정보로 갱신됩니다. 병갈이는 같은 날짜면 건너뜁니다."],
    ["날짜는 2026-03-15 형식으로 적어주세요."],
    ["누대수: 와일드는 WD. 라인 누대수는 앱에서 부·모를 고르면 자동 계산되니 비워둬도 됩니다."],
    ["병갈이 '특이사항'은 거식, 원더링, 조기용화, 전용 중에서 쉼표로 구분해 적어주세요."],
  ].forEach((r) => guide.addRow(r));
  guide.getColumn(1).width = 80;

  /* 성충 */
  const pHeaders = ["관리번호", "성별(수컷/암컷)", "종", "혈통", "누대수", "산지", "총장(mm)", "턱길이(mm)", "악폭(mm)", "악후(mm)", "두폭(mm)", "흉폭(mm)", "우화일(YYYY-MM-DD)", "입수처", "상태(생존/사망)", "메모"];
  const pWs = makeSheet("성충", pHeaders);
  pWs.addRow(rowFor(pHeaders, { "관리번호": "P-01", "성별(수컷/암컷)": "수컷", "종": "왕사슴벌레(극태)", "누대수": "WD", "총장(mm)": 85.5, "입수처": "샵명", "상태(생존/사망)": "생존" }));
  pWs.addRow(rowFor(pHeaders, { "관리번호": "P-02", "성별(수컷/암컷)": "암컷", "종": "왕사슴벌레(극태)", "누대수": "WD", "총장(mm)": 52.0, "상태(생존/사망)": "생존" }));
  applyDV(pWs, colL(pHeaders.indexOf("성별(수컷/암컷)")), "성별P");
  applyDV(pWs, colL(pHeaders.indexOf("종")), "종");
  applyDV(pWs, colL(pHeaders.indexOf("누대수")), "누대수");
  applyDV(pWs, colL(pHeaders.indexOf("상태(생존/사망)")), "생존");

  /* 라인 */
  const lHeaders = ["라인명", "부 관리번호", "모 관리번호", "종", "누대수", "산지", "페어링일(YYYY-MM-DD)", "산란셋팅일(YYYY-MM-DD)", "산란해체일(YYYY-MM-DD)", "메모"];
  const lWs = makeSheet("라인", lHeaders);
  lWs.addRow(rowFor(lHeaders, { "라인명": "26-A", "부 관리번호": "P-01", "모 관리번호": "P-02", "종": "왕사슴벌레(극태)", "누대수": "WF1" }));
  applyDV(lWs, colL(lHeaders.indexOf("종")), "종");
  applyDV(lWs, colL(lHeaders.indexOf("누대수")), "누대수");

  /* 유충 */
  const gHeaders = ["관리번호", "소속 라인명", "성별(수컷/암컷/미구분)", "상태(유충/용화/우화/사망/분양)", "메모",
    "전용일(YYYY-MM-DD)", "용화일(YYYY-MM-DD)", "번데기무게(g)",
    "우화일(YYYY-MM-DD)", "성충총장(mm)", "턱길이(mm)", "악폭(mm)", "악후(mm)", "두폭(mm)", "흉폭(mm)", "배길이(mm)", "우화부전(O/X)"];
  const gWs = makeSheet("유충", gHeaders);
  gWs.addRow(rowFor(gHeaders, { "관리번호": "A-01", "소속 라인명": "26-A", "성별(수컷/암컷/미구분)": "미구분", "상태(유충/용화/우화/사망/분양)": "유충" }));
  gWs.addRow(rowFor(gHeaders, { "관리번호": "A-02", "소속 라인명": "26-A", "성별(수컷/암컷/미구분)": "미구분", "상태(유충/용화/우화/사망/분양)": "유충" }));
  applyDV(gWs, colL(gHeaders.indexOf("성별(수컷/암컷/미구분)")), "성별L");
  applyDV(gWs, colL(gHeaders.indexOf("상태(유충/용화/우화/사망/분양)")), "상태");

  /* 병갈이기록 */
  const bHeaders = ["관리번호", "소속 라인명", "병갈이날짜(YYYY-MM-DD)", "령", "유충무게(g)", "두폭(mm)", "먹이종류(균사/발효톱밥)", "브랜드", "병용량(cc)", "푸딩컵(O/X)", "다음예정일(YYYY-MM-DD)", "특이사항(쉼표로 구분)", "메모"];
  const bWs = makeSheet("병갈이기록", bHeaders);
  bWs.addRow(rowFor(bHeaders, { "관리번호": "A-01", "소속 라인명": "26-A", "병갈이날짜(YYYY-MM-DD)": "2026-03-15", "령": "3령 초기", "유충무게(g)": 18.5, "먹이종류(균사/발효톱밥)": "균사", "브랜드": "뿔샵 오오히라", "병용량(cc)": "1400" }));
  bWs.addRow(rowFor(bHeaders, { "관리번호": "A-01", "소속 라인명": "26-A", "병갈이날짜(YYYY-MM-DD)": "2026-05-20", "령": "3령 중기", "유충무게(g)": 28.0, "먹이종류(균사/발효톱밥)": "균사", "브랜드": "뿔샵 오오히라", "병용량(cc)": "2000", "특이사항(쉼표로 구분)": "거식" }));
  applyDV(bWs, colL(bHeaders.indexOf("령")), "령");
  applyDV(bWs, colL(bHeaders.indexOf("먹이종류(균사/발효톱밥)")), "먹이종류");
  applyDV(bWs, colL(bHeaders.indexOf("브랜드")), "브랜드");
  applyDV(bWs, colL(bHeaders.indexOf("병용량(cc)")), "병용량");

  const buf = await wb.xlsx.writeBuffer();
  const xmime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return deliverFile(`사육기록_양식.xlsx`, new Blob([buf], { type: xmime }), xmime);
}

/* 엑셀 파일 → 데이터 객체로 파싱 (성충/라인/유충 추가) */
function parseImportXLSX(arrayBuffer, data) {
  const wb = XLSX.read(arrayBuffer, { type: "array", cellDates: true });
  const lineFormat = parseLineXLSXWorkbook(wb, data);
  if (lineFormat) return lineFormat;
  const sheet = (name) => { const ws = wb.Sheets[name]; return ws ? XLSX.utils.sheet_to_json(ws, { defval: "" }) : []; };
  const str = (v) => String(v == null ? "" : v).trim();
  /* 엑셀은 날짜를 숫자(일련번호)로 저장하므로 YYYY-MM-DD로 변환.
     Date 객체 · 45860 같은 숫자 · 2025.07.22 / 2025/7/2 표기까지 모두 처리 */
  const dstr = (v) => {
    if (v == null || v === "") return "";
    const pad2 = (n) => String(n).padStart(2, "0");
    const fromDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    if (v instanceof Date && !isNaN(v)) return fromDate(v);
    const s = String(v).trim();
    /* 엑셀 일련번호(1900 체계)는 20000~60000 범위(1954~2064)일 때만 날짜로 간주.
       "2025"처럼 연도만 적은 값을 엉뚱한 날짜로 바꾸지 않도록 함 */
    if (/^\d+(\.\d+)?$/.test(s)) {
      const n = parseFloat(s);
      if (n >= 20000 && n <= 60000) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
        if (!isNaN(d)) return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
      }
      return s;
    }
    const m = s.match(/^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})/);
    if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
    return s;
  };
  const sexNorm = (v) => { const s = str(v); if (s.includes("수")) return "수컷 ♂"; if (s.includes("암")) return "암컷 ♀"; return "미구분"; };
  /* 엑셀 칸이 비어있으면 기존 값 유지, 값이 있으면 새 값으로 (빈칸이 기존 데이터를 지우지 않게) */
  const keep = (newV, oldV) => { const s = str(newV); return s !== "" ? s : (oldV || ""); };
  const keepD = (newV, oldV) => { const s = dstr(newV); return s !== "" ? s : (oldV || ""); };

  let parents = [...data.parents];
  let lines = [...data.lines];
  let individuals = [...data.individuals];
  const report = { parentsNew: 0, parentsUpd: 0, linesNew: 0, linesUpd: 0, larvaeNew: 0, larvaeUpd: 0, skipped: 0 };

  /* 1) 성충 — 종+관리번호가 같으면 덮어쓰기, 없으면 추가 */
  const findParent = (code, species) => parents.find((p) => p.code === code && (p.species || "") === species);
  sheet("성충").forEach((row) => {
    const code = str(row["관리번호"]);
    if (!code) return;
    const species = str(row["종"]);
    const existing = findParent(code, species);
    if (existing) {
      Object.assign(existing, {
        sex: keep(row["성별(수컷/암컷)"], existing.sex) || sexNorm(row["성별(수컷/암컷)"]),
        line: keep(row["혈통"], existing.line), gen: keep(row["누대수"], existing.gen), origin: keep(row["산지"], existing.origin),
        totalLength: keep(row["총장(mm)"], existing.totalLength), jawLength: keep(row["턱길이(mm)"], existing.jawLength),
        jawWidth: keep(row["악폭(mm)"], existing.jawWidth), jawThick: keep(row["악후(mm)"], existing.jawThick),
        headWidth: keep(row["두폭(mm)"], existing.headWidth),
        thoraxWidth: keep(row["흉폭(mm)"], existing.thoraxWidth), eclosionDate: keepD(row["우화일(YYYY-MM-DD)"], existing.eclosionDate),
        status: str(row["상태(생존/사망)"]) === "사망" ? "사망" : str(row["상태(생존/사망)"]) === "생존" ? "생존" : existing.status,
        source: keep(row["입수처"], existing.source), memo: keep(row["메모"], existing.memo),
      });
      if (str(row["성별(수컷/암컷)"])) existing.sex = sexNorm(row["성별(수컷/암컷)"]);
      report.parentsUpd++;
    } else {
      parents.push({
        id: uid(), code, sex: sexNorm(row["성별(수컷/암컷)"]), species,
        line: str(row["혈통"]), gen: str(row["누대수"]), origin: str(row["산지"]),
        totalLength: str(row["총장(mm)"]), jawLength: str(row["턱길이(mm)"]),
        jawWidth: str(row["악폭(mm)"]), jawThick: str(row["악후(mm)"]), headWidth: str(row["두폭(mm)"]), thoraxWidth: str(row["흉폭(mm)"]),
        eclosionDate: dstr(row["우화일(YYYY-MM-DD)"]), source: str(row["입수처"]), memo: str(row["메모"]),
        status: str(row["상태(생존/사망)"]) === "사망" ? "사망" : "생존", photo: "", growthRecords: [],
      });
      report.parentsNew++;
    }
  });
  /* 부/모 연결용: 관리번호 → id (덮어쓰기 후 최신 상태로) */
  const codeToParentId = {};
  parents.forEach((p) => { codeToParentId[p.code] = p.id; });

  /* 2) 라인 — 라인명+종이 같으면 덮어쓰기, 없으면 추가 */
  const findLine = (code, species) => lines.find((l) => l.code === code && (l.species || "") === species);
  sheet("라인").forEach((row) => {
    const code = str(row["라인명"]);
    if (!code) return;
    const species = str(row["종"]);
    const fid = codeToParentId[str(row["부 관리번호"])] || "";
    const mid = codeToParentId[str(row["모 관리번호"])] || "";
    const existing = findLine(code, species);
    if (existing) {
      Object.assign(existing, {
        fatherId: fid || existing.fatherId, motherId: mid || existing.motherId,
        gen: keep(row["누대수"], existing.gen), origin: keep(row["산지"], existing.origin),
        setDate: keepD(row["산란셋팅일(YYYY-MM-DD)"], existing.setDate), breakdownDate: keepD(row["산란해체일(YYYY-MM-DD)"], existing.breakdownDate),
        pairDate: keepD(row["페어링일(YYYY-MM-DD)"], existing.pairDate), memo: keep(row["메모"], existing.memo),
      });
      report.linesUpd++;
    } else {
      lines.push({
        id: uid(), code, fatherId: fid, motherId: mid, species, gen: str(row["누대수"]), origin: str(row["산지"]),
        setDate: dstr(row["산란셋팅일(YYYY-MM-DD)"]), breakdownDate: dstr(row["산란해체일(YYYY-MM-DD)"]),
        pairDate: dstr(row["페어링일(YYYY-MM-DD)"]), memo: str(row["메모"]),
      });
      report.linesNew++;
    }
  });
  const codeToLineId = {};
  lines.forEach((l) => { codeToLineId[l.code] = l.id; });

  /* 3) 유충 — 관리번호+소속라인이 같으면 덮어쓰기(병갈이 기록은 보존), 없으면 추가 */
  const VALID_STATUS = ["유충", "용화", "우화", "사망", "분양"];
  /* 용화/우화 정보를 행에서 뽑아오기 (값 있는 것만) */
  const readPupation = (row, old) => {
    const pre = dstr(row["전용일(YYYY-MM-DD)"]), pup = dstr(row["용화일(YYYY-MM-DD)"]), pw = str(row["번데기무게(g)"]);
    if (!pre && !pup && !pw) return old || null;
    return { prepupaDate: pre || (old && old.prepupaDate) || "", pupaDate: pup || (old && old.pupaDate) || "", pupaWeight: pw || (old && old.pupaWeight) || "", memo: (old && old.memo) || "" };
  };
  const readEclosion = (row, old) => {
    const d = dstr(row["우화일(YYYY-MM-DD)"]), tl = str(row["성충총장(mm)"]);
    const jl = str(row["턱길이(mm)"]), jw = str(row["악폭(mm)"]), jt = str(row["악후(mm)"]);
    const hw = str(row["두폭(mm)"]), tw = str(row["흉폭(mm)"]), ab = str(row["배길이(mm)"]), df = str(row["우화부전(O/X)"]);
    if (!d && !tl && !jl && !jw && !jt && !hw && !tw && !ab) return old || null;
    return {
      date: d || (old && old.date) || "", totalLength: tl || (old && old.totalLength) || "",
      jawLength: jl || (old && old.jawLength) || "", jawWidth: jw || (old && old.jawWidth) || "", jawThick: jt || (old && old.jawThick) || "",
      headWidth: hw || (old && old.headWidth) || "", thoraxWidth: tw || (old && old.thoraxWidth) || "", abdomenLength: ab || (old && old.abdomenLength) || "",
      defect: df ? /O/i.test(df) : (old ? old.defect : false), memo: (old && old.memo) || "",
    };
  };
  sheet("유충").forEach((row) => {
    const code = str(row["관리번호"]);
    const lineCode = str(row["소속 라인명"]);
    if (!code) return;
    const lineId = codeToLineId[lineCode];
    if (!lineId) { report.skipped++; return; } /* 라인 못 찾으면 건너뜀 */
    const st = str(row["상태(유충/용화/우화/사망/분양)"]);
    const existing = individuals.find((i) => i.lineId === lineId && i.code === code);
    if (existing) {
      if (str(row["성별(수컷/암컷/미구분)"])) existing.sex = sexNorm(row["성별(수컷/암컷/미구분)"]);
      existing.memo = keep(row["메모"], existing.memo);
      if (VALID_STATUS.includes(st)) existing.status = st;
      existing.pupation = readPupation(row, existing.pupation);
      existing.eclosion = readEclosion(row, existing.eclosion);
      /* bottleRecords 는 병갈이기록 시트에서 따로 처리 */
      report.larvaeUpd++;
    } else {
      individuals.push({
        id: uid(), code, lineId, sex: sexNorm(row["성별(수컷/암컷/미구분)"]),
        status: VALID_STATUS.includes(st) ? st : "유충", memo: str(row["메모"]),
        bottleRecords: [], pupation: readPupation(row, null), eclosion: readEclosion(row, null),
      });
      report.larvaeNew++;
    }
  });

  /* 4) 병갈이기록 — 관리번호+소속라인으로 유충 찾아서, 없는 날짜만 추가 */
  report.bottleNew = 0;
  sheet("병갈이기록").forEach((row) => {
    const code = str(row["관리번호"]);
    const lineCode = str(row["소속 라인명"]);
    const date = dstr(row["병갈이날짜(YYYY-MM-DD)"]);
    if (!code || !date) return;
    const lineId = codeToLineId[lineCode];
    if (!lineId) { report.skipped++; return; }
    const ind = individuals.find((i) => i.lineId === lineId && i.code === code);
    if (!ind) { report.skipped++; return; }
    if (!Array.isArray(ind.bottleRecords)) ind.bottleRecords = [];
    if (ind.bottleRecords.some((r) => r.date === date)) return; /* 같은 날짜 이미 있으면 건너뜀 */
    ind.bottleRecords.push({
      id: uid(), date, instar: str(row["령"]), weight: str(row["유충무게(g)"]), headWidth: str(row["두폭(mm)"]),
      feedType: str(row["먹이종류(균사/발효톱밥)"]) || "균사", feedBrand: str(row["브랜드"]),
      bottleSize: str(row["병용량(cc)"]), pudding: /^O$/i.test(str(row["푸딩컵(O/X)"])), nextDate: dstr(row["다음예정일(YYYY-MM-DD)"]), memo: str(row["메모"]),
      flags: str(row["특이사항(쉼표로 구분)"]).split(/[,·]/).map((x) => x.trim()).filter((x) => FLAGS.includes(x)),
    });
    report.bottleNew++;
  });

  return { next: { ...data, parents, lines, individuals }, report };
}

/* ════════════════════ 일정 수집 ════════════════════ */
function collectEvents(data) {
  const ev = {}; /* iso -> [{type, label, sub, lineId, indId}] */
  const push = (iso, e) => { if (!iso) return; (ev[iso] = ev[iso] || []).push(e); };
  const lineById = Object.fromEntries(data.lines.map((l) => [l.id, l]));
  data.individuals.forEach((ind) => {
    if (ind.status !== "유충") return;
    const recs = [...(ind.bottleRecords || [])].sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = recs[recs.length - 1];
    if (last && last.nextDate) {
      const L = lineById[ind.lineId] || {};
      push(last.nextDate, { type: "bottle", label: `${ind.code} 교체`, sub: [L.code, L.species].filter(Boolean).join(" · "), lineId: ind.lineId, indId: ind.id });
    }
  });
  data.lines.forEach((L) => {
    if (L.pairDate) push(L.pairDate, { type: "pair", label: `${L.code} 페어링`, sub: L.species || "", lineId: L.id });
    if (L.setDate) push(L.setDate, { type: "setting", label: `${L.code} 산란 셋팅`, sub: L.species || "", lineId: L.id });
    if (L.breakdownDate) push(L.breakdownDate, { type: "breakdown", label: `${L.code} 산란 해체`, sub: L.species || "", lineId: L.id });
    /* 해체일을 아직 안 적었으면 셋팅 +1달을 '예정'으로 표시 (기록은 비워둔 채) */
    else if (L.setDate) push(addDays(L.setDate, 30), { type: "breakdownPlan", label: `${L.code} 해체 예정`, sub: `셋팅 +1달 · ${L.species || ""}`.trim(), lineId: L.id });
  });
  /* 사용자가 직접 추가한 일정 */
  (data.customEvents || []).forEach((c) => {
    if (c.isTask) {
      push(c.doneDate || c.date, { type: c.doneDate ? "taskDone" : "taskDue", label: c.title,
        sub: c.doneDate ? "✓ 작업 완료" : "작업 예정 · " + taskCountdown(c.date), customId: c.id, isTask: true });
      return;
    }
    push(c.date, { type: "custom", label: c.title, sub: c.memo || "", customId: c.id });
    /* 알림일이 따로 있으면 그 날짜에도 표시 */
    if (c.remindDate && c.remindDate !== c.date) {
      push(c.remindDate, { type: "remind", label: c.remindTitle || `${c.title} 알림`, sub: c.remindMemo || "", customId: c.id });
    }
  });
  return ev;
}
const EV_COLOR = { taskDone: "#4E9971", taskDue: "#E5A136", pair: "#B0698F", setting: "#C2705F", bottle: "#A8884F", breakdown: "#6E8494", breakdownPlan: "#A9B5C0", custom: "#5A7A9A", remind: "#C2705F" };

/* ════════════════════ 월별 달력 ════════════════════ */
/* 할 일도 customEvents에 저장한다. date는 미완료 예정일에만 사용한다. */
function taskCountdown(date) {
  const n = dday(date);
  return n === 0 ? "D-Day" : n > 0 ? "D-" + n : "D+" + (-n);
}

function TaskList({ records, save, showDate }) {
  const [text, setText] = useState("");
  const [pendingId, setPendingId] = useState(null);
  const [planning, setPlanning] = useState(false);
  const [nextTitle, setNextTitle] = useState("");
  const [days, setDays] = useState("30");
  const tasks = records.filter(c => c.isTask);
  const pending = tasks.find(t => t.id === pendingId && t.doneDate);
  const due = pending && Number.isInteger(+days) && +days >= 1 && +days <= 3650
    ? addDays(pending.doneDate, +days) : "";
  const replace = task => save(records.map(c => c.id === task.id ? task : c));
  function add(e) {
    e.preventDefault();
    if (!text.trim()) return;
    save([{ id: uid(), isTask: true, title: text.trim() }, ...records]);
    setText("");
  }
  function toggle(t) {
    if (t.doneDate) {
      const child = tasks.find(c => c.parentId === t.id);
      if (child?.doneDate) return alert("다음 작업이 이미 완료됐어요. 다음 작업부터 완료를 취소해 주세요.");
      if (child && !confirm("연결된 ‘" + child.title + "’ 예정 일정도 함께 취소할까요?")) return;
      const { doneDate, plannedDate, ...open } = t;
      if (plannedDate) open.date = plannedDate;
      save(records.filter(c => c !== child).map(c => c.id === t.id ? open : c));
      return;
    }
    const { date, ...rest } = t;
    replace({ ...rest, doneDate: today(), ...(date ? { plannedDate: date } : {}) });
    setPendingId(t.id);
    setPlanning(false);
    setDays("30");
    const suggested = t.title.replace(/산란\s*(?:세팅|셋팅|세트\s*설치)/, "산란세트 해체");
    setNextTitle(suggested === t.title ? "" : suggested);
  }
  function finish(schedule) {
    if (schedule) {
      if (!due || !nextTitle.trim() || tasks.some(c => c.parentId === pending.id)) return;
      save([...records, { id: uid(), isTask: true, parentId: pending.id, date: due, title: nextTitle.trim() }]);
    }
    setPendingId(null);
    showDate(pending.doneDate);
  }
  function group(label, list) {
    if (!list.length) return null;
    return <div className="cal-sel">
      <div className="cal-sel-date">{label} <span className="cal-badge">{list.length}</span></div>
      {list.map(t => <div className="cal-item" key={t.id} style={{alignItems:"center"}}>
        <label style={{display:"flex", flex:1, minWidth:0, gap:10, alignItems:"center", cursor:"pointer"}}>
          <input type="checkbox" checked={!!t.doneDate} onChange={() => toggle(t)}
            style={{width:21,height:21,flex:"none",margin:0,accentColor:"var(--gold-d)"}} />
          <span style={{minWidth:0,overflowWrap:"anywhere"}}>
            <span className="cal-item-l" style={t.doneDate ? {textDecoration:"line-through",color:"var(--dim)"} : {}}>{t.title}</span>
            {t.doneDate && <span className="cal-item-s" style={{display:"block"}}>{shortDate(t.doneDate)} 완료</span>}
          </span>
        </label>
        {t.date && <button className="chipbtn" onClick={() => showDate(t.date)}
          style={{color:dday(t.date)<=0 ? "var(--red)" : "var(--gold-d)"}}>{shortDate(t.date)} · {taskCountdown(t.date)}</button>}
        {!t.doneDate && <button className="cal-del" onClick={() => {
          if (confirm("‘" + t.title + "’ 할 일을 삭제할까요?")) save(records.filter(c => c.id !== t.id));
        }}>삭제</button>}
      </div>)}
    </div>;
  }
  return <>
    <form onSubmit={add} style={{display:"flex",gap:8}}>
      <input className="in" style={{minWidth:0,flex:1,fontSize:16}} aria-label="새 할 일" placeholder="할 일을 입력하고 엔터" value={text}
        onChange={e => setText(e.target.value)} maxLength={150} enterKeyHint="done" />
      <button className="btn primary sm" style={{flex:"none"}}>추가</button>
    </form>
    <div className="hint">체크하면 오늘 날짜에 기록되고 다음 작업의 D-Day를 설정할 수 있어요.</div>
    {!tasks.some(t => !t.doneDate) && <div className="cal-empty">남은 할 일이 없어요</div>}
    {group("해야 할 일", tasks.filter(t => !t.date && !t.doneDate))}
    {group("D-Day 예정", tasks.filter(t => t.date).sort((a,b) => a.date.localeCompare(b.date)))}
    {group("완료한 일", tasks.filter(t => t.doneDate).sort((a,b) => b.doneDate.localeCompare(a.doneDate)))}
    {pending && <div className="overlay">
      <div className="modal" role="dialog" aria-modal="true" aria-label="다음 작업 설정">
        <div className="mbody">
          <div className="cal-sel-date">{planning ? "D-Day 설정" : "다음 작업을 예약할까요?"}</div>
          <div style={{overflowWrap:"anywhere"}}>{pending.title}</div>
          <div className="hint">✓ {pending.doneDate} 완료 기록 저장됨</div>
          {planning ? <form onSubmit={e => {e.preventDefault(); finish(true);}}>
            <label className="label">다음 작업
              <input className="in" required maxLength={150} placeholder="예) 산란세트 해체" value={nextTitle} onChange={e => setNextTitle(e.target.value)} />
            </label>
            <div className="chiprow">{[7,14,21,30].map(n =>
              <button type="button" key={n} className={"chipbtn" + (+days === n ? " on" : "")} onClick={() => setDays(String(n))}>{n}일 후</button>)}</div>
            <label className="label">완료일로부터 며칠 후인가요?
              <input className="in" type="number" inputMode="numeric" min="1" max="3650" required value={days} onChange={e => setDays(e.target.value)} />
            </label>
            <div className="hint" aria-live="polite">{due ? "예정일 · " + due + " (" + "일월화수목금토"[new Date(due+"T00:00:00").getDay()] + ")"
              : "1~3650 사이의 일수를 입력해 주세요."}</div>
            <div className="cal-add-btns">
              <button type="button" className="btn ghost sm" onClick={() => setPlanning(false)}>이전</button>
              <button className="btn primary sm" disabled={!due || !nextTitle.trim()}>일정 등록</button>
            </div>
          </form> : <div className="cal-add-btns">
            <button className="btn ghost sm" onClick={() => finish(false)}>기록만 하기</button>
            <button className="btn primary sm" onClick={() => setPlanning(true)}>D-Day 설정</button>
          </div>}
        </div>
      </div>
    </div>}
  </>;
}

function CalendarView({ data, saveRecords, onOpenLine, onOpenLarva, onAddEvent, onDeleteEvent, onEditEvent }) {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [sel, setSel] = useState(today());
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState(null);
  const [draft, setDraft] = useState({ title: "", memo: "", date: today(), useRemind: false, remindDate: "", remindTitle: "", remindMemo: "" });
  const events = collectEvents(data);
  const [tasksOpen, setTasksOpen] = useState(false);
  const records = data.customEvents || [];
  const count = records.filter(t => t.isTask && !t.doneDate).length;
  function showDate(date) {
    const d = new Date(date + "T00:00:00");
    setYm({ y:d.getFullYear(), m:d.getMonth() });
    setSel(date);
    setTasksOpen(false);
  }

  const first = new Date(ym.y, ym.m, 1);
  const startDow = first.getDay();
  const daysInMonth = new Date(ym.y, ym.m + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const iso = (d) => `${ym.y}-${pad(ym.m + 1)}-${pad(d)}`;
  const move = (delta) => {
    let y = ym.y, m = ym.m + delta;
    if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
    setYm({ y, m });
  };
  const selEvents = events[sel] || [];

  /* 일반 일정은 30일, D-Day 작업은 전체 표시 */
  const upcoming = Object.keys(events).filter((k) => k >= today()).sort()
    .map(k => ({ date:k, items:events[k].filter(e => e.type !== "taskDone") }))
    .filter(g => g.items.length && (dday(g.date) <= 30 || g.items.some(e => e.isTask)))
    .map(g => dday(g.date) <= 30 ? g : { ...g, items:g.items.filter(e => e.isTask) });

  return (
    <div className="cal">
      <div className="tabs">
        <button className={"tab-b" + (!tasksOpen ? " on" : "")} aria-pressed={!tasksOpen} onClick={() => setTasksOpen(false)}>캘린더</button>
        <button className={"tab-b" + (tasksOpen ? " on" : "")} aria-pressed={tasksOpen} onClick={() => setTasksOpen(true)}>해야 할 일 · {count}</button>
      </div>
      {tasksOpen ? <TaskList records={records} save={saveRecords} showDate={showDate} /> : <>
      <div className="cal-head">
        <button className="cal-nav" onClick={() => move(-1)}>‹</button>
        <div className="cal-title serif">{ym.y}. {pad(ym.m + 1)}</div>
        <button className="cal-nav" onClick={() => move(1)}>›</button>
      </div>
      <button className="cal-today" onClick={() => { setYm({ y: now.getFullYear(), m: now.getMonth() }); setSel(today()); }}>오늘</button>

      <div className="cal-grid cal-dow">
        {["일", "월", "화", "수", "목", "금", "토"].map((d, i) => (
          <div key={d} className={"cal-dowc" + (i === 0 ? " sun" : i === 6 ? " sat" : "")}>{d}</div>
        ))}
      </div>
      <div className="cal-grid">
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="cal-cell empty" />;
          const k = iso(d);
          const evs = events[k] || [];
          const isToday = k === today();
          const isSel = k === sel;
          return (
            <button key={i} className={"cal-cell" + (isSel ? " sel" : "") + (isToday ? " today" : "")} onClick={() => { setSel(k); setAdding(false); }}>
              <span className={"cal-num" + (i % 7 === 0 ? " sun" : i % 7 === 6 ? " sat" : "")}>{d}</span>
              {evs.length > 0 && (
                <span className="cal-dots">
                  {[...new Set(evs.map(e => e.type))].slice(0, 5).map((type, j) => <i key={j} style={{ background: EV_COLOR[type] }} />)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="cal-sel">
        <div className="cal-sel-date">{shortDate(sel)} {["일", "월", "화", "수", "목", "금", "토"][new Date(sel + "T00:00:00").getDay()]}요일
          {sel === today() && <span className="cal-badge">오늘</span>}
        </div>
        {selEvents.length === 0 && !adding && <div className="cal-empty">예정된 일정이 없어요</div>}
        {selEvents.map((e, i) => (
          <div key={i} className="cal-item">
            <i className="cal-item-dot" style={{ background: EV_COLOR[e.type] }} />
            <div style={{ flex: 1, minWidth: 0 }} onClick={() => e.customId ? null : e.indId ? onOpenLarva(e.indId) : onOpenLine(e.lineId)}>
              <div className="cal-item-l" style={{overflowWrap:"anywhere"}}>{e.label}</div>
              {e.sub && <div className="cal-item-s">{e.sub}</div>}
            </div>
            {e.isTask && <button className="cal-del" style={{color:"var(--gold-d)",flex:"none"}} onClick={() => setTasksOpen(true)}>할 일 보기</button>}
            {e.customId && !e.isTask && (
              <div style={{ display: "flex", gap: 4, flex: "none" }}>
                <button className="cal-del" style={{ color: "var(--gold-d)" }} onClick={() => {
                  const c = (data.customEvents || []).find((x) => x.id === e.customId);
                  if (!c) return;
                  setEditId(c.id);
                  setDraft({
                    title: c.title || "", memo: c.memo || "", date: c.date || sel,
                    useRemind: !!c.remindDate, remindDate: c.remindDate || "",
                    remindTitle: c.remindTitle || "", remindMemo: c.remindMemo || "",
                  });
                  setAdding(true);
                }}>수정</button>
                <button className="cal-del" onClick={() => onDeleteEvent(e.customId)}>삭제</button>
              </div>
            )}
          </div>
        ))}

        {adding ? (
          <div className="cal-add">
            {editId && <div className="hint" style={{ marginTop: 0, marginBottom: 10, color: "var(--gold-d)", fontWeight: 700 }}>일정 수정 중</div>}
            <input className="in" placeholder="일정 제목 (예: 온도 점검)" value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })} autoFocus />
            <div className="label" style={{ marginTop: 10, marginBottom: 6 }}>날짜</div>
            <input type="date" className="in" value={draft.date}
              onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
            <div className="chiprow">
              <button className="chipbtn" onClick={() => setDraft({ ...draft, date: today() })}>오늘</button>
              {[7, 14, 30].map((d) => (
                <button key={d} className="chipbtn" onClick={() => setDraft({ ...draft, date: addDays(draft.date || today(), d) })}>+{d}일</button>
              ))}
            </div>
            {draft.date && (
              <div className="hint">
                {dday(draft.date) === 0 ? "오늘" : dday(draft.date) > 0 ? `D-${dday(draft.date)} (${shortDate(draft.date)})` : `${-dday(draft.date)}일 지남`}
                · 다가오면 라인 화면 상단에 알림으로 떠요
              </div>
            )}
            <input className="in" style={{ marginTop: 10 }} placeholder="메모 (선택)" value={draft.memo}
              onChange={(e) => setDraft({ ...draft, memo: e.target.value })} />

            <div className="remind-box">
              <button className={"remind-toggle" + (draft.useRemind ? " on" : "")}
                onClick={() => setDraft({ ...draft, useRemind: !draft.useRemind, remindDate: draft.remindDate || addDays(draft.date || today(), 21) })}>
                {draft.useRemind ? "✓ " : "＋ "}D-day 알림 추가
              </button>
              {draft.useRemind && (
                <div style={{ marginTop: 10 }}>
                  <div className="label" style={{ marginBottom: 6 }}>알림 날짜</div>
                  <input type="date" className="in" value={draft.remindDate}
                    onChange={(e) => setDraft({ ...draft, remindDate: e.target.value })} />
                  <div className="chiprow">
                    {[7, 21, 30, 60].map((d) => (
                      <button key={d} className="chipbtn" onClick={() => setDraft({ ...draft, remindDate: addDays(draft.date || today(), d) })}>+{d}일</button>
                    ))}
                  </div>
                  {draft.remindDate && (
                    <div className="hint">
                      {dday(draft.remindDate) === 0 ? "오늘" : dday(draft.remindDate) > 0 ? `D-${dday(draft.remindDate)} (${shortDate(draft.remindDate)})` : `${-dday(draft.remindDate)}일 지남`}
                      {draft.date && draft.remindDate >= draft.date && ` · 기록일로부터 ${daysBetween(draft.date, draft.remindDate)}일 뒤`}
                    </div>
                  )}
                  <input className="in" style={{ marginTop: 10 }} placeholder="알림 제목 (예: 해체할 것!)" value={draft.remindTitle}
                    onChange={(e) => setDraft({ ...draft, remindTitle: e.target.value })} />
                  <input className="in" style={{ marginTop: 8 }} placeholder="알림 메모 (선택)" value={draft.remindMemo}
                    onChange={(e) => setDraft({ ...draft, remindMemo: e.target.value })} />
                </div>
              )}
            </div>

            <div className="cal-add-btns">
              <button className="btn ghost sm" onClick={() => { setAdding(false); setEditId(null); setDraft({ title: "", memo: "", date: today(), useRemind: false, remindDate: "", remindTitle: "", remindMemo: "" }); }}>취소</button>
              <button className="btn primary sm" onClick={() => {
                if (!draft.title.trim()) return;
                if (!draft.date) return;
                const ev = { date: draft.date, title: draft.title.trim(), memo: draft.memo.trim() };
                if (draft.useRemind && draft.remindDate) {
                  ev.remindDate = draft.remindDate;
                  ev.remindTitle = draft.remindTitle.trim();
                  ev.remindMemo = draft.remindMemo.trim();
                }
                if (editId) onEditEvent(editId, ev);
                else onAddEvent(ev);
                setDraft({ title: "", memo: "", date: today(), useRemind: false, remindDate: "", remindTitle: "", remindMemo: "" }); setAdding(false); setEditId(null);
              }}>{editId ? "수정 완료" : "추가"}</button>
            </div>
          </div>
        ) : (
          <button className="cal-add-btn" onClick={() => { setDraft({ title: "", memo: "", date: sel, useRemind: false, remindDate: "", remindTitle: "", remindMemo: "" }); setAdding(true); }}>＋ 일정 추가</button>
        )}
      </div>

      {upcoming.length > 0 && (
        <>
          <div className="p-t lt">다가오는 일정</div>
          {upcoming.map((g) => (
            <div key={g.date} className="up-row">
              <div className="up-date mono">
                <b>{shortDate(g.date)}</b>
                <span className={"up-dd" + (dday(g.date) <= 0 ? " over" : dday(g.date) <= 3 ? " soon" : "")}>
                  {dday(g.date) === 0 ? "오늘" : dday(g.date) < 0 ? `${-dday(g.date)}일 지남` : `D-${dday(g.date)}`}
                </span>
              </div>
              <div className="up-items">
                {g.items.map((e, i) => (
                  <div key={i} className="up-item" onClick={() => e.isTask ? setTasksOpen(true) : e.customId ? showDate(g.date) : e.indId ? onOpenLarva(e.indId) : onOpenLine(e.lineId)}>
                    <i style={{ background: EV_COLOR[e.type] }} /> {e.label}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
      <div style={{ height: 20 }} />
      </>}
    </div>
  );
}

/* ════════════════════ 메인 앱 ════════════════════ */
function App() {
  const [data, setData] = useState(null);
  const [view, setView] = useState({ name: "list" });
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);
  const [filter, setFilter] = useState("전체");
  const [tab, setTab] = useState("lines");
  const [speciesFolder, setSpeciesFolder] = useState(null);
  const [orderEdit, setOrderEdit] = useState(false);
  /* 라인 탭·성충 탭이 각자 연도를 기억 (기본: 당해 연도) */
  const [lineYear, setLineYear] = useState(defaultYear);
  const [parentYear, setParentYear] = useState(defaultYear);
  const [theme, setTheme] = useState("brown");
  const [snaps, setSnaps] = useState([]);
  const [folderBy, setFolderBy] = useState("species");
  const [infoOpen, setInfoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncKey, setSyncKey] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [cloudConflict, setCloudConflict] = useState(null);
  const [legacySyncKey, setLegacySyncKey] = useState("");
  const [legacyImportBusy, setLegacyImportBusy] = useState(false);
  const [authUser, setAuthUser] = useState(null);
  const [notificationPrefs, setNotificationPrefs] = useState(defaultNotificationPreferences);
  const [notificationSaving, setNotificationSaving] = useState(false);
  useEffect(() => {
    if (!authUser?.id) { setNotificationPrefs(defaultNotificationPreferences); return; }
    let active = true;
    notificationPreferencesRequest("GET", authUser.id).then(p => {
      if (active) setNotificationPrefs({ ...defaultNotificationPreferences, ...(p || {}) });
    }).catch(() => { if (active) say("알림 설정을 불러오지 못했어요."); });
    return () => { active = false; };
  }, [authUser?.id]);
  const saveNotificationPref = async (key, value) => {
    if (!authUser?.id || notificationSaving) return;
    const next = { ...notificationPrefs, [key]: value };
    setNotificationSaving(true);
    try {
      await notificationPreferencesRequest("POST", authUser.id, next);
      setNotificationPrefs(next);
      say("알림 설정이 저장됐어요.");
    } catch (e) { say(e.message || "알림 설정 저장 실패"); }
    finally { setNotificationSaving(false); }
  };

  const autoSyncRef = useRef({ on: false, key: "", timer: null, dirty:false, revision:0, uploading:false, importing:false, loadingAccount:false });
  const liveSyncRef = useRef({data:null,modal:null,settingsOpen:false});
  liveSyncRef.current={data,modal,settingsOpen};
  const fileRef = useRef(null);
  const xlsxRef = useRef(null);
  const toastT = useRef(null);

  /* ── 테마 (브라운/그린/블루) ── */
  useEffect(() => {
    (async () => {
      try { const t = await idbGet("beetle-theme"); if (t === "green" || t === "blue" || t === "brown") setTheme(t); } catch (e) {}
    })();
  }, []);
  useEffect(() => {
    try {
      document.documentElement.setAttribute("data-theme", theme);
      const meta = document.querySelector('meta[name="theme-color"]');
      const bg = { brown: "#F4F0E8", green: "#FBF8F3", blue: "#F5F3EE" }[theme];
      if (meta && bg) meta.setAttribute("content", bg);
      document.body.style.background = bg || "";
    } catch (e) {}
  }, [theme]);
  const pickTheme = async (t) => { setTheme(t); try { await idbSet("beetle-theme", t); } catch (e) {} };

  /* 로그아웃: 이 기기의 기록도 비워 초기 화면으로 (다른 계정으로 로그인해도 섞이지 않게) */
  const doLogout = async () => {
    const w = dataWeight(data);
    const msg = w > 0
      ? `로그아웃하면 이 기기의 기록(${w}건)을 비우고 처음 상태로 돌아갑니다.\n\n클라우드에 먼저 저장한 뒤 비우므로, 같은 계정으로 다시 로그인하면 그대로 복구됩니다.\n\n계속할까요?`
      : "로그아웃할까요?";
    if (!confirm(msg)) return;
    /* 1) 마지막 상태를 클라우드에 저장 (실패해도 아래 스냅샷으로 복구 가능) */
    const key = autoSyncRef.current.key || syncKey;
    clearTimeout(autoSyncRef.current.timer);
    if (w > 0 && key) { try { await cloudUpload(key, data); } catch (e) { say("⚠️ "+e.message); return; } }
    /* 2) 기기 안 백업 스냅샷 (되돌리기용) */
    if (w > 0) await snapSave(data, "로그아웃 직전");
    /* 3) 로그아웃 + 로컬 비우기 */
    await authSignOut();
    autoSyncRef.current.on = false; autoSyncRef.current.key = ""; autoSyncRef.current.dirty=false; cloudSnapshots.clear();
    setAuthUser(null); setSyncKey("");
    try { await idbSet("beetle-sync-key", ""); await idbSet("beetle-owner", ""); await idbSet("beetle-cloud-baseline", ""); } catch (e) {}
    const empty = { individuals: [], lines: [], parents: [], customEvents: [], feedBrands: [] };
    setData(empty);
    try { await idbSet(KEY, JSON.stringify(empty)); } catch (e) {}
    /* 4) 화면도 처음 상태로 */
    setSettingsOpen(false); setModal(null); setFilter("전체");
    setTab("lines"); setSpeciesFolder(null); setView({ name: "list" });
    say("로그아웃됨 · 기기 기록을 비웠어요");
  };

  /* ── 뒤로가기 (갤럭시 시스템 뒤로가기 + 아이폰 엣지 스와이프) ── */
  const backRef = useRef({});
  backRef.current = { modal, view, settingsOpen, data };
  /* 모달·설정이 열릴 때도 히스토리를 한 칸 쌓아, 뒤로가기로 닫히게 함 */
  const layerRef = useRef({ modal: false, settings: false });
  useEffect(() => {
    const openNow = !!modal, was = layerRef.current.modal;
    if (openNow && !was) { try { history.pushState({ bl: 1, layer: "modal" }, ""); } catch (e) {} }
    layerRef.current.modal = openNow;
  }, [modal]);
  useEffect(() => {
    const openNow = !!settingsOpen, was = layerRef.current.settings;
    if (openNow && !was) { try { history.pushState({ bl: 1, layer: "settings" }, ""); } catch (e) {} }
    layerRef.current.settings = openNow;
  }, [settingsOpen]);
  /* ── 화면별 스크롤 위치 기억 (뒤로 가면 보던 자리로) ── */
  const scrollMem = useRef({});
  const viewKey = (v) => v.name + (v.id ? ":" + v.id : "") + (v.name === "list" ? ":" + tab : "");
  /* 화면을 떠나기 전 현재 위치 저장 */
  const rememberScroll = () => {
    try { scrollMem.current[viewKey(view)] = window.scrollY || 0; } catch (e) {}
  };
  /* 새 화면으로 이동. fromBack=true면 뒤로가기로 온 것이라 히스토리를 쌓지 않음 */
  const goView = (next, restore, fromBack) => {
    setOrderEdit(false); /* 화면 이동 시 편집 모드 해제 */
    rememberScroll();
    /* 화면마다 히스토리를 정직하게 한 칸씩 쌓아 브라우저 뒤로가기가 그대로 동작하게 */
    if (!fromBack) { try { history.pushState({ bl: 1, view: next }, ""); } catch (e) {} }
    setView(next);
    const y = restore ? (scrollMem.current[viewKey(next)] || 0) : 0;
    let tries = 0;
    const tick = () => {
      /* 화면이 그려져 스크롤이 가능해지면 이동 */
      if (document.body.scrollHeight > y + window.innerHeight * 0.5 || tries > 10) {
        window.scrollTo({ top: y, behavior: "auto" });
        return;
      }
      tries++; setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  };

  const goBackStep = () => {
    const b = backRef.current;
    if (b.modal) { setModal(null); return true; }
    if (b.settingsOpen) { if (!autoSyncRef.current.importing) setSettingsOpen(false); return true; }
    if (b.view.name === "detail") {
      const ind = b.data && b.data.individuals.find((i) => i.id === b.view.id);
      goView(ind && ind.lineId ? { name: "lineDetail", id: ind.lineId } : { name: "list" }, true, true);
      return true;
    }
    if (b.view.name === "dueList") { goView({ name: "list" }, true, true); return true; }
    if (b.view.name === "lineDetail" || b.view.name === "parentDetail") {
      setFilter("전체"); goView({ name: "list" }, true, true); return true;
    }
    return false; /* 이미 맨 처음 화면 */
  };
  useEffect(() => {
    /* 첫 화면을 히스토리의 뿌리로 표시. 이후 화면 진입마다 goView가 한 칸씩 쌓음 */
    try { history.replaceState({ bl: 1, root: 1 }, ""); } catch (e) {}
    window.__blAppReady = true; /* index.html의 조기 핸들러는 이제 물러남 */
    /* 중복 방지: iOS가 자체 뒤로가기 + 우리 감지를 둘 다 실행해 두 번 가는 것 차단 */
    const gate = { t: 0 };
    const doBack = () => {
      const now = Date.now(); if (now - gate.t < 300) return; gate.t = now;
      goBackStep();
    };
    /* 브라우저가 히스토리를 한 칸 되돌리면 우리도 화면을 한 단계 되돌림 (다시 밀어넣지 않음) */
    const onPop = () => { doBack(); };
    window.addEventListener("popstate", onPop);
    /* 아이폰 홈화면 앱(standalone)은 좌측 엣지 스와이프 제스처가 없어서 직접 감지 */
    let sx = null, sy = null;
    const ts = (e) => { const t = e.touches[0]; if (t.clientX < 28) { sx = t.clientX; sy = t.clientY; } else { sx = null; } };
    /* 손을 떼기 전이라도 기준 넘는 순간 바로 실행 (빠른 반응) */
    const tm = (e) => {
      if (sx == null) return;
      const t = e.touches[0];
      if (Math.abs(t.clientY - sy) > 60) { sx = null; return; } /* 세로로 새면 취소 */
      if (t.clientX - sx > 70) { sx = null; doBack(); }
    };
    const te = (e) => {
      if (sx == null) return;
      const t = e.changedTouches[0];
      if (t.clientX - sx > 70 && Math.abs(t.clientY - sy) < 60) doBack();
      sx = null;
    };
    const standalone = !!window.navigator.standalone;
    if (standalone) {
      document.addEventListener("touchstart", ts, { passive: true });
      document.addEventListener("touchmove", tm, { passive: true });
      document.addEventListener("touchend", te, { passive: true });
    }
    return () => {
      window.removeEventListener("popstate", onPop);
      if (standalone) { document.removeEventListener("touchstart", ts); document.removeEventListener("touchmove", tm); document.removeEventListener("touchend", te); }
    };
  }, []);

  useEffect(() => {
    (async () => {
      let d = null;
      try { const r = await idbGet(KEY); if (r) d = JSON.parse(r); } catch (e) { /* 첫 실행 */ }
      const base = d && Array.isArray(d.individuals) ? d : { individuals: [], feedBrands: [] };
      if (!Array.isArray(base.parents)) base.parents = [];
      if (!Array.isArray(base.lines)) base.lines = [];
      if (!Array.isArray(base.customEvents)) base.customEvents = [];
      /* 기존 데이터 마이그레이션: 라인 없는 유충은 '미분류' 라인으로 */
      const legacy = base.individuals.filter((i) => !i.lineId);
      if (legacy.length) {
        let misc = base.lines.find((l) => l.code === "미분류");
        if (!misc) {
          misc = { id: uid(), code: "미분류", fatherId: "", motherId: "", species: legacy[0].species || "", origin: legacy[0].origin || "", breakdownDate: "", memo: "기존 기록 자동 이동" };
          base.lines.push(misc);
        }
        base.individuals = base.individuals.map((i) => (i.lineId ? i : { ...i, lineId: misc.id }));
      }
      setData(base);
      /* 앱 켤 때 현재 상태를 자동 백업 (하루 1개, 최근 5개 보관) */
      snapSave(base, "자동");
      try { const sk = await idbGet("beetle-sync-key"); if (sk) setSyncKey(sk); } catch (e) { /* 없으면 무시 */ }
      /* 구글 로그인 처리: 복귀(주소에 토큰) → 아니면 저장된 세션 */
      try {
        let session = await authHandleRedirect();
        const fromRedirect = !!session;
        if (!session) session = await authLoadSession();
        /* 저장된 세션은 액세스 토큰이 만료됐을 수 있으니, 갱신 토큰으로 새로 발급 */
        if (session && session.refresh && !fromRedirect) {
          const fresh = await authRefresh(session.refresh);
          if (fresh) session = fresh;
        }
        if (session && session.access) {
          let u = await authGetUser(session.access);
          /* 그래도 실패하면(만료 등) 갱신 한 번 더 시도 */
          if (!u && session.refresh) {
            const fresh = await authRefresh(session.refresh);
            if (fresh) { session = fresh; u = await authGetUser(session.access); }
          }
          if (u && u.email) {
            const myKey = "user:" + u.email;
            autoSyncRef.current.loadingAccount = true;
            setAuthUser(u);
            setSyncKey(myKey);
            try { await idbSet("beetle-sync-key", myKey); } catch (e) {}
            /* 이 기기에 남아있는 기록의 '주인'이 다른 계정이면 절대 올리지 않음 (데이터 섞임 방지) */
            let owner = "";
            try { owner = (await idbGet("beetle-owner")) || ""; } catch (e) {}
            const foreign = !!owner && owner !== u.email && dataWeight(base) > 0;
            if (foreign) {
              await snapSave(base, "다른 계정 기록");
              setTimeout(() => say("다른 계정의 기록이 남아있어 이 계정 데이터로 교체했어요"), 1200);
            }
            try { await idbSet("beetle-owner", u.email); } catch (e) {}
            /* 자동 동기화 켜기 */
            autoSyncRef.current.on = true;
            autoSyncRef.current.key = myKey;
            /* 앱 켤 때: 서버에 더 최신 데이터가 있으면 받아오기 (안전장치 포함) */
            try {
              let savedBase=null;try{savedBase=JSON.parse((await idbGet("beetle-cloud-baseline"))||"null");}catch(e){}
              const row = await cloudDownload(myKey);
              if (row && row.data && Array.isArray(row.data.individuals)) {
                /* 남의 기록이면 로컬 분량을 0으로 취급 → 서버 것으로 무조건 교체 */
                const serverW = dataWeight(row.data), localW = foreign ? 0 : dataWeight(base);
                /* ⚠️ 덮어쓰기 전에 현재 로컬 데이터를 반드시 스냅샷으로 보관 (복구용) */
                if (localW > 0) {
                  try { await idbSet("beetle-local-backup", JSON.stringify({ at: Date.now(), weight: localW, data: base })); } catch (e) {}
                  await snapSave(base, "동기화 직전");
                }
                /* Merge offline edits against the last confirmed server snapshot. */
                if (row.data) {
                  const server = {
                    ...row.data,individuals: row.data.individuals,
                    lines: Array.isArray(row.data.lines) ? row.data.lines : [],
                    parents: Array.isArray(row.data.parents) ? row.data.parents : [],
                    customEvents: Array.isArray(row.data.customEvents) ? row.data.customEvents : [],
                    feedBrands: Array.isArray(row.data.feedBrands) ? row.data.feedBrands : [],
                  };
                  let merged=server;
                  if(!foreign&&((savedBase?.key===myKey&&savedBase.row?.data)||autoSyncRef.current.dirty)){
                    try{merged=mergeCloudData(savedBase?.key===myKey?savedBase.row.data:base,autoSyncRef.current.dirty?liveSyncRef.current.data:base,server);}
                    catch(error){if(savedBase?.row)await rememberCloudSnapshot(myKey,savedBase.row);autoSyncRef.current.dirty=true;if(error?.code==="BEETLE_SYNC_CONFLICT")setCloudConflict({path:error.conflictPath});say(error?.code==="BEETLE_SYNC_CONFLICT"?"⚠️ 동기화 충돌: 설정에서 해결해 주세요.":"⚠️ "+error.message);throw error;}
                  }
                  liveSyncRef.current.data=merged;setData(merged);
                  try { await idbSet(KEY, JSON.stringify(merged)); } catch (e) {}
                  if(!cloudEqual(merged,row.data))await persist(merged);
                }
              } else if (foreign) {
                /* 서버도 비어있고 로컬은 남의 기록 → 올리지 말고 비움 */
                const empty = { individuals: [], lines: [], parents: [], customEvents: [], feedBrands: [] };
                setData(empty);
                try { await idbSet(KEY, JSON.stringify(empty)); } catch (e) {}
              } else {
                /* 서버에 아무것도 없으면 내 로컬을 올려둠 */
                if (dataWeight(base) > 0) await cloudUpload(myKey, base);
              }
            } catch (e) { /* 네트워크 문제면 조용히 — 로컬로 계속 */ }
            finally { autoSyncRef.current.loadingAccount = false; }
          }
        }
      } catch (e) { /* 로그인 안 했으면 무시 */ }
    })();
  }, []);

  /* 저장 후 해당 유충 카드로 스크롤 (목록이 다시 그려진 뒤 실행) */
  const scrollToLarva = (id) => {
    if (!id) return;
    let tries = 0;
    const tick = () => {
      const el = document.getElementById("larva-" + id);
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.classList.add("just-saved");
        setTimeout(() => el.classList.remove("just-saved"), 1600);
        return;
      }
      if (tries++ < 12) setTimeout(tick, 60); /* 아직 안 그려졌으면 잠시 후 재시도 */
    };
    setTimeout(tick, 60);
  };

  const say = (msg) => { setToast(msg); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToast(null), 2400); };

  const applyCloudUpload = async () => {
    const as=autoSyncRef.current;if(as.uploading||as.importing||!as.on||!as.key||!as.dirty)return;
    const next=liveSyncRef.current.data,revision=as.revision,key=as.key;let succeeded=false;as.uploading=true;
    try{
      const merged=await cloudUpload(key,next);
      if(!as.on||as.key!==key)return;
      const current=liveSyncRef.current.data;
      const result=as.revision===revision?merged:mergeCloudData(next,current,merged);
      liveSyncRef.current.data=result;setData(result);await idbSet(KEY,JSON.stringify(result));
      if(as.revision===revision)as.dirty=false;
      setCloudConflict(null);
      succeeded=true;
    }catch(e){if(e?.code==="BEETLE_SYNC_CONFLICT")setCloudConflict({path:e.conflictPath});say(e?.code==="BEETLE_SYNC_CONFLICT"?"⚠️ 동기화 충돌: 설정에서 안전하게 해결할 수 있어요.":"⚠️ "+(e.message||"클라우드 저장 실패 — 기기 기록은 유지됩니다"));}
    finally{as.uploading=false;if(succeeded&&as.dirty){clearTimeout(as.timer);as.timer=setTimeout(()=>applyCloudUpload(),2000);}}
  };
  const persist = async (next) => {
    liveSyncRef.current.data=next;setData(next);
    const as=autoSyncRef.current;as.dirty=true;as.revision++;
    try { await idbSet(KEY,JSON.stringify(next)); }catch(e){say("⚠️ 기기 저장 실패 — 저장 공간을 확인해 주세요");}
    if(as.on&&as.key){clearTimeout(as.timer);as.timer=setTimeout(()=>applyCloudUpload(),2000);}
  };
  // Pull KML edits while idle, and never replace an open form or unsaved local edits.
  useEffect(()=>{
    let busy=false,stopped=false;
    const pull=async()=>{
      const as=autoSyncRef.current,live=liveSyncRef.current;
      if(stopped||busy||!as.on||!as.key||as.loadingAccount||as.dirty||as.uploading||as.importing||live.modal||live.settingsOpen||document.hidden||!live.data)return;
      if(document.activeElement?.matches?.('input,select,textarea,[contenteditable="true"]'))return;
      const revision=as.revision,key=as.key;busy=true;
      try{
        const row=await cloudDownload(key,{remember:false});
        if(!row||stopped||as.key!==key||as.dirty||as.revision!==revision||liveSyncRef.current.modal||liveSyncRef.current.settingsOpen)return;
        const remembering=rememberCloudSnapshot(key,row);
        if(!cloudEqual(liveSyncRef.current.data,row.data)){
          liveSyncRef.current.data=row.data;setData(row.data);await idbSet(KEY,JSON.stringify(row.data));
        }
        await remembering;
      }catch(e){}finally{busy=false;}
    };
    const timer=setInterval(pull,8000);window.addEventListener("focus",pull);document.addEventListener("visibilitychange",pull);
    return()=>{stopped=true;clearInterval(timer);window.removeEventListener("focus",pull);document.removeEventListener("visibilitychange",pull);};
  },[]);

  const updateInd = (id, patch) =>
    persist({ ...data, individuals: data.individuals.map((i) => (i.id === id ? { ...i, ...patch } : i)) });

  const rememberBrand = (d, brand) => {
    const b = (brand || "").trim();
    if (b && !d.feedBrands.includes(b)) return { ...d, feedBrands: [...d.feedBrands, b] };
    return d;
  };

  if (!data) return <div className="app"><style>{CSS}</style><div className="loading">불러오는 중…</div></div>;

  const lineById = Object.fromEntries(data.lines.map((l) => [l.id, l]));
  const parentById = Object.fromEntries(data.parents.map((p) => [p.id, p]));

  const cur = view.name === "detail" ? data.individuals.find((i) => i.id === view.id) : null;
  if (view.name === "detail" && !cur) { setView({ name: "list" }); return null; }
  const curL = view.name === "lineDetail" ? data.lines.find((l) => l.id === view.id) : null;
  if (view.name === "lineDetail" && !curL) { setView({ name: "list" }); return null; }
  const curP = view.name === "parentDetail" ? data.parents.find((x) => x.id === view.id) : null;
  if (view.name === "parentDetail" && !curP) { setView({ name: "list" }); return null; }

  /* ── 핸들러 ── */
  const saveParent = (f) => {
    const record = { ...f, year: f.eclosionDate ? itemYear(f) : (f.year || parentYear) };
    if (modal.editId) persist({ ...data, parents: data.parents.map((p) => (p.id === modal.editId ? { ...p, ...record } : p)) });
    else persist({ ...data, parents: [...data.parents, { ...record, id: uid() }] });
    setParentYear(itemYear(record));
    setModal(null); say("✓ 성충 저장됨");
  };
  const saveGrowthRow = (f) => {
    let d = rememberBrand(data, f.feedBrand);
    d = {
      ...d, parents: d.parents.map((p) => {
        if (p.id !== modal.parentId) return p;
        const rows = modal.editId
          ? (p.growthRecords || []).map((r) => (r.id === modal.editId ? { ...r, ...f } : r))
          : [...(p.growthRecords || []), { ...f, id: uid() }];
        return { ...p, growthRecords: rows };
      }),
    };
    persist(d); setModal(null); say("✓ 사육 이력 저장됨");
  };
  const deleteGrowthRow = () => {
    persist({ ...data, parents: data.parents.map((p) => p.id !== modal.parentId ? p : { ...p, growthRecords: (p.growthRecords || []).filter((r) => r.id !== modal.editId) }) });
    setModal(null); say("이력이 삭제됐어요");
  };
  const saveLine = (f) => {
    if (modal.editId) persist({ ...data, lines: data.lines.map((l) => (l.id === modal.editId ? { ...l, ...f } : l)) });
    else {
      const nl = { ...f, id: uid(), year: f.year || lineYear };
      persist({ ...data, lines: [...data.lines, nl] });
      setModal(null); say("✓ 라인 생성됨"); goView({ name: "lineDetail", id: nl.id }, false);
      return;
    }
    setModal(null); say("✓ 저장됨");
  };
  const addLarvae = (items) => {
    const news = items.map((it) => ({ ...it, id: uid(), lineId: modal.lineId, status: "유충", bottleRecords: [], pupation: null, eclosion: null }));
    persist({ ...data, individuals: [...data.individuals, ...news] });
    setModal(null); say(`✓ ${news.length}마리 추가됨`);
  };
  const saveLarvaEdit = (f) => { updateInd(modal.indId, f); setModal(null); say("✓ 저장됨"); };
  const saveRenumber = (changes) => {
    if (!changes.length) { setModal(null); say("바뀐 번호가 없어요"); return; }
    const map = Object.fromEntries(changes.map((c) => [c.id, c.code]));
    persist({ ...data, individuals: data.individuals.map((i) => (map[i.id] ? { ...i, code: map[i.id] } : i)) });
    setModal(null); say(`✓ ${changes.length}마리 번호 변경됨`);
  };
  const saveBottle = (f) => {
    let d = rememberBrand(data, f.feedBrand);
    d = {
      ...d, individuals: d.individuals.map((i) => {
        if (i.id !== modal.indId) return i;
        const recs = modal.editId
          ? i.bottleRecords.map((r) => (r.id === modal.editId ? { ...r, ...f } : r))
          : [...(i.bottleRecords || []), { ...f, id: uid() }];
        return { ...i, bottleRecords: recs };
      }),
    };
    persist(d);
    const backTo = modal.indId;
    setModal(null);
    say(f.nextDate ? "✓ 저장됨 — 캘린더 탭에서 확인" : "✓ 저장됨");
    /* 목록에서 기록한 경우, 방금 그 유충 자리로 되돌아가기 */
    scrollToLarva(backTo);
  };
  const saveBulkBottle = (ids, f) => {
    let d = rememberBrand(data, f.feedBrand);
    const idset = new Set(ids);
    d = {
      ...d, individuals: d.individuals.map((i) => {
        if (!idset.has(i.id)) return i;
        return { ...i, bottleRecords: [...(i.bottleRecords || []), { ...f, weight: "", headWidth: "", id: uid() }] };
      }),
    };
    persist(d); setModal(null);
    say(`✓ ${ids.length}마리 일괄 교체 기록됨`);
  };
  const savePupation = (f) => {
    const ind = data.individuals.find((i) => i.id === modal.indId);
    updateInd(modal.indId, { pupation: f, status: ind.status === "유충" ? "용화" : ind.status });
    setModal(null); say("✓ 용화 기록 저장됨");
  };
  const saveEclosion = (f) => {
    const ind = data.individuals.find((i) => i.id === modal.indId);
    updateInd(modal.indId, { eclosion: f, status: ["유충", "용화"].includes(ind.status) ? "우화" : ind.status });
    setModal(null); say("✓ 우화 기록 저장됨");
  };
  const cancelEclosionRecord = () => {
    const indId=modal?.indId;
    const current=liveSyncRef.current.data;
    const ind=current?.individuals?.find(i=>i.id===indId);
    if(!ind?.eclosion) return say("우화 기록이 없어요.");
    if((current.parents||[]).some(p=>p.id===ind.promotedToParentId||p.bornLarvaId===indId)) {
      return say("⚠️ 연결된 성충 기록이 있어 우화 취소를 중단했어요. 성충 연결을 먼저 확인해 주세요.");
    }
    const keepStatus=["사망","분양"].includes(ind.status);
    const nextStatus=keepStatus?ind.status:(ind.pupation?"용화":"유충");
    persist({...current,individuals:current.individuals.map(i=>i.id===indId?{...i,eclosion:null,status:nextStatus}:i)});
    setModal(null);
    say("✓ 우화 기록을 취소하고 "+nextStatus+" 상태로 변경했어요.");
  };
  const cancelPupationRecord = () => {
    const indId=modal?.indId;
    const current=liveSyncRef.current.data;
    const ind=current?.individuals?.find(i=>i.id===indId);
    if(!ind?.pupation) return say("용화 기록이 없어요.");
    if(ind.eclosion) return say("⚠️ 먼저 우화 기록을 취소한 뒤 용화 기록을 취소해 주세요.");
    const nextStatus=["사망","분양"].includes(ind.status)?ind.status:"유충";
    persist({...current,individuals:current.individuals.map(i=>i.id===indId?{...i,pupation:null,status:nextStatus}:i)});
    setModal(null);
    say("✓ 용화 기록을 취소하고 "+nextStatus+" 상태로 변경했어요.");
  };
  const promoteToParent = (ind) => {
    const L = lineById[ind.lineId] || {};
    const ec = ind.eclosion || {};
    /* 병갈이 기록 → 성충 사육 이력으로 복사 */
    const growthRecords = sortedRecs(ind).map((r) => ({
      id: uid(), date: r.date, instar: r.instar || "", feedType: r.feedType || "",
      feedBrand: r.feedBrand || "", bottleSize: r.bottleSize || "", weight: r.weight || "", memo: r.memo || "",
    }));
    /* 우화일 행도 이력에 추가 */
    if (ec.date) growthRecords.push({ id: uid(), date: ec.date, instar: "우화", feedType: "", feedBrand: "", bottleSize: "", weight: "", memo: num(ec.totalLength) ? `우화 ${ec.totalLength}mm` : "우화" });
    /* 성충 관리번호: 라인코드+유충번호 조합으로 자동 생성, 중복 시 뒤에 숫자 */
    let baseCode = `${L.code ? L.code + "-" : ""}${ind.code}`;
    let code = baseCode, n = 2;
    const exist = new Set(data.parents.map((p) => p.code));
    while (exist.has(code)) { code = `${baseCode}-${n++}`; }
    const newParent = {
      id: uid(), code,
      sex: ind.sex && ind.sex !== "미구분" ? ind.sex : "수컷 ♂",
      species: L.species || "", line: L.code || "", origin: L.origin || "",
      totalLength: ec.totalLength || "", jawLength: ec.jawLength || "", jawWidth: ec.jawWidth || "", jawThick: ec.jawThick || "", thoraxWidth: ec.thoraxWidth || "", headWidth: ec.headWidth || "",
      eclosionDate: ec.date || "", source: "자가", memo: ind.memo || "",
      /* 우화한 해의 성충으로 편입 (27년 1월 우화 → 2027 성충 목록) */
      year: (() => {
        const y = (String(ec.date || "").match(/^(\d{4})/) || [])[1];
        if (!y) return defaultYear();
        return parseInt(y) < BASE_YEAR ? PAST_YEAR : y; /* 2026 이전 우화는 ~2025 칸으로 */
      })(),
      status: "생존", photo: "", growthRecords,
      bornLineId: ind.lineId || "", bornLarvaId: ind.id,
    };
    persist({
      ...data,
      parents: [...data.parents, newParent],
      individuals: data.individuals.map((i) => i.id === ind.id ? { ...i, promotedToParentId: newParent.id } : i),
    });
    setParentYear(itemYear(newParent)); /* 그 성충이 보이는 연도로 맞춰둠 */
    say(`✓ ${itemYear(newParent)}년 성충으로 등록됐어요 — 사육 이력도 옮겨졌어요`);
    goView({ name: "parentDetail", id: newParent.id }, false);
  };
  const importJSON = (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const d = JSON.parse(reader.result);
        if (!Array.isArray(d.individuals)) throw new Error();
        persist({ individuals: d.individuals, lines: Array.isArray(d.lines) ? d.lines : [], parents: Array.isArray(d.parents) ? d.parents : [], customEvents: Array.isArray(d.customEvents) ? d.customEvents : [], feedBrands: d.feedBrands || [] });
        say(`✓ ${d.individuals.length}개체 복원 완료`);
      } catch { say("⚠️ 올바른 백업 파일이 아니에요"); }
    };
    reader.readAsText(file); e.target.value = "";
  };
  const importXLSX = (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    e.target.value = "";
    if (syncBusy || autoSyncRef.current.importing || autoSyncRef.current.uploading) {
      say("⚠️ 다른 동기화가 진행 중이에요. 완료 후 다시 시도해 주세요.");
      return;
    }
    if (file.size > 12 * 1024 * 1024) return say("⚠️ 엑셀 파일은 최대 12MB까지 지원해요.");
    const reader = new FileReader();
    reader.onload = async () => {
      const sync = autoSyncRef.current;
      if (sync.importing || sync.uploading) return say("⚠️ 동기화 완료 후 다시 불러와 주세요.");
      sync.importing = true;
      setSyncBusy(true);
      try {
        const current=liveSyncRef.current.data;
        // The old 4-sheet importer mutates its input. Use a deep copy so canceled/invalid
        // imports can never change the live React state.
        const {next,report,format}=parseImportXLSX(reader.result,cloudCopy(current));
        const created=report.parentsNew+report.linesNew+report.larvaeNew+(report.bottleNew||0);
        const modified=report.parentsUpd+report.linesUpd+report.larvaeUpd+(report.bottleUpd||0);
        if(created+modified===0) {
          say("✓ 반영할 변경사항이 없어요. 이미 최신 기록입니다.");
          return;
        }
        const text=[created?"신규 "+created+"건":"",modified?"수정 "+modified+"건":""].filter(Boolean).join(" · ");
        const detail=format==="line"?"라인별 사육표":"기존 엑셀 양식";
        if(!confirm(detail+"에서 변경사항을 찾았습니다.\n\n"+text+
          "\n라인 "+report.linesNew+"건 추가 · 유충 "+report.larvaeNew+"건 추가 · 병 기록 "+(report.bottleNew||0)+"건 추가"+
          "\n\n현재 사육 기록을 백업한 뒤 앱에 반영할까요? 엑셀의 빈칸은 기존 기록을 지우지 않습니다.")) return;
        // Fail closed if local backup cannot be written. Photo data remains in the live record.
        const backup={at:Date.now(),source:file.name,data:snapShrink(current).data};
        await idbSet("beetle-excel-import-backup",JSON.stringify(backup));
        if(!cloudEqual(current,liveSyncRef.current.data))throw Error("작업 중 기록이 변경됐어요. 다시 업로드해 주세요.");
        await persist(next);
        say("✓ 엑셀 반영 완료 · "+text+" · 클라우드 자동 동기화");
        setSettingsOpen(false);
      } catch (err) {
        say("⚠️ "+(err?.message||"엑셀을 읽지 못했어요. 양식을 확인해 주세요."));
      } finally {
        sync.importing=false;
        setSyncBusy(false);
        if(sync.on && sync.dirty) {
          clearTimeout(sync.timer);
          sync.timer=setTimeout(()=>applyCloudUpload(),2000);
        }
      }
    };
    reader.onerror=()=>say("⚠️ 파일을 읽지 못했어요.");
    reader.readAsArrayBuffer(file);
  };
  const saveSyncKey = async (k) => { setSyncKey(k); try { await idbSet("beetle-sync-key", k); } catch (e) {} };
  /* Never silently overwrite a concurrent phone/PC edit.
     Preserve BOTH device and cloud states before an explicitly confirmed field-level resolution. */
  const resolveCloudConflict = async () => {
    const as=autoSyncRef.current;
    const key=as.key||syncKey.trim();
    if (!key||!cloudConflict||syncBusy||as.uploading||as.importing) return;
    const match=String(cloudConflict.path||"").match(/individuals\[([^\]]+)\]/);
    const ind=match&&liveSyncRef.current.data?.individuals?.find(i=>i.id===match[1]);
    const item=ind?.code?ind.code+" 개체":"해당 기록";
    if (!confirm(item+"의 기기와 서버 기록이 모두 수정됐어요.\n\n충돌한 항목만 이 기기의 값을 우선 적용할까요? 다른 항목은 두 기기 기록을 병합합니다.\n\n먼저 양쪽 기록을 기기에 백업합니다. 백업이 실패하면 업로드를 중단합니다.")) return;
    setSyncBusy(true);
    as.importing=true;
    const revision=as.revision;
    try {
      const local=cloudCopy(liveSyncRef.current.data);
      const remote=await readCloudRow(key);
      if (!remote?.data) throw new Error("클라우드 원본을 확인하지 못해 중단했어요.");
      // Mandatory backup: do not proceed if storage is full / private mode blocks IndexedDB.
      const localSlim=snapShrink(local).data,remoteSlim=snapShrink(remote.data).data;
      await idbSet("beetle-sync-conflict-pair",JSON.stringify({key,at:Date.now(),local:localSlim,remote:remoteSlim,path:cloudConflict.path}));
      const merged=await cloudUpload(key,local,null,{resolveConflicts:"local",expectedRemoteVersion:remote.updated_at});
      const current=liveSyncRef.current.data;
      const result=as.revision===revision?merged:mergeCloudData(local,current,merged);
      liveSyncRef.current.data=result;setData(result);
      await idbSet(KEY,JSON.stringify(result));
      if(as.revision===revision)as.dirty=false;
      setCloudConflict(null);
      say("✓ 충돌을 해결했어요. 기기·서버 기록을 백업하고 병합했습니다.");
    }catch(e){setCloudConflict({path:e?.conflictPath||cloudConflict.path});say("⚠️ "+(e?.message||"충돌 해결 실패 — 원본은 유지됩니다."));}
    finally{as.importing=false;setSyncBusy(false);if(as.dirty){clearTimeout(as.timer);as.timer=setTimeout(()=>applyCloudUpload(),2000);}}
  };
  const downloadCloudConflictBackup = async () => {
    try {
      const backup=await idbGet("beetle-sync-conflict-pair");
      if(!backup)return say("이 기기에 저장된 충돌 백업이 아직 없어요.");
      await deliverFile("BeetleLog_동기화충돌백업_"+today()+".json",backup,"application/json");
    }catch(e){say("⚠️ 충돌 백업을 내보내지 못했어요.");}
  };
  const doUpload = async () => {
    const k = syncKey.trim(),as=autoSyncRef.current;
    if (!k) return say("먼저 동기화 키를 입력해주세요");
    if (as.uploading || as.importing || syncBusy) return say("동기화 처리 중이에요. 완료 후 다시 시도해 주세요.");
    as.importing=true;
    setSyncBusy(true);
    const revision=as.revision,original=cloudCopy(liveSyncRef.current.data);
    try {
      await saveSyncKey(k);
      const merged=await cloudUpload(k,original);
      const result=as.revision===revision?merged:mergeCloudData(original,liveSyncRef.current.data,merged);
      liveSyncRef.current.data=result;setData(result);await idbSet(KEY,JSON.stringify(result));
      if(as.revision===revision)as.dirty=false;
      setCloudConflict(null);
      say("☁︎ 클라우드에 올렸어요");
    } catch (e) {
      if(e?.code==="BEETLE_SYNC_CONFLICT")setCloudConflict({path:e.conflictPath});
      say(e?.code==="BEETLE_SYNC_CONFLICT"?"⚠️ 같은 기록을 다른 기기에서도 수정했어요. 아래 충돌 해결 버튼을 이용해 주세요.":"⚠️ "+(e.message||"업로드 실패"));
    }finally{
      as.importing=false;
      setSyncBusy(false);
      if(as.on&&as.dirty){clearTimeout(as.timer);as.timer=setTimeout(()=>applyCloudUpload(),2000);}
    }
  };
  const importLegacySync = async () => {
    const sourceKey = legacySyncKey.trim();
    const accountKey = authUser?.email ? "user:" + authUser.email : "";
    const sync = autoSyncRef.current;
    if (!accountKey || syncBusy || sync.importing) return;
    if (!sourceKey || isAccountKey(sourceKey)) return say("로그인 없이 사용하던 동기화 키를 입력해 주세요.");
    if (sync.loadingAccount || sync.uploading || !sync.on || sync.key !== accountKey) {
      return say("계정 동기화가 끝나면 다시 시도해 주세요.");
    }

    sync.importing = true;
    setLegacyImportBusy(true);
    try {
      const row = await cloudDownload(sourceKey, { remember: false });
      const legacy = row?.data;
      if (!Array.isArray(legacy?.individuals)) return say("이 키로 저장된 기록이 없어요.");
      const counts = `성충 ${legacy.parents?.length || 0} · 라인 ${legacy.lines?.length || 0} · 유충 ${legacy.individuals.length} · 일정 ${legacy.customEvents?.length || 0}`;
      if (!confirm(`${counts}\n\n이 기록을 ${authUser.email} 계정으로 가져올까요? 같은 ID의 항목은 구글 계정 기록을 유지합니다.`)) return;

      await snapSave(liveSyncRef.current.data, "기존 동기화 키 가져오기 직전");
      const local = liveSyncRef.current.data;
      const revision = sync.revision;
      const saved = await cloudUpload(accountKey, local, legacy);
      const editedDuringImport = sync.revision !== revision;
      const merged = editedDuringImport ? mergeCloudData(local, liveSyncRef.current.data, saved) : saved;
      liveSyncRef.current.data = merged;
      setData(merged);
      setLegacySyncKey("");
      if (!editedDuringImport) sync.dirty = false;
      try {
        await idbSet(KEY, JSON.stringify(merged));
      } catch (error) {
        return say("구글 계정에 저장했어요. 기기 저장에 실패해 다시 열면 서버 기록을 불러와요.");
      }

      if (!legacyRecordsCopied(saved, legacy)) {
        return say("구글 계정에 저장했어요. 계정 기록과 다른 내용이 있어 기존 코드는 보관했어요.");
      }
      if (!confirm("구글 계정에 동기화했어요. 기존 코드에 저장된 중복 기록을 삭제할까요?\n\n삭제하면 기존 코드로는 이 기록을 불러올 수 없어요.")) {
        return say("✓ 구글 계정에 저장했고 기존 코드의 기록도 보관했어요.");
      }
      try {
        const account = await cloudDownload(accountKey, { remember: false });
        if (!legacyRecordsCopied(account?.data, legacy)) {
          return say("구글 계정 기록이 바뀌어 기존 코드의 기록을 보관했어요.");
        }
        const cleared = await clearLegacyCloudRecords(sourceKey, row);
        say(cleared ? "✓ 구글 계정에 저장했고 기존 코드의 기록을 삭제했어요." : "기존 코드의 기록이 바뀌어 삭제하지 않았어요.");
      } catch (error) {
        say("구글 계정에 저장했어요. 기존 코드의 기록 삭제는 확인하지 못했어요.");
      }
    } catch (error) {
      say(error.message || "기존 기록을 가져오지 못했어요.");
    } finally {
      sync.importing = false;
      setLegacyImportBusy(false);
      if (sync.dirty) {
        clearTimeout(sync.timer);
        sync.timer = setTimeout(() => applyCloudUpload(), 2000);
      }
    }
  };
  const doDownload = async () => {
    if(autoSyncRef.current.dirty||cloudConflict)return say("⚠️ 동기화되지 않은 기기 기록이 있습니다. 먼저 올리기 또는 충돌 해결을 이용해 주세요.");
    const k = syncKey.trim();
    if (!k) return say("먼저 동기화 키를 입력해주세요");
    setSyncBusy(true);
    try {
      if(autoSyncRef.current.dirty&&dataWeight(liveSyncRef.current.data)>0)await snapSave(liveSyncRef.current.data,"클라우드 불러오기 직전");
      const row = await cloudDownload(k);
      if (!row || !row.data || !Array.isArray(row.data.individuals)) {
        say("이 키로 저장된 데이터가 없어요");
        setSyncBusy(false);
        return;
      }
      await saveSyncKey(k);
      const d = row.data;
      persist({
        individuals: d.individuals,
        lines: Array.isArray(d.lines) ? d.lines : [],
        parents: Array.isArray(d.parents) ? d.parents : [],
        customEvents: Array.isArray(d.customEvents) ? d.customEvents : [],
        feedBrands: Array.isArray(d.feedBrands) ? d.feedBrands : [],
      });
      say(`☁︎ 불러왔어요 — 유충 ${d.individuals.length}`);
      setSettingsOpen(false);
    } catch (e) { say("⚠️ 불러오기 실패 — 인터넷을 확인해주세요"); }
    setSyncBusy(false);
  };

  /* ── 라인 통계 ── */
  const larvaeOf = (lineId) => data.individuals.filter((i) => i.lineId === lineId);
  const lineDday = (lineId) => {
    const ds = larvaeOf(lineId).filter((i) => i.status === "유충").map((i) => latestRec(i)?.nextDate).filter(Boolean).map(dday);
    return ds.length ? Math.min(...ds) : null;
  };
  /* 부·모 표기: "수 74.5 관리번호" 형식, 성별 기호를 앞에 색으로 강조 */
  const pairLabel = (L) => {
    const fa = parentById[L.fatherId], mo = parentById[L.motherId];
    if (!fa && !mo) return null;
    const one = (p, male) => (
      <span className="pl-one">
        <b className={male ? "sx-m" : "sx-f"}>{male ? "♂︎" : "♀︎"}</b>
        {p ? <>{num(p.totalLength) ? <span className="pl-sz mono">{n1(num(p.totalLength))}</span> : null} <span className="pl-code mono">{p.code}</span></> : <span className="dim"> 미지정</span>}
      </span>
    );
    return <span className="pl-wrap">{one(fa, true)}<i className="pl-x">×</i>{one(mo, false)}</span>;
  };


  /* ════════ 렌더 ════════ */
  return (
    <div className="app">
      <style>{CSS}</style>
      <datalist id="dl-species">{SPECIES.map((s) => <option key={s} value={s} />)}</datalist>

      {/* ───── 목록 화면 ───── */}
      {view.name === "list" && (
        <>
          <div className="topbar">
            <div>
              <div className="brand">BeetleLog</div>
              <div className="brand-sub">라인 {data.lines.length} · 유충 {data.individuals.length} · 성충 {data.parents.length}</div>
            </div>
          </div>

          {tab === "calendar" && (
            <CalendarView data={data} saveRecords={customEvents => persist({ ...data, customEvents })}
              onOpenLine={(id) => setView({ name: "lineDetail", id })}
              onOpenLarva={(id) => setView({ name: "detail", id })}
              onAddEvent={(ev) => { persist({ ...data, customEvents: [...(data.customEvents || []), { ...ev, id: uid() }] }); say("✓ 일정 추가됨"); }}
              onEditEvent={(id, ev) => { persist({ ...data, customEvents: (data.customEvents || []).map((c) => c.id === id ? { ...c, ...ev, id } : c) }); say("✓ 일정 수정됨"); }}
              onDeleteEvent={(id) => { persist({ ...data, customEvents: (data.customEvents || []).filter((c) => c.id !== id) }); say("일정 삭제됨"); }} />
          )}

          {tab === "lines" && <>
            {(() => {
              const ev = collectEvents(data);
              const due = Object.keys(ev).filter((k) => k <= today() && ev[k].some((e) => e.type === "bottle"))
                .reduce((a, k) => a + ev[k].filter((e) => e.type === "bottle").length, 0);
              const soon = (ev[addDays(today(), 1)] || []).filter((e) => e.type === "bottle").length
                + (ev[addDays(today(), 2)] || []).filter((e) => e.type === "bottle").length;
              if (!due && !soon) return null;
              return (
                <div className="alert" onClick={() => goView({ name: "dueList" }, false)}>
                  <span className="alert-dot" />
                  {due > 0 ? <b>교체할 유충 {due}마리</b> : <b>곧 교체 {soon}마리</b>}
                  {due > 0 && soon > 0 && <span className="dim"> · 2일 내 {soon}마리 더</span>}
                  <span className="alert-go">보기 ›</span>
                </div>
              );
            })()}

            {/* 직접 추가한 일정 중 오늘~3일 내 임박 알림 (기록일 + 알림일 모두) */}
            {(() => {
              const items = [];
              (data.customEvents || []).forEach((c) => {
                if (!c.date) return;
                const dd = dday(c.date);
                if (dd >= 0 && dd <= 3) items.push({ id: c.id + "_d", title: c.title, dd });
                if (c.remindDate) {
                  const rd = dday(c.remindDate);
                  if (rd >= 0 && rd <= 3) items.push({ id: c.id + "_r", title: c.remindTitle || `${c.title} 알림`, dd: rd });
                }
              });
              items.sort((a, b) => a.dd - b.dd);
              if (items.length === 0) return null;
              return items.map((it) => (
                <div key={it.id} className="alert custom" onClick={() => setTab("calendar")}>
                  <span className="alert-dot" style={{ background: "#C2705F" }} />
                  <b>{it.title}</b>
                  <span className="alert-go">{it.dd === 0 ? "오늘" : `D-${it.dd}`} ›</span>
                </div>
              ));
            })()}

            {data.lines.length === 0 && (
              <div className="empty">
                <div className="empty-icon">🪲</div>
                <div className="empty-t">첫 라인을 만들어보세요</div>
                <div className="empty-d">라인 = ♂︎ 종충 × ♀︎ 종충 조합이에요.<br />성충 탭에서 종충을 먼저 등록한 뒤<br />+ 버튼으로 라인을 만들고 유충을 일괄 추가하세요.</div>
              </div>
            )}

            {data.lines.length > 1 && (
              <div className="order-bar">
                <button className={"btn tiny" + (orderEdit ? " primary" : "")} onClick={() => setOrderEdit(!orderEdit)}>
                  {orderEdit ? "✓ 순서 편집 완료" : "↕ 순서 편집"}
                </button>
              </div>
            )}

            <YearNav value={lineYear} onChange={(y) => { setLineYear(y); setOrderEdit(false); }}
              count={data.lines.filter((l) => itemYear(l) === lineYear).length} />

            <Sortable items={byOrder(data.lines.filter((l) => itemYear(l) === lineYear))} editing={orderEdit} onReorder={(ids) => {
              const idx = Object.fromEntries(ids.map((id, i) => [id, i]));
              persist({ ...data, lines: data.lines.map((l) => ({ ...l, ord: idx[l.id] })) });
              say("순서가 바뀌었어요");
            }}>{(L) => {
              const kids = larvaeOf(L.id);
              const cnt = STATUSES.map((s) => [s, kids.filter((i) => i.status === s).length]).filter(([, n]) => n > 0);
              const dd = lineDday(L.id);
              const avgOf = (sexKey) => {
                const ws = kids.filter(isActive).filter((i) => sexKey === "수" ? i.sex?.includes("수") : sexKey === "암" ? i.sex?.includes("암") : !i.sex?.includes("수") && !i.sex?.includes("암"))
                  .map((i) => num(latestRec(i)?.weight)).filter(Boolean);
                return ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : null;
              };
              const avgM = avgOf("수"), avgF = avgOf("암"), avgU = avgOf("미");
              return (
                <div key={L.id} className="card" onClick={() => goView({ name: "lineDetail", id: L.id }, false)}>
                  <div className="card-l">
                    <div className="tagrow">
                      <span className="tag mono">{L.code}</span>
                      {L.gen && <span className="chip gen mono">{L.gen}</span>}
                      {dd != null && <span className={"chip dd" + ddClass(dd)}>{dd <= 0 ? `교체 D+${-dd}` : `교체 D-${dd}`}</span>}
                    </div>
                    <div className="card-sub">{[L.species, L.origin].filter(Boolean).join(" · ") || "정보 미입력"}</div>
                    {pairLabel(L) && <div className="card-pair">{pairLabel(L)}</div>}
                    <div className="card-val mono" style={{ fontSize: 17 }}>
                      {kids.length ? <>{kids.length}<small>마리</small></> : <span className="dim">유충 없음</span>}
                    </div>
                    {(avgM || avgF || avgU) && (
                      <div className="avg-row">
                        {avgM && <span className="avg-m"><span className="sx-m">♂︎</span> 평균 {n1(avgM)}g</span>}
                        {avgF && <span className="avg-f"><span className="sx-f">♀︎</span> 평균 {n1(avgF)}g</span>}
                        {avgU && <span className="avg-u">미구분 {n1(avgU)}g</span>}
                      </div>
                    )}
                    {cnt.length > 0 && (
                      <div className="lstat">
                        {cnt.map(([s, n]) => <span key={s} style={{ color: STATUS_COLOR[s] }}>{s} {n}</span>)}
                      </div>
                    )}
                  </div>
                </div>
              );
            }}</Sortable>
          </>}

          {tab === "parents" && <>
            {data.parents.length === 0 && (
              <div className="empty">
                <div className="empty-icon">🪲</div>
                <div className="empty-t">성충을 등록해보세요</div>
                <div className="empty-d">부모 개체를 먼저 등록해두면<br />라인 생성 시 혈통·산지가 자동으로 채워져요.</div>
              </div>
            )}
            {data.parents.length > 0 && (() => {
              /* 연도로 먼저 거른 뒤, 폴더 기준(종/혈통)으로 그룹핑. 미입력은 '미지정'으로 */
              const yearPool = data.parents.filter((p) => itemYear(p) === parentYear);
              const byLabel = folderBy === "line" ? "혈통" : "종";
              const noneKey = byLabel + " 미지정";
              const groups = {};
              yearPool.forEach((p) => {
                const key = (folderBy === "line" ? (p.line || "") : (p.species || "")).trim() || noneKey;
                (groups[key] = groups[key] || []).push(p);
              });
              const groupNames = Object.keys(groups).sort((a, b) => {
                if (a === noneKey) return 1;
                if (b === noneKey) return -1;
                return a.localeCompare(b, "ko");
              });

              /* 종을 선택하지 않았으면 → 폴더 목록 */
              if (!speciesFolder || !groups[speciesFolder]) {
                return (
                  <>
                    <YearNav value={parentYear} onChange={(y) => { setParentYear(y); setSpeciesFolder(null); setOrderEdit(false); }}
                      count={yearPool.length} />
                    <div className="view-toggle">
                      <button className={"vt-btn" + (folderBy === "species" ? " on" : "")} onClick={() => { setFolderBy("species"); setSpeciesFolder(null); }}>종별</button>
                      <button className={"vt-btn" + (folderBy === "line" ? " on" : "")} onClick={() => { setFolderBy("line"); setSpeciesFolder(null); }}>혈통별</button>
                    </div>
                  <div className="sp-grid">
                    {groupNames.map((gname) => {
                      const list = groups[gname];
                      const males = list.filter((p) => p.sex.includes("수")).length;
                      const females = list.filter((p) => p.sex.includes("암")).length;
                      const alive = list.filter((p) => p.status !== "사망").length;
                      return (
                        <div key={gname} className="sp-card" onClick={() => setSpeciesFolder(gname)}>
                          <div className="sp-card-l">
                            <div className="sp-name serif" title={gname}>{gname}</div>
                            <div className="sp-meta">{list.length}마리 · ♂︎{males} ♀︎{females}</div>
                          </div>
                          <div className="sp-go">보기 ›</div>
                        </div>
                      );
                    })}
                  </div>
                  </>
                );
              }

              /* 종을 선택했으면 → 그 종의 성충 리스트 */
              const list = groups[speciesFolder].sort((a, b) => {
                const ad = a.status === "사망" ? 1 : 0, bd = b.status === "사망" ? 1 : 0;
                if (ad !== bd) return ad - bd;
                return a.code.localeCompare(b.code, "ko", { numeric: true });
              });
              const males = list.filter((p) => p.sex.includes("수")).length;
              const females = list.filter((p) => p.sex.includes("암")).length;
              return (
                <>
                  <div className="sp-back" onClick={() => setSpeciesFolder(null)}>‹ {folderBy === "line" ? "혈통" : "종"} 목록</div>
                  <div className="grp-head">
                    <span className="grp-name serif">{speciesFolder}</span>
                    <span className="grp-cnt">{list.length}마리 · ♂︎{males} ♀︎{females}</span>
                  </div>
                  {list.length > 1 && (
                    <div className="order-bar">
                      <button className={"btn tiny" + (orderEdit ? " primary" : "")} onClick={() => setOrderEdit(!orderEdit)}>
                        {orderEdit ? "✓ 순서 편집 완료" : "↕ 순서 편집"}
                      </button>
                    </div>
                  )}
                  <Sortable items={byOrder(list)} editing={orderEdit} onReorder={(ids) => {
                    const idx = Object.fromEntries(ids.map((id, i) => [id, i]));
                    persist({ ...data, parents: data.parents.map((x) => (idx[x.id] != null ? { ...x, ord: idx[x.id] } : x)) });
                    say("순서가 바뀌었어요");
                  }}>{(p) => {
                    const myLines = data.lines.filter((l) => l.fatherId === p.id || l.motherId === p.id).length;
                    const dead = p.status === "사망";
                    return (
                      <div key={p.id} className={"card" + (dead ? " dead" : "")} onClick={() => goView({ name: "parentDetail", id: p.id }, false)}>
                        <div className="card-l">
                          <div className="tagrow">
                            <span className={"tag mono" + (dead ? " strike" : "")}>{p.code}</span>
                            <span className={p.sex.includes("수") ? "sx-m" : "sx-f"}>{p.sex.includes("수") ? "♂︎" : "♀︎"}</span>
                            {p.gen && <span className="chip gen mono">{p.gen}</span>}
                            {dead && <span className="chip" style={{ color: "#9A9088", borderColor: "#9A908855" }}>사망</span>}
                          </div>
                          <div className="card-sub">{[p.line, p.origin].filter(Boolean).join(" · ") || "정보 미입력"}</div>
                          <div className="card-val mono">
                            {num(p.totalLength) ? <>{n1(num(p.totalLength))}<small>mm</small></> : <span className="dim">사이즈 미입력</span>}
                            {myLines > 0 && <em> 라인 {myLines}</em>}
                          </div>
                        </div>
                        <SpeciesPhoto photo={p.photo} species={p.species} sex={p.sex} className="card-thumb" />
                      </div>
                    );
                  }}</Sortable>
                </>
              );
            })()}
          </>}

          {tab !== "calendar" && (
            <button className="fab" onClick={() => setModal(tab === "parents" ? { type: "parent" } : { type: "line" })}>＋</button>
          )}
        </>
      )}

      {/* ───── 라인 상세 ───── */}
      {/* ───── 교체 대상 유충 목록 ───── */}
      {view.name === "dueList" && (() => {
        /* 예정일이 지났거나 3일 내인 유충 (가까운 순) */
        const items = data.individuals
          .filter((i) => i.status === "유충")
          .map((i) => ({ ind: i, next: latestRec(i)?.nextDate }))
          .filter((x) => x.next && dday(x.next) <= 3)
          .sort((a, b) => dday(a.next) - dday(b.next));
        const over = items.filter((x) => dday(x.next) <= 0).length;
        return (
          <>
            <div className="topbar">
              <button className="hbtn" onClick={() => goView({ name: "list" }, true)}>‹ 목록</button>
              <div className="mtitle">교체할 유충</div>
              <span style={{ width: 44 }} />
            </div>
            <div className="d-sub">
              {items.length}마리{over > 0 && <> · <b style={{ color: "var(--red)" }}>{over}마리 지남</b></>}
            </div>
            {items.length === 0 && (
              <div className="empty"><div className="empty-t">교체할 유충이 없어요</div>
                <div className="empty-d">예정일이 다가오면 여기에 표시돼요.</div></div>
            )}
            {items.map(({ ind }) => (
              <LarvaCard key={ind.id} ind={ind} lineCode={(lineById[ind.lineId] || {}).code}
                onOpen={() => goView({ name: "detail", id: ind.id }, false)}
                onBottle={() => setModal({ type: "bottle", indId: ind.id })} />
            ))}
            <div style={{ height: 40 }} />
          </>
        );
      })()}

      {view.name === "lineDetail" && curL && (() => {
        const L = curL;
        const kids = larvaeOf(L.id).sort((a, b) => {
          const ad = a.status === "사망" ? 1 : 0, bd = b.status === "사망" ? 1 : 0;
          if (ad !== bd) return ad - bd;
          return a.code.localeCompare(b.code, "ko", { numeric: true });
        });
        const shown = kids.filter((i) => filter === "전체" || i.status === filter);
        const counts = STATUSES.reduce((a, s) => ({ ...a, [s]: kids.filter((i) => i.status === s).length }), {});
        /* 성별별 기대주(👑): 살아있는 개체 중 우화한 게 있으면 총장 최대, 없으면 유충무게 최대 */
        const topOf = (sexKey) => {
          const pool = kids.filter((i) => isActive(i) && i.sex && i.sex.includes(sexKey));
          if (pool.length === 0) return null;
          const eclosed = pool.filter((i) => num(i.eclosion?.totalLength));
          if (eclosed.length) {
            return eclosed.reduce((best, i) => (num(i.eclosion.totalLength) > num(best.eclosion.totalLength) ? i : best)).id;
          }
          const weighed = pool.filter((i) => maxWeight(i));
          if (weighed.length) {
            return weighed.reduce((best, i) => (maxWeight(i) > maxWeight(best) ? i : best)).id;
          }
          return null;
        };
        const crownM = topOf("수"), crownF = topOf("암");
        return (
          <>
            <div className="topbar">
              <button className="hbtn" onClick={() => { setFilter("전체"); goView({ name: "list" }, true); }}>‹ 목록</button>
              <div className="tagrow"><span className="tag mono big">{L.code}</span></div>
              <button className="hbtn" onClick={() => setModal({ type: "line", editId: L.id })}>수정</button>
            </div>
            <div className="d-sub">{[L.species, L.gen, L.origin].filter(Boolean).join(" · ")}</div>

            {/* 부·모 종충 정보 카드 */}
            <LineParentCard p={parentById[L.fatherId]} role="부"
              onOpen={() => parentById[L.fatherId] && goView({ name: "parentDetail", id: L.fatherId }, false)} />
            <LineParentCard p={parentById[L.motherId]} role="모"
              onOpen={() => parentById[L.motherId] && goView({ name: "parentDetail", id: L.motherId }, false)} />

            <div className="p-t lt">라인 정보</div>
            <div className="panel">
              <div className="meas mono">
                {L.pairDate && <span>페어링 <b>{shortDate(L.pairDate)}</b></span>}
                {L.setDate && <span>셋팅 <b>{shortDate(L.setDate)}</b></span>}
                {L.breakdownDate && <span>해체 <b>{shortDate(L.breakdownDate)}</b></span>}
                {L.setDate && !L.breakdownDate && <span className="dim">해체 예정 <b>{shortDate(addDays(L.setDate, 30))}</b></span>}
                {!L.pairDate && !L.setDate && !L.breakdownDate && <span className="dim">라인 정보 미입력 — 우측 상단 '수정'</span>}
              </div>
              {L.memo && <div className="r-memo">{L.memo}</div>}
            </div>

            <LineSexStats kids={kids} />
            <LineWeightChart kids={kids} />

            <div className="acts">
              <button className="btn primary" onClick={() => setModal({ type: "larvaAdd", lineId: L.id })}>+ 유충 추가</button>
              {kids.some((i) => i.status === "유충") && (
                <button className="btn" onClick={() => setModal({ type: "bulkBottle", lineId: L.id })}>+ 일괄 교체</button>
              )}
            </div>

            {kids.length > 0 && (
              <div className="filters">
                {["전체", ...STATUSES.filter((s) => counts[s] > 0)].map((s) => (
                  <button key={s} className={"fchip" + (filter === s ? " on" : "")} onClick={() => setFilter(s)}
                    style={filter === s && s !== "전체" ? { borderColor: STATUS_COLOR[s], color: STATUS_COLOR[s] } : {}}>
                    {s}{s !== "전체" ? ` ${counts[s]}` : ` ${kids.length}`}
                  </button>
                ))}
              </div>
            )}

            {kids.length === 0 && (
              <div className="empty sm"><div className="empty-d">아직 유충이 없어요.<br />+ 유충 추가로 한 번에 여러 마리를 등록할 수 있어요.</div></div>
            )}

            {shown.map((ind) => (
              <LarvaCard key={ind.id} ind={ind} crownM={crownM} crownF={crownF}
                onOpen={() => goView({ name: "detail", id: ind.id }, false)}
                onBottle={() => setModal({ type: "bottle", indId: ind.id })} />
            ))}

            <div style={{ marginTop: 18, textAlign: "center" }}>
              <ConfirmBtn className="btn danger sm" label={`라인 삭제${kids.length ? ` (유충 ${kids.length}마리 포함)` : ""}`}
                onConfirm={() => {
                  persist({ ...data, lines: data.lines.filter((l) => l.id !== L.id), individuals: data.individuals.filter((i) => i.lineId !== L.id) });
                  setFilter("전체"); setView({ name: "list" }); say("라인이 삭제됐어요");
                }} />
            </div>
            <div style={{ height: 40 }} />
          </>
        );
      })()}

      {/* ───── 성충 상세 (분양카드) ───── */}
      {view.name === "parentDetail" && curP && (() => {
        const p = curP;
        const myLines = data.lines.filter((l) => l.fatherId === p.id || l.motherId === p.id);
        return (
          <>
            <div className="topbar">
              <button className="hbtn" onClick={() => goView({ name: "list" }, true)}>‹ 목록</button>
              <div className="tagrow"><span className="tag mono big">{p.code}</span></div>
              <button className="hbtn" onClick={() => setModal({ type: "parent", editId: p.id })}>수정</button>
            </div>

            <div className="bcard">
              <SpeciesPhoto photo={p.photo} species={p.species} sex={p.sex} className="bc-photo" />
              <div className="bc-head serif">BREEDING CARD</div>
              <div className="bc-species serif">{p.species || "종 미입력"}</div>
              <div className="bc-sub">{[p.line, p.gen, p.origin, p.sex].filter(Boolean).join(" · ")}</div>
              {p.status === "사망" && <div className="bc-dead">사망 · 계보 보존</div>}
              {p.bornLineId && lineById[p.bornLineId] && (() => {
                const bl = lineById[p.bornLineId];
                const gf = parentById[bl.fatherId], gm = parentById[bl.motherId];
                return (
                  <div className="bc-lineage">
                    출신 <b>{bl.code}</b>
                    {(gf || gm) && <> · {gf ? gf.code : "?"}♂︎ × {gm ? gm.code : "?"}♀︎</>}
                  </div>
                );
              })()}
              {(p.sireId && parentById[p.sireId]) || (p.damId && parentById[p.damId]) ? (
                <div className="bc-lineage">
                  부모 {p.sireId && parentById[p.sireId] ? `${parentById[p.sireId].code}♂︎` : "?♂︎"} × {p.damId && parentById[p.damId] ? `${parentById[p.damId].code}♀︎` : "?♀︎"}
                </div>
              ) : null}
              <div className="bc-line" />
              {(() => {
                /* 체장·우화일은 기본 표시, 나머지는 값이 있을 때만 */
                const ratio = num(p.totalLength) && num(p.jawLength) ? n1(num(p.jawLength) / num(p.totalLength) * 100) + "%" : null;
                const cells = [
                  ["체장", num(p.totalLength) ? n1(num(p.totalLength)) + "mm" : "—"],
                  num(p.jawLength) && ["턱 길이", n1(num(p.jawLength)) + "mm"],
                  num(p.headWidth) && ["두폭", n1(num(p.headWidth)) + "mm"],
                  num(p.thoraxWidth) && ["흉폭", n1(num(p.thoraxWidth)) + "mm"],
                  ratio && ["턱 비율", ratio],
                  num(p.jawWidth) && ["악폭", n1(num(p.jawWidth)) + "mm"],
                  num(p.jawThick) && ["악후", n1(num(p.jawThick)) + "mm"],
                  ["우화일", p.eclosionDate ? shortDate(p.eclosionDate) : "—"],
                ].filter(Boolean);
                return (
                  <div className="bc-grid">
                    {cells.map(([k, v]) => (
                      <div key={k}><div className="s-l">{k}</div><div className="s-v mono">{v}</div></div>
                    ))}
                  </div>
                );
              })()}
              {(p.source || p.memo) && <div className="bc-line" />}
              {p.source && <div className="bc-foot">입수처 · {p.source}</div>}
              {p.memo && <div className="bc-foot">{p.memo}</div>}
              <div className="bc-qr">QR 인증카드는 웹사이트 오픈 시 제공 예정</div>
            </div>

            {/* 사육 이력 표 (라벨지 스타일) */}
            <div className="p-t lt" style={{ display: "flex", alignItems: "center" }}>
              사육 이력 {(p.growthRecords || []).length ? `· ${p.growthRecords.length}건` : ""}
              <button className="btn tiny" style={{ marginLeft: "auto" }} onClick={() => setModal({ type: "growthRow", parentId: p.id })}>+ 추가</button>
            </div>
            {(p.growthRecords || []).length === 0 ? (
              <div className="empty sm"><div className="empty-d">사육 이력이 없어요.<br />+ 추가로 교체/측정 기록을 직접 넣거나,<br />나중에 유충이 우화하면 자동으로 채워져요.</div></div>
            ) : (
              <div className="dtable">
                <div className="dt-head">
                  <span className="dt-date">날짜</span>
                  <span className="dt-feed">먹이/병</span>
                  <span className="dt-w">무게</span>
                </div>
                {[...p.growthRecords].sort((a, b) => (a.date < b.date ? -1 : 1)).map((r) => (
                  <div key={r.id} className="dt-row" onClick={() => setModal({ type: "growthRow", parentId: p.id, editId: r.id, initial: r })}>
                    <span className="dt-date mono">{shortDate(r.date)}{r.instar && <em className="dt-ins">{r.instar}</em>}</span>
                    <span className="dt-feed">{[r.feedBrand || r.feedType, ccLabel(r.bottleSize), r.pudding ? "푸딩컵" : ""].filter(Boolean).join(" · ")}</span>
                    <span className="dt-w mono">{num(r.weight) ? n1(num(r.weight)) + "g" : "—"}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="p-t lt">이 성충의 라인 {myLines.length ? `· ${myLines.length}개` : ""}</div>
            {myLines.length === 0 && (
              <div className="empty sm"><div className="empty-d">이 성충으로 만든 라인이 아직 없어요.<br />라인 탭에서 + 버튼으로 조합을 만들어보세요.</div></div>
            )}
            {myLines.map((L) => {
              const kids = larvaeOf(L.id);
              return (
                <div key={L.id} className="card" onClick={() => goView({ name: "lineDetail", id: L.id }, false)}>
                  <div className="card-l">
                    <div className="tagrow"><span className="tag mono">{L.code}</span></div>
                    <div className="card-sub">{[L.species, L.origin].filter(Boolean).join(" · ")}</div>
                    {pairLabel(L) && <div className="card-pair">{pairLabel(L)}</div>}
                    <div className="card-val mono" style={{ fontSize: 17 }}>{kids.length}<small>마리</small></div>
                  </div>
                </div>
              );
            })}

            <div style={{ marginTop: 18 }}>
              {p.status === "사망" ? (
                <button className="btn ghost sm" style={{ width: "100%", marginBottom: 10 }}
                  onClick={() => { persist({ ...data, parents: data.parents.map((x) => x.id === p.id ? { ...x, status: "생존" } : x) }); say("사망 처리를 해제했어요"); }}>
                  ↩ 사망 처리 해제
                </button>
              ) : (
                <div style={{ marginBottom: 10 }}>
                  <ConfirmBtn className="btn sm" label="✕ 사망 처리 (정보는 계보에 보존)"
                    onConfirm={() => { persist({ ...data, parents: data.parents.map((x) => x.id === p.id ? { ...x, status: "사망" } : x) }); say("사망 처리됐어요 — 계보 정보는 유지돼요"); }} />
                </div>
              )}
              <div style={{ textAlign: "center" }}>
                <ConfirmBtn className="btn danger sm" label="이 성충 완전 삭제"
                  onConfirm={() => { persist({ ...data, parents: data.parents.filter((x) => x.id !== p.id) }); setView({ name: "list" }); say("성충이 삭제됐어요"); }} />
              </div>
            </div>
            <div style={{ height: 40 }} />
          </>
        );
      })()}

      {/* ───── 유충 상세 ───── */}
      {view.name === "detail" && cur && (() => {
        const L = lineById[cur.lineId] || {};
        const recs = sortedRecs(cur);
        const mw = maxWeight(cur), red = reduction(cur), ld = larvaDays(cur);
        return (
          <>
            <div className="topbar">
              <button className="hbtn" onClick={() => goView(L.id ? { name: "lineDetail", id: L.id } : { name: "list" }, true)}>‹ {L.code || "목록"}</button>
              <div className="tagrow">
                <span className="tag mono big">{cur.code}</span>
                <span className="chip" style={{ color: STATUS_COLOR[cur.status], borderColor: STATUS_COLOR[cur.status] + "55" }}>{cur.status}</span>
              </div>
              <button className="hbtn" onClick={() => setModal({ type: "larvaEdit", indId: cur.id })}>수정</button>
            </div>
            <div className="d-sub">{[L.code, L.species, cur.sex !== "미구분" ? cur.sex : null].filter(Boolean).join(" · ")}</div>

            <div className="stats">
              <div className="stat"><div className="s-l">최대 유충무게</div><div className="s-v mono">{mw ? n1(mw) + "g" : "—"}</div></div>
              <div className="stat"><div className="s-l">번데기 무게</div><div className="s-v mono">{num(cur.pupation?.pupaWeight) ? n1(num(cur.pupation.pupaWeight)) + "g" : "—"}</div></div>
              <div className="stat"><div className="s-l">성충 총장</div><div className="s-v mono">{num(cur.eclosion?.totalLength) ? n1(num(cur.eclosion.totalLength)) + "mm" : "—"}</div></div>
              <div className="stat hl"><div className="s-l">환원율</div><div className="s-v mono">{red ? n2(red) : "—"}</div></div>
              <div className="stat"><div className="s-l">두폭</div><div className="s-v mono">{lastHeadWidth(cur) ? n1(lastHeadWidth(cur)) + "mm" : "—"}</div></div>
              <div className="stat"><div className="s-l">유충 기간{ld != null && !larvaDaysDone(cur) ? " (진행)" : ""}</div><div className="s-v mono">{ld != null ? ld + "일" : "—"}</div></div>
            </div>

            {sortedRecs(cur).filter((r) => num(r.weight)).length >= 2 && (
              <div className="panel"><div className="p-t">성장 곡선</div><Spark ind={cur} w={300} h={64} big /></div>
            )}

            <div className="acts">
              <button className="btn primary" onClick={() => setModal({ type: "bottle", indId: cur.id })}>+ 교체</button>
              <button className="btn" onClick={() => setModal({ type: "pupation", indId: cur.id })}>{cur.pupation ? "용화 수정" : "용화 기록"}</button>
              <button className="btn" onClick={() => setModal({ type: "eclosion", indId: cur.id })}>{cur.eclosion ? "우화 수정" : "우화 기록"}</button>
            </div>

            {/* 개체 특이사항 — 눌러서 켜고 끄기 */}
            <div className="chiprow" style={{ marginBottom: 16 }}>
              {["원더링", "성장불량"].map((fl) => {
                const on = (cur.flags || []).includes(fl);
                return (
                  <button key={fl} className={"chipbtn" + (on ? " on" : "")}
                    onClick={() => {
                      const now = cur.flags || [];
                      const next = on ? now.filter((x) => x !== fl) : [...now, fl];
                      updateInd(cur.id, fl === "성장불량" ? growthFlagPatch(cur, on ? null : "unknown") : { flags: next });
                      say(on ? `${fl} 해제` : `${fl} 표시됨`);
                    }}>{on ? "✓ " : "+ "}{fl}</button>
                );
              })}
              {hasFlag(cur, "성장불량") && (
                <label>성장불량 원인{" "}
                  <select className="in" aria-label="성장불량 원인" value={cur.growthIssueCause || "unknown"}
                    onChange={e => { updateInd(cur.id, growthFlagPatch(cur, e.target.value)); say("성장불량 원인을 저장했어요"); }}>
                    {Object.entries(GROWTH_CAUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              )}
            </div>

            {cur.eclosion && (
              cur.promotedToParentId && data.parents.find((p) => p.id === cur.promotedToParentId) ? (
                <button className="btn sm" style={{ width: "100%", marginBottom: 16, borderColor: "#A8884F66", color: "#937640" }}
                  onClick={() => goView({ name: "parentDetail", id: cur.promotedToParentId }, false)}>
                  🪲 등록된 성충 보기 ›
                </button>
              ) : (
                <button className="btn primary sm" style={{ width: "100%", marginBottom: 16 }}
                  onClick={() => promoteToParent(cur)}>
                  ⬆ 성충으로 등록 (사육 이력 자동 이관)
                </button>
              )
            )}

            {(cur.status === "사망" || cur.status === "분양") ? (
              <button className="btn ghost sm" style={{ width: "100%", marginBottom: 16 }}
                onClick={() => { updateInd(cur.id, { status: "유충" }); say(`${cur.status} 처리를 해제했어요`); }}>
                ↩ {cur.status} 처리 해제 (유충으로 되돌리기)
              </button>
            ) : (
              <div className="row" style={{ marginBottom: 16 }}>
                <ConfirmBtn className="btn danger sm" label="✕ 사망 처리"
                  onConfirm={() => { updateInd(cur.id, { status: "사망" }); say("사망 처리됐어요"); }} />
                <ConfirmBtn className="btn sm" label="→ 분양 처리"
                  onConfirm={() => { updateInd(cur.id, { status: "분양" }); say("분양 처리됐어요"); }} />
              </div>
            )}

            {cur.eclosion && (
              <div className="panel" role="button" tabIndex={0} aria-label="우화 기록 수정" style={{cursor:"pointer"}}
                onClick={() => setModal({ type: "eclosion", indId: cur.id })}
                onKeyDown={e => { if(e.key==="Enter"||e.key===" "){e.preventDefault();setModal({ type: "eclosion", indId: cur.id });} }}>
                <div className="p-t">우화{cur.eclosion.date ? " " + cur.eclosion.date : ""}{cur.eclosion.defect && <span className="warn"> 우화부전</span>} <span style={{float:"right",fontSize:12,opacity:.7}}>수정 ›</span></div>
                <div className="meas mono">
                  {[["총장", cur.eclosion.totalLength], ["턱", cur.eclosion.jawLength], ["악폭", cur.eclosion.jawWidth], ["악후", cur.eclosion.jawThick], ["두폭", cur.eclosion.headWidth], ["흉폭", cur.eclosion.thoraxWidth], ["배", cur.eclosion.abdomenLength]]
                    .filter(([, v]) => num(v)).map(([k, v]) => <span key={k}>{k} <b>{v}</b>mm</span>)}
                </div>
                {cur.eclosion.memo && <div className="r-memo">{cur.eclosion.memo}</div>}
              </div>
            )}
            {cur.pupation && (
              <div className="panel" role="button" tabIndex={0} aria-label="용화 기록 수정" style={{cursor:"pointer"}}
                onClick={() => setModal({ type: "pupation", indId: cur.id })}
                onKeyDown={e => { if(e.key==="Enter"||e.key===" "){e.preventDefault();setModal({ type: "pupation", indId: cur.id });} }}>
                <div className="p-t">용화 <span style={{float:"right",fontSize:12,opacity:.7}}>수정 ›</span></div>
                <div className="meas mono">
                  {cur.pupation.prepupaDate && <span>전용 <b>{shortDate(cur.pupation.prepupaDate)}</b></span>}
                  {cur.pupation.pupaDate && <span>용화 <b>{shortDate(cur.pupation.pupaDate)}</b></span>}
                  {num(cur.pupation.pupaWeight) && <span>번데기 <b>{cur.pupation.pupaWeight}</b>g</span>}
                </div>
                {cur.pupation.memo && <div className="r-memo">{cur.pupation.memo}</div>}
              </div>
            )}

            <div className="p-t lt">교체 기록 {recs.length ? `· ${recs.length}회` : ""}</div>
            {recs.length === 0 && <div className="empty sm"><div className="empty-d">아직 기록이 없어요. + 교체로 첫 기록을 남겨보세요.</div></div>}
            {recs.map((r, idx) => {
              const prev = recs[idx - 1];
              const d = num(r.weight) && num(prev?.weight) ? num(r.weight) - num(prev.weight) : null;
              const isLast = idx === recs.length - 1;
              /* 이 병을 먹은 기간 = 이 기록일 ~ 다음 교체일 (마지막 병은 오늘까지 진행 중) */
              const next = recs[idx + 1];
              const eaten = next ? daysBetween(r.date, next.date)
                : (cur.status === "유충" ? daysBetween(r.date, today()) : null);
              const eating = !next && cur.status === "유충";
              return (
                <div key={r.id} className="rec" onClick={() => setModal({ type: "bottle", indId: cur.id, editId: r.id, initial: r })}>
                  <div className="r-top">
                    <span className="mono r-date">{r.date}</span>
                    {r.instar && <span className="r-ins">{r.instar}</span>}
                    {eaten != null && eaten >= 0 && (
                      <span className={"r-gap" + (eating ? " on" : "")}>{eating ? `${eaten}일째 섭식 중` : `${eaten}일 섭식`}</span>
                    )}
                    {num(r.weight) && <span className="mono r-w">{n1(num(r.weight))}g{d != null && <em className={d >= 0 ? "up" : "down"}> {d >= 0 ? "▲" : "▼"}{n1(Math.abs(d))}</em>}</span>}
                  </div>
                  <div className="r-mid">{[r.feedType, r.feedBrand, ccLabel(r.bottleSize), r.pudding ? "푸딩컵" : null, num(r.headWidth) ? `두폭 ${r.headWidth}` : null].filter(Boolean).join(" · ")}</div>
                  {r.photo && <img src={r.photo} alt="" className="r-photo" onClick={(e) => { e.stopPropagation(); setModal({ type: "photo", src: r.photo }); }} />}
                  {(r.flags || []).length > 0 && (
                    <div className="flag-show">
                      {r.flags.map((fl) => <span key={fl} className="flag-tag">{fl}</span>)}
                    </div>
                  )}
                  {r.nextDate && (
                    <div className="r-next">
                      다음 예정 <b className="mono">{r.nextDate}</b>{isLast && cur.status === "유충" && <span className="dim"> ({dday(r.nextDate) <= 0 ? `${-dday(r.nextDate)}일 지남` : `D-${dday(r.nextDate)}`})</span>}
                    </div>
                  )}
                  {r.memo && <div className="r-memo">{r.memo}</div>}
                </div>
              );
            })}

            <div className="p-t lt" onClick={() => setInfoOpen(!infoOpen)} style={{ cursor: "pointer" }}>기본 정보 {infoOpen ? "▾" : "▸"}</div>
            {infoOpen && (
              <div className="panel">
                <div className="kv">
                  {[["라인", L.code], ["종", L.species], ["산지", L.origin],
                    ["♂︎ 종충", parentById[L.fatherId] ? `${parentById[L.fatherId].code}${num(parentById[L.fatherId].totalLength) ? ` / ${parentById[L.fatherId].totalLength}mm` : ""}` : ""],
                    ["♀︎ 종충", parentById[L.motherId] ? `${parentById[L.motherId].code}${num(parentById[L.motherId].totalLength) ? ` / ${parentById[L.motherId].totalLength}mm` : ""}` : ""],
                    ["해체일", L.breakdownDate],
                    ["페어링일", L.pairDate], ["메모", cur.memo],
                  ].filter(([, v]) => v).map(([k, v]) => <div key={k} className="kv-row"><span className="kv-k">{k}</span><span className="kv-v">{v}</span></div>)}
                </div>
              </div>
            )}
            <div style={{ marginTop: 22, textAlign: "center" }}>
              <ConfirmBtn className="btn danger sm" label="이 유충 삭제"
                onConfirm={() => { const lid = cur.lineId; persist({ ...data, individuals: data.individuals.filter((i) => i.id !== cur.id) }); setView(lid ? { name: "lineDetail", id: lid } : { name: "list" }); say("삭제됐어요"); }} />
            </div>
            <div style={{ height: 40 }} />
          </>
        );
      })()}

      {/* ───── 모달 ───── */}
      {modal?.type === "parent" && (
        <ParentForm
          initial={modal.editId ? data.parents.find((p) => p.id === modal.editId) : null}
          existingCodes={data.parents.map((p) => p.code)}
          allParents={data.parents}
          preset={!modal.editId ? {
            year: parentYear,
            ...(speciesFolder && !speciesFolder.endsWith("미지정")
              ? (folderBy === "line" ? { line: speciesFolder } : { species: speciesFolder }) : {}),
          } : null}
          onSave={saveParent} onClose={() => setModal(null)} />
      )}
      {modal?.type === "growthRow" && (
        <GrowthRowForm initial={modal.initial || null} brands={data.feedBrands} individuals={data.individuals} onSave={saveGrowthRow} onClose={() => setModal(null)}
          onDelete={modal.editId ? deleteGrowthRow : null} />
      )}
      {modal?.type === "line" && (
        <LineForm
          initial={modal.editId ? data.lines.find((l) => l.id === modal.editId) : null}
          defaultYear={lineYear}
          parents={data.parents}
          existingCodes={data.lines.map((l) => l.code)}
          hasLarvae={modal.editId ? larvaeOf(modal.editId).length > 0 : false}
          onRenumber={() => setModal({ type: "renumber", lineId: modal.editId })}
          onSave={saveLine} onClose={() => setModal(null)} />
      )}
      {modal?.type === "larvaAdd" && (
        <LarvaAddForm
          line={lineById[modal.lineId]}
          existingCodes={larvaeOf(modal.lineId).map((i) => i.code)}
          onSave={addLarvae} onClose={() => setModal(null)} />
      )}
      {modal?.type === "bulkBottle" && (
        <BulkBottleForm
          larvae={larvaeOf(modal.lineId)}
          brands={data.feedBrands}
          individuals={data.individuals}
          onSave={saveBulkBottle} onClose={() => setModal(null)} />
      )}
      {modal?.type === "renumber" && (
        <RenumberForm
          line={lineById[modal.lineId]}
          larvae={larvaeOf(modal.lineId)}
          onSave={saveRenumber} onClose={() => setModal(null)} />
      )}
      {modal?.type === "larvaEdit" && (
        <LarvaEditForm
          initial={data.individuals.find((i) => i.id === modal.indId)}
          lines={data.lines}
          onSave={saveLarvaEdit} onClose={() => setModal(null)} />
      )}
      {modal?.type === "photo" && (
        <div className="overlay" onClick={() => setModal(null)} style={{ alignItems: "center" }}>
          <img src={modal.src} alt="" className="photo-full" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
      {modal?.type === "bottle" && (
        <BottleForm initial={modal.initial || null} brands={data.feedBrands} individuals={data.individuals} onSave={saveBottle} onClose={() => setModal(null)}
          onDelete={modal.editId ? () => {
            persist({ ...data, individuals: data.individuals.map((i) => i.id !== modal.indId ? i : { ...i, bottleRecords: i.bottleRecords.filter((r) => r.id !== modal.editId) }) });
            setModal(null); say("기록이 삭제됐어요");
          } : null} />
      )}
      {modal?.type === "pupation" && (
        <PupationForm initial={data.individuals.find((i) => i.id === modal.indId)?.pupation} onSave={savePupation} onCancelRecord={cancelPupationRecord} onClose={() => setModal(null)} />
      )}
      {modal?.type === "eclosion" && (() => {
        const ind = data.individuals.find((i) => i.id === modal.indId);
        const species = (lineById[ind?.lineId]?.species) || "";
        return <EclosionForm initial={ind?.eclosion} species={species} onSave={saveEclosion} onCancelRecord={cancelEclosionRecord} onClose={() => setModal(null)} />;
      })()}

      {settingsOpen && (
        <div className="overlay ov-set" onClick={() => { if (!autoSyncRef.current.importing) setSettingsOpen(false); }}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="mhead">
              <button className="hbtn" disabled={legacyImportBusy} onClick={() => setSettingsOpen(false)}>닫기</button>
              <div className="mtitle">설정</div>
              <span style={{ width: 40 }} />
            </div>
            <div className="mbody" inert={legacyImportBusy ? "" : undefined} aria-busy={legacyImportBusy}>
              <div className="sect">화면 색상</div>
              <div className="thm-row">
                {[
                  { k: "brown", n: "브라운", c: ["#F4F0E8", "#B28C6A", "#382C2A"] },
                  { k: "green", n: "그린", c: ["#FBF8F3", "#7D8B71", "#3E362E"] },
                  { k: "blue", n: "블루", c: ["#F5F3EE", "#7A96AD", "#38352F"] },
                ].map((t) => (
                  <button key={t.k} className={"thm" + (theme === t.k ? " on" : "")} onClick={() => pickTheme(t.k)}>
                    <span className="thm-dots">{t.c.map((c, i) => <i key={i} style={{ background: c }} />)}</span>
                    <span className="thm-n">{t.n}{theme === t.k ? " ✓" : ""}</span>
                  </button>
                ))}
              </div>

              <div className="sect">푸시 알림 설정</div>
              {authUser ? (
                <div className="auth-box">
                  <div className="set-desc">계정별 알림 수신 설정입니다. 실제 기기 푸시 수신은 서버 발송 기능 연결 후 사용할 수 있어요.</div>
                  {[
                    ["push_enabled", "전체 푸시 알림"],
                    ["breeding_enabled", "사육 일정 알림"],
                    ["reminder_enabled", "사용자 지정 알림"],
                    ["record_change_enabled", "기록 변경 알림"]
                  ].map(([key, label]) => (
                    <label key={key} className="row mt" style={{alignItems:"center",justifyContent:"space-between",gap:12}}>
                      <span>{label}</span>
                      <input type="checkbox" checked={!!notificationPrefs[key]}
                        disabled={notificationSaving || (key !== "push_enabled" && !notificationPrefs.push_enabled)}
                        onChange={e => saveNotificationPref(key, e.target.checked)} />
                    </label>
                  ))}
                  <button className="btn mt" style={{width:"100%"}} disabled={!notificationPrefs.push_enabled}
                    onClick={async () => {
                      try { await beetleTestDeviceNotification(); say("기기 테스트 알림을 표시했어요."); }
                      catch (e) { say(e?.message || "기기 알림 테스트에 실패했어요."); }
                    }}>🔔 이 기기에서 테스트 알림 표시</button>
                  <div className="set-desc" style={{marginTop:6}}>휴대폰 알림 표시 테스트입니다. 서버에서 보내는 원격 푸시와는 별개예요. 아이폰은 홈 화면 앱에서 실행해야 해요.</div>
                  <button className="btn mt" style={{width:"100%"}} disabled={!notificationPrefs.push_enabled||notificationSaving}
                    onClick={async () => {
                      try { await beetleRegisterRemotePush(); say("원격 푸시 수신 기기를 등록했어요."); }
                      catch(e){ say(e?.message||"기기 등록 실패"); }
                    }}>📲 원격 푸시 수신 기기 등록</button>
                  <button className="btn mt" style={{width:"100%"}} disabled={!notificationPrefs.push_enabled||notificationSaving}
                    onClick={async () => {
                      try { const result=await beetleSendRemoteTest(); say("서버가 "+result.sent+"대의 기기에 테스트 알림을 전송했어요."); }
                      catch(e){say(e?.message||"원격 테스트 전송 실패");}
                    }}>📨 서버에서 테스트 푸시 보내기</button>
                  <div className="set-desc" style={{marginTop:6}}>처음 한 번은 '원격 푸시 수신 기기 등록'을 눌러주세요. 이후 앱을 닫은 뒤 다른 기기에서 테스트 푸시를 보내면 백그라운드 수신을 확인할 수 있어요.</div>
                  <label className="row mt" style={{alignItems:"center",justifyContent:"space-between",gap:12}}>
                    <span>알림 시간 (한국 시간)</span>
                    <select className="in" style={{width:120}} value={notificationPrefs.notification_hour ?? 9}
                      disabled={notificationSaving || !notificationPrefs.push_enabled}
                      onChange={e=>saveNotificationPref("notification_hour",Number(e.target.value))}>
                      {Array.from({length:24},(_,h)=><option key={h} value={h}>{String(h).padStart(2,"0")}:00</option>)}
                    </select>
                  </label>
                  <label className="row mt" style={{alignItems:"center",justifyContent:"space-between"}}>
                    <span>사육 일정 사전 알림</span>
                    <select className="in" style={{width:120}} value={notificationPrefs.advance_days}
                      disabled={notificationSaving || !notificationPrefs.push_enabled || !notificationPrefs.breeding_enabled}
                      onChange={e => saveNotificationPref("advance_days", Number(e.target.value))}>
                      <option value={0}>당일</option>
                      <option value={1}>1일 전</option>
                      <option value={3}>3일 전</option>
                    </select>
                  </label>
                </div>
              ) : <div className="set-desc">구글 로그인 후 계정별 푸시 알림을 설정할 수 있어요.</div>}
              <div className="sect">국균연구소 KML 연동</div>
              <div className="set-desc">승인된 Google 계정으로 로그인하면 KML 웹과 동일한 성충·라인 DB를 조회하고 등록할 수 있습니다. 개인 BeetleLog 사육기록은 그대로 유지됩니다.</div>
              <button className="btn primary mt" style={{width:"100%"}} disabled={!authUser}
                onClick={()=>window.KMLHub?.open(authUser)}>국균연구소 KML 성충·라인 열기</button>
              {!authUser && <div className="set-desc">먼저 아래에서 Google 로그인을 해주세요.</div>}
              <div className="sect">클라우드 동기화 (폰 ↔ PC)</div>
              {authUser ? (
                <div className="auth-box">
                  <div className="auth-me">
                    <span className="auth-dot" />
                    <div>
                      <div className="auth-email">{authUser.email}</div>
                      <div className="auth-stat">구글 로그인됨 · 자동 동기화 켜짐 ✓</div>
                    </div>
                  </div>
                  <div className="set-desc mt">기존 동기화 키로 저장한 기록을 이 구글 계정에 가져올 수 있어요.</div>
                  <input className="in mt" type="password" autoComplete="off" aria-label="기존 동기화 키"
                    placeholder="기존 동기화 키" value={legacySyncKey} onChange={(e) => setLegacySyncKey(e.target.value)} />
                  <button className="btn mt" style={{ width: "100%" }} disabled={syncBusy || legacyImportBusy || !legacySyncKey.trim()} onClick={importLegacySync}>
                    {legacyImportBusy ? "가져오는 중…" : "기존 코드 불러오기"}
                  </button>
                  <button className="btn ghost sm mt" onClick={doLogout}>로그아웃</button>
                  <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px dashed var(--line)" }}>
                    <ConfirmBtn className="btn danger sm" label="계정 삭제 (클라우드 데이터 포함)" onConfirm={async () => {
                      /* 자동 동기화 먼저 끄기 (삭제 후 재업로드 방지) */
                      autoSyncRef.current.on = false; autoSyncRef.current.key = ""; clearTimeout(autoSyncRef.current.timer);
                      try { if (syncKey) await cloudUpload(syncKey, { parents: [], lines: [], individuals: [], customEvents: [], feedBrands: [] }); } catch (e) {}
                      await authSignOut(); setAuthUser(null); setSyncKey("");
                      try { await idbSet("beetle-sync-key", ""); } catch (e) {}
                      say("계정 연결 해제 · 클라우드 데이터 삭제됨");
                    }} />
                    <div className="set-desc" style={{ marginTop: 8 }}>클라우드에 저장된 데이터가 삭제되고 로그아웃돼요. 이 기기 안의 기록은 남아있어요.</div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="set-desc">구글로 로그인하면 이 계정으로 안전하게 동기화돼요. 기기가 바뀌어도 같은 계정으로 로그인하면 데이터를 그대로 볼 수 있어요.</div>
                  <button className="btn mt" style={{ width: "100%" }} onClick={authStartGoogle}>구글로 로그인</button>
                  <div className="set-desc" style={{ marginTop: 14 }}>또는 동기화 키를 직접 정해서 쓸 수도 있어요 (로그인 없이):</div>
                  <input className="in mt" value={syncKey} onChange={(e) => setSyncKey(e.target.value)} placeholder="나만의 동기화 키 (예: beetlelog-2026)" />
                </>
              )}
              <div className="row mt">
                <button className="btn" style={{ flex: 1 }} disabled={syncBusy} onClick={doUpload}>{syncBusy ? "처리 중…" : "☁︎ 올리기"}</button>
                <button className="btn primary" style={{ flex: 1 }} disabled={syncBusy} onClick={doDownload}>{syncBusy ? "처리 중…" : "⤓ 불러오기"}</button>
              </div>
              {cloudConflict && (
                <div className="auth-box mt" style={{border:"1px solid #B8744D",padding:12}}>
                  <div style={{fontWeight:700}}>⚠️ 클라우드 기록 충돌</div>
                  <div className="set-desc mt">폰과 PC가 같은 기록을 각각 수정했습니다. 어느 쪽도 자동으로 삭제하지 않았습니다.</div>
                  <div className="set-desc">이 기기에서 수정한 항목을 우선하되, 충돌하지 않는 다른 기기 기록은 함께 병합합니다. 실행 전 양쪽 기록을 기기에 백업합니다.</div>
                  <button className="btn primary mt" style={{width:"100%"}} disabled={syncBusy||autoSyncRef.current.uploading} onClick={resolveCloudConflict}>
                    {syncBusy?"처리 중…":"충돌 해결 · 이 기기 기록 우선"}
                  </button>
                </div>
              )}
              <button className="btn ghost sm mt" style={{width:"100%"}} disabled={syncBusy} onClick={downloadCloudConflictBackup}>
                마지막 충돌 백업 파일 저장 (기록 데이터)
              </button>
              <div className="set-desc" style={{ marginTop: 8 }}>
                {authUser ? "기록하면 자동으로 서버에 저장돼요. 다른 기기에서 같은 계정으로 열면 최신 데이터를 자동으로 받아와요. (아래 버튼으로 수동으로도 가능)" : "⚠️ 키 방식은 같은 키를 다른 기기에 입력하면 그 데이터를 받아올 수 있어요. 비밀번호처럼 관리하세요."}
              </div>

              <div className="sect" style={{ marginTop: 24 }}>라인별 엑셀 ↔ BeetleLog</div>
              <div className="set-desc">라인당 시트 하나로 내보낸 엑셀을 수정한 뒤 그대로 다시 올릴 수 있어요. 관리번호·기록 ID로 기존 데이터를 찾아 갱신하며 새 개체와 병 기록은 추가돼요. 적용 전 변경 건수를 확인하고 자동 백업합니다.</div>
              <button className="btn mt" style={{ width: "100%" }} onClick={() => (data.lines.length || data.individuals.length) ? exportXLSX(data) : say("먼저 앱에 사육 라인을 등록해 주세요.")}>① 현재 라인별 엑셀 내려받기</button>
              <button className="btn primary mt" style={{ width: "100%" }} disabled={syncBusy} onClick={() => xlsxRef.current?.click()}>② 수정한 엑셀 업로드 · 반영</button>
              <input ref={xlsxRef} type="file" accept=".xlsx,.xls" style={{ display: "none" }} onChange={importXLSX} />
              <div className="set-desc mt">빈칸은 기존 값을 유지하고, 셀·행 삭제만으로 기록은 지워지지 않아요. 기존 4시트 엑셀 업로드도 계속 지원해요. 시트당 최대 1500개체·60병까지 지원합니다.</div>

              <div className="sect" style={{ marginTop: 24 }}>자동 백업 · 되돌리기</div>
              <button className="btn mt" style={{ width: "100%" }} onClick={async () => {
                const list = await snapList();
                const sn = list[list.length - 1];
                if (!sn) return say("아직 저장된 백업이 없어요");
                const curW = dataWeight(data);
                if (!confirm(`직전 기록으로 되돌립니다.\n\n저장 시각: ${new Date(sn.at).toLocaleString()}\n${curW}건 → ${sn.weight}건\n\n진행할까요?`)) return;
                await persist(snapMergePhotos(sn.data, data));
                setSnaps(await snapList());
                say(`✓ ${sn.weight}건으로 되돌렸어요`);
              }}>⏪ 직전 기록으로 되돌리기</button>
              <div className="set-desc" style={{ marginTop: 6 }}>
                앱을 켤 때와 동기화 직전에 이 기기 안에 자동으로 저장돼요 (직전 1개, 사진 제외).
                {snaps.length > 0 && <> 마지막 저장 <b>{new Date(snaps[snaps.length - 1].at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</b> · {snaps[snaps.length - 1].weight}건</>}
              </div>

              <div className="sect" style={{ marginTop: 24 }}>내보내기 / 백업</div>
              <button className="btn mt" style={{ width: "100%" }} onClick={() => (data.individuals.length || data.parents.length) ? exportXLSX(data) : say("내보낼 기록이 아직 없어요")}>전체 기록 엑셀로 내보내기</button>
              <button className="btn mt" style={{ width: "100%" }} onClick={async () => { const how = await deliverFile(`사육기록_백업_${today()}.json`, JSON.stringify(data, null, 1), "application/json"); say(how === "fail" ? "⚠️ Safari에서 시도해주세요" : "백업 파일 저장됨"); }}>JSON 백업 (사진 포함)</button>
              <button className="btn mt" style={{ width: "100%" }} onClick={() => fileRef.current?.click()}>JSON 백업 복원</button>
              <input ref={fileRef} type="file" accept=".json" style={{ display: "none" }} onChange={importJSON} />
              <div className="set-desc" style={{ marginTop: 12 }}>데이터는 이 기기에만 저장돼요. 가끔 백업해두면 안전해요.</div>
            </div>
          </div>
        </div>
      )}

      {/* ───── 하단 탭바 (직접 그린 아이콘 + 설정) ───── */}
      <div className="bnav">
        {[["lines", "라인"], ["parents", "성충"], ["calendar", "캘린더"]].map(([k, label]) => (
          <button key={k} className={"bnav-b" + (!settingsOpen && view.name === "list" && tab === k ? " on" : "")}
            onClick={() => { setSettingsOpen(false); setFilter("전체"); setTab(k); if (k === "parents") setSpeciesFolder(null); setView({ name: "list" }); }}>
            <span className="bnav-ic"><img src={"icons/tab-" + k + ".png?v=2"} alt={label} /></span>
            <span className="bnav-l">{label}</span>
          </button>
        ))}
        <button className={"bnav-b" + (settingsOpen ? " on" : "")} onClick={async () => { setSettingsOpen(true); setSnaps(await snapList()); }}>
          <span className="bnav-ic"><img src="icons/tab-settings.png?v=2" alt="설정" /></span>
          <span className="bnav-l">설정</span>
        </button>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/* ════════════════════ 스타일 ════════════════════ */

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(<App />);



/* KML shared Supabase workspace, without modifying personal BeetleLog records. */
(function installKMLHub(){
  'use strict';
  const base='https://qybgsztoegkzqsdipili.supabase.co/rest/v1/';
  let user=null, box=null, adults=[], lines=[], tab='mineAdults';
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const isMine=x=>x===user?.id;
  async function api(path,method='GET',payload=null){
    const headers=await cloudAuthHeaders('user:'+user.email,false);
    const res=await fetch(base+path,{method,headers:{...headers,'Content-Type':'application/json',...(method==='POST'?{'Prefer':'return=representation'}:{})},body:payload?JSON.stringify(payload):undefined});
    const raw=await res.text();let data=null;
    try{data=raw?JSON.parse(raw):null;}catch(_){}
    if(!res.ok)throw Error(data?.message||('서버 오류 '+res.status));
    return data;
  }
  const body=()=>box?.querySelector('#kmlhub-body');
  const show=x=>{if(body())body().innerHTML=x;};
  const warn=x=>{const el=document.createElement('div');el.className='kmlhub-warn';el.textContent=x;body()?.prepend(el)};
  const byId=x=>adults.find(a=>a.id===x);
  function render(){
    const isAdult=tab.endsWith('Adults'), mine=tab.startsWith('mine'), items=(isAdult?adults:lines).filter(x=>!mine||(isAdult?isMine(x.owner_id):isMine(x.created_by)));
    show(`<div class="kmlhub-note">KML과 BeetleLog가 동일한 성충·라인 데이터베이스에 연결됐습니다. 기존 개인 사육기록은 별도로 유지됩니다.</div>
    <div class="kmlhub-tabs">${[['mineAdults','내 성충'],['mineLines','내 라인'],['allAdults','전체 성충'],['allLines','전체 라인']].map(([k,t])=>`<button type="button" class="${tab===k?'sel':''}" data-kmtab="${k}">${t}</button>`).join('')}</div>
    <div class="kmlhub-tools"><b>${mine?'내 ':'전체 '}${isAdult?'성충':'라인'} ${items.length}건</b><button data-kmaction="refresh">새로고침</button>${mine?`<button data-kmaction="${isAdult?'addAdult':'addLine'}">+ ${isAdult?'성충':'라인'} 등록</button>`:''}</div>
    ${items.length?items.map(x=>isAdult?`<div class="kmlhub-item"><strong>${esc(x.code)}　<span class="${x.sex==='M'?'male':'female'}">${x.sex==='M'?'♂':'♀'}</span> ${x.size??'—'} mm</strong><div>혈통 ${esc(x.lineage)} · ${esc(x.emerged||'우화일 미등록')}</div></div>`:`<div class="kmlhub-item"><strong>${esc(x.name)}</strong><div>♂ ${esc(byId(x.father_id)?.code||'—')} × ♀ ${esc(byId(x.mother_id)?.code||'—')} · ${esc(x.year||'')}</div></div>`).join(''):'<div class="kmlhub-empty">등록된 기록이 없습니다.</div>'}
    <p><a href="https://ljy5747.github.io/KML/" target="_blank" rel="noopener noreferrer">KML 웹에서 개체 상세·계통도 확인 ↗</a></p>`);
  }
  async function reload(){
    const [a,l]=await Promise.all([
      api('kml_adults?select=id,code,lineage,sex,size,owner_id,breeder_id,emerged&order=created_at.desc'),
      api('kml_lines?select=id,name,year,father_id,mother_id,created_by&order=created_at.desc')
    ]);
    adults=a||[];lines=l||[];render();
  }
  function form(kind){
    const adult=kind==='adult';
    show(`<button data-kmaction="back">← 목록</button><form id="kmlhub-form" data-kind="${kind}" class="kmlhub-form"><h3>${adult?'KML 성충':'KML 라인'} 등록</h3>
    ${adult?`<label>관리번호 *<input required maxlength="60" name="code" placeholder="예: YG26-001"></label>
    <label>혈통 *<input required maxlength="80" name="lineage" placeholder="예: YG26"></label>
    <label>성별<select name="sex"><option value="M">♂ 수컷</option><option value="F">♀ 암컷</option></select></label>
    <label>체장(mm)<input type="number" name="size" min="0" max="200" step="0.1"></label>
    <label>우화일<input type="date" name="emerged"></label>`:
    `<label>라인명 *<input required maxlength="80" name="name" placeholder="예: YG26-A"></label>
    <label>연도<input type="number" name="year" min="1980" max="2200" value="${new Date().getFullYear()}"></label>
    <label>부 ♂<select required name="father_id"><option value="">선택</option>${adults.filter(x=>x.sex==='M').map(x=>`<option value="${esc(x.id)}">${esc(x.code)}</option>`).join('')}</select></label>
    <label>모 ♀<select required name="mother_id"><option value="">선택</option>${adults.filter(x=>x.sex==='F').map(x=>`<option value="${esc(x.id)}">${esc(x.code)}</option>`).join('')}</select></label>`}
    <button type="submit">KML DB에 저장</button><p id="kmlhub-error" role="alert"></p></form>`);
  }
  async function save(form){
    const f=Object.fromEntries(new FormData(form).entries()), btn=form.querySelector('[type=submit]'), err=form.querySelector('#kmlhub-error');
    btn.disabled=true;err.textContent='';
    try {
      if(form.dataset.kind==='adult'){
        if(adults.some(x=>x.code.toLowerCase()===String(f.code).trim().toLowerCase()))throw Error('중복 관리번호입니다.');
        await api('kml_adults','POST',{id:crypto.randomUUID(),code:String(f.code).trim(),lineage:String(f.lineage).trim(),sex:f.sex,size:f.size===''?null:Number(f.size),emerged:f.emerged||null,breeder_id:user.id,owner_id:user.id,created_by:user.id,status:'보유',source:'자체 우화'});
        tab='mineAdults';
      }else{
        if(!f.father_id||!f.mother_id)throw Error('부모 성충을 선택해주세요.');
        await api('kml_lines','POST',{id:crypto.randomUUID(),name:String(f.name).trim(),year:f.year?Number(f.year):null,father_id:f.father_id,mother_id:f.mother_id,created_by:user.id});
        tab='mineLines';
      }
      await reload();
      warn('KML DB에 등록했습니다. KML 웹에서도 동일하게 표시됩니다.');
    }catch(e){err.textContent=e.message||String(e);}
    finally{btn.disabled=false;}
  }
  function close(){box?.remove();box=null;document.body.style.removeProperty('overflow');}
  async function open(me){
    if(!me?.id||!me.email)return alert('Google 로그인 후 이용해주세요.');
    close();user=me;tab='mineAdults';
    box=document.createElement('div');box.id='kmlhub';
    box.innerHTML=`<style>
      #kmlhub{position:fixed;inset:0;z-index:2147483000;background:#161615;color:#25221f;overflow:auto;padding:12px;font-family:system-ui,sans-serif}
      #kmlhub *{box-sizing:border-box}#kmlhub .wrap{max-width:850px;min-height:80vh;background:#fbfaf7;margin:auto;border-radius:13px;overflow:hidden}
      #kmlhub header{display:flex;align-items:center;gap:14px;justify-content:space-between;background:#24211e;color:#e9dac2;padding:15px 18px}
      #kmlhub header strong{font-size:17px}#kmlhub button{font:inherit;cursor:pointer;border-radius:8px;padding:9px 12px;border:1px solid #c7bba9;background:white;color:#302b24;font-size:12px}
      #kmlhub header button{background:transparent;color:white;border-color:#8c7d68}
      #kmlhub-body{padding:20px}#kmlhub .kmlhub-warn,#kmlhub .kmlhub-note{padding:13px;border-radius:8px;background:#f0e5d3;margin-bottom:14px;font-size:12px;line-height:1.7}
      #kmlhub .kmlhub-tabs,#kmlhub .kmlhub-tools{display:flex;flex-wrap:wrap;align-items:center;gap:7px;margin:13px 0}
      #kmlhub .kmlhub-tabs .sel{background:#25221e;color:white}#kmlhub .kmlhub-item{padding:15px;margin:8px 0;background:white;border:1px solid #ded6c7;border-radius:8px}
      #kmlhub .kmlhub-item strong{display:block;margin-bottom:7px}#kmlhub .kmlhub-item div{color:#766e63;font-size:12px}
      #kmlhub .male{color:#277bd0}#kmlhub .female{color:#d45695}#kmlhub a{color:#89693b}
      #kmlhub .kmlhub-empty{padding:30px;text-align:center;color:#8a8174}#kmlhub .kmlhub-form{max-width:520px;padding:20px;border:1px solid #ded6c7;border-radius:10px;background:white;margin-top:15px}
      #kmlhub .kmlhub-form label{display:block;font-size:12px;margin:12px 0;color:#655c50}#kmlhub .kmlhub-form input,#kmlhub .kmlhub-form select{display:block;width:100%;padding:10px;border-radius:7px;border:1px solid #ded6c7;background:white;margin-top:5px}
      #kmlhub-error{color:#bd3434;font-size:12px}#kmlhub .kmlhub-form [type=submit]{background:#24211e;color:white;width:100%;margin-top:15px}
      @media(max-width:600px){#kmlhub{padding:0}#kmlhub .wrap{min-height:100vh;border-radius:0}#kmlhub-body{padding:14px}}
      </style><div class="wrap"><header><strong>국균연구소 KML · 공통 데이터</strong><button data-kmaction="close">닫기</button></header><div id="kmlhub-body">서버 연결 중…</div></div>`;
    document.body.appendChild(box);document.body.style.overflow='hidden';
    box.addEventListener('click',async e=>{
      const b=e.target.closest('[data-kmtab],[data-kmaction]');if(!b)return;
      if(b.dataset.kmtab){tab=b.dataset.kmtab;render();return;}
      const a=b.dataset.kmaction;
      if(a==='close')close();else if(a==='back')render();
      else if(a==='addAdult')form('adult');else if(a==='addLine')form('line');
      else if(a==='refresh')try{await reload()}catch(err){warn(err.message||String(err))}
    });
    box.addEventListener('submit',async e=>{if(e.target.id!=='kmlhub-form')return;e.preventDefault();await save(e.target)});
    try{
      const email=encodeURIComponent(String(me.email).toLowerCase());
      const allowed=await api(`kml_allowed_emails?select=email&email=eq.${email}&active=eq.true`);
      if(!allowed?.length){show('<div class="kmlhub-empty">KML 승인 목록에 없는 계정입니다. 관리자에게 승인을 요청하세요.</div>');return;}
      await reload();
    }catch(e){show('<div class="kmlhub-empty">서버 연결에 실패했습니다.</div>');warn(e.message||String(e));}
  }
  window.KMLHub={open,close};
})();


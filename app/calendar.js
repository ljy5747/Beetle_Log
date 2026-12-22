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


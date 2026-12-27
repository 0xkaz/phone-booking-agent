import { useState, type CSSProperties, type FormEvent } from "react";
import type { ScreenProps } from "../App";
import { api, type Booking, type Day, type ShopConfig } from "../api";
import { SLOT, addDays, clock, dayLabel, minutesOf, phoneLabel, shopTime, timeOf, weekdayOf } from "../format";
import { Field, Loading, Problem, TimeSelect, useAction, useData } from "../ui";

type Panel = { kind: "booking"; id: string } | { kind: "add" } | { kind: "block" } | null;

/** The part of the day to draw: opening hours, widened if something lies outside them. */
function range(config: ShopConfig, date: string, day: Day | undefined): [number, number] {
  const periods = config.hours.filter((h) => h.weekday === weekdayOf(date));
  const bookings = day?.bookings ?? [];
  const starts = [...periods.map((p) => minutesOf(p.open)), ...bookings.map((b) => minutesOf(timeOf(b.startsAt)))];
  const ends = [...periods.map((p) => minutesOf(p.close)), ...bookings.map((b) => minutesOf(timeOf(b.endsAt)))];
  return starts.length ? [Math.min(...starts), Math.max(...ends)] : [600, 1140];
}

export function Schedule({ base, config }: ScreenProps) {
  const today = shopTime(Date.now(), config.timeZone).slice(0, 10);
  const [date, setDate] = useState(today);
  const [panel, setPanel] = useState<Panel>(null);
  const { data, error, reload } = useData<Day>(`${base}/day?date=${date}`);
  const { problem, run } = useAction();
  const [from, to] = range(config, date, data);
  const slots = Array.from({ length: (to - from) / SLOT }, (_, i) => from + i * SLOT);
  const closed = config.closedDates.includes(date) || !config.hours.some((h) => h.weekday === weekdayOf(date));

  const works = (staffId: string, minute: number) =>
    !closed &&
    (config.staff.find((s) => s.id === staffId)?.hours ?? config.hours).some(
      (h) => h.weekday === weekdayOf(date) && minutesOf(h.open) <= minute && minute < minutesOf(h.close),
    );

  const go = (next: string) => {
    setDate(next);
    setPanel(null);
  };
  const done = () => {
    setPanel(null);
    reload();
  };
  const rows = (start: number, end: number): CSSProperties => ({
    gridRow: `${Math.max(0, (start - from) / SLOT) + 2} / ${Math.min(slots.length, (end - from) / SLOT) + 2}`,
  });
  // A block can begin or end on another day, and off the half hour.
  const minuteOfDay = (local: string, edge: "start" | "end") => {
    if (local.slice(0, 10) !== date) return edge === "start" ? from : to;
    const minute = minutesOf(timeOf(local));
    return Math.min(to, Math.max(from, edge === "start" ? Math.floor(minute / SLOT) * SLOT : Math.ceil(minute / SLOT) * SLOT));
  };
  // Someone who has left the shop still has a column while they have bookings.
  const staff = [...config.staff.map(({ id, name }) => ({ id, name }))];
  for (const b of data?.bookings ?? []) {
    if (!staff.some((s) => s.id === b.staffId)) staff.push({ id: b.staffId, name: b.staffName });
  }
  const selected = panel?.kind === "booking" ? data?.bookings.find((b) => b.bookingId === panel.id) : undefined;

  return (
    <>
      <div className="title">
        <h1>
          {dayLabel(date)}
          {closed && <span className="quiet">　休み</span>}
        </h1>
        <div className="inline">
          <button type="button" aria-label="前の日" onClick={() => go(addDays(date, -1))}>
            ←
          </button>
          <button type="button" onClick={() => go(today)} disabled={date === today}>
            今日
          </button>
          <button type="button" aria-label="次の日" onClick={() => go(addDays(date, 1))}>
            →
          </button>
          <input type="date" aria-label="日付" value={date} onChange={(e) => e.target.value && go(e.target.value)} />
          <button type="button" className="primary" onClick={() => setPanel({ kind: "add" })}>
            予約を入れる
          </button>
          <button type="button" onClick={() => setPanel({ kind: "block" })}>
            時間を閉じる
          </button>
        </div>
      </div>
      <Problem text={problem} />

      {panel?.kind === "add" && <AddBooking base={base} config={config} date={date} onDone={done} onClose={() => setPanel(null)} />}
      {panel?.kind === "block" && <AddBlock base={base} config={config} date={date} onDone={done} onClose={() => setPanel(null)} />}
      {selected && (
        <EditBooking key={selected.bookingId} base={base} config={config} booking={selected} onDone={done} onClose={() => setPanel(null)} />
      )}

      {!data ? (
        <Loading error={error} />
      ) : (
        <div className="scroll">
          <div className="day" style={{ gridTemplateColumns: `3.5rem repeat(${staff.length}, minmax(9rem, 1fr))` }}>
            {staff.map((s, i) => (
              <strong key={s.id} style={{ gridRow: 1, gridColumn: i + 2 }}>
                {s.name}
              </strong>
            ))}
            {slots.map((minute) => (
              <time key={minute} className={minute % 60 ? "half" : ""} style={{ ...rows(minute, minute + SLOT), gridColumn: 1 }}>
                {minute % 60 ? "" : clock(minute)}
              </time>
            ))}
            {slots.flatMap((minute) =>
              staff.map((s, i) => (
                <i key={`${minute}-${s.id}`} className={`${minute % 60 ? "half" : ""} ${works(s.id, minute) ? "" : "off"}`} style={{ ...rows(minute, minute + SLOT), gridColumn: i + 2 }} />
              )),
            )}
            {data.blocks.flatMap((block) =>
              staff
                .map((s, i) => ({ s, i }))
                .filter(({ s }) => block.staffId === null || block.staffId === s.id)
                .map(({ s, i }) => {
                  const [start, end] = [minuteOfDay(block.startsAt, "start"), minuteOfDay(block.endsAt, "end")];
                  if (start < end && block.fromCalendar) {
                    return (
                      <div
                        key={`${block.blockId}-${s.id}`}
                        className="block"
                        style={{ ...rows(start, end), gridColumn: i + 2 }}
                      >
                        カレンダーの予定
                      </div>
                    );
                  }
                  return start < end ? (
                    <button
                      key={`${block.blockId}-${s.id}`}
                      type="button"
                      className="block"
                      style={{ ...rows(start, end), gridColumn: i + 2 }}
                      onClick={() => {
                        if (confirm("この時間を、予約を受けられるように戻しますか。")) {
                          void run(() => api(`${base}/blocks/${block.blockId}`, "DELETE")).then(reload);
                        }
                      }}
                    >
                      閉じている時間
                    </button>
                  ) : null;
                }),
            )}
            {data.bookings.flatMap((b) => {
              const column = staff.findIndex((s) => s.id === b.staffId) + 2;
              let minute = minutesOf(timeOf(b.startsAt));
              return b.phases.map((phase, i) => {
                const start = minute;
                minute += phase.slots * SLOT;
                return (
                  <button
                    key={`${b.bookingId}-${i}`}
                    type="button"
                    className={`visit-${phase.kind}`}
                    aria-pressed={selected === b}
                    style={{ ...rows(start, minute), gridColumn: column }}
                    onClick={() => setPanel({ kind: "booking", id: b.bookingId })}
                  >
                    {i === 0 ? (
                      <>
                        <b>{b.name}</b> {b.menuName}
                      </>
                    ) : (
                      `${b.name} ${phase.kind === "wait" ? "待ち" : "仕上げ"}`
                    )}
                  </button>
                );
              });
            })}
          </div>
        </div>
      )}
    </>
  );
}

interface PanelProps {
  base: string;
  config: ShopConfig;
  onDone: () => void;
  onClose: () => void;
}

function StaffSelect(props: { config: ShopConfig; value: string; onChange: (id: string) => void; anyone: string }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      <option value="">{props.anyone}</option>
      {props.config.staff.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

function AddBooking({ base, config, date, onDone, onClose }: PanelProps & { date: string }) {
  const [form, setForm] = useState({ menuId: config.menus[0]?.id ?? "", staffId: "", date, time: "10:00", name: "", phone: "" });
  const { busy, problem, run } = useAction();
  const set = (part: Partial<typeof form>) => setForm({ ...form, ...part });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { menuId, staffId, name, phone } = form;
    const body = { menuId, staffId: staffId || undefined, startsAt: `${form.date}T${form.time}`, name, phone };
    if (await run(() => api(`${base}/bookings`, "POST", body))) onDone();
  };
  return (
    <form className="panel" onSubmit={submit}>
      <h2>予約を入れる</h2>
      <div className="grid">
        <Field label="日">
          <input type="date" required value={form.date} onChange={(e) => set({ date: e.target.value })} />
        </Field>
        <Field label="時刻">
          <TimeSelect value={form.time} onChange={(time) => set({ time })} to={1410} />
        </Field>
        <Field label="メニュー">
          <select value={form.menuId} onChange={(e) => set({ menuId: e.target.value })}>
            {config.menus.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="担当">
          <StaffSelect config={config} value={form.staffId} onChange={(staffId) => set({ staffId })} anyone="指名なし" />
        </Field>
        <Field label="名前の読み">
          <input required value={form.name} placeholder="ヤマダ ハナコ" onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="電話番号">
          <input required type="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
      </div>
      <Problem text={problem} />
      <div className="inline">
        <button className="primary" disabled={busy}>
          予約を入れる
        </button>
        <button type="button" onClick={onClose}>
          やめる
        </button>
      </div>
    </form>
  );
}

function AddBlock({ base, config, date, onDone, onClose }: PanelProps & { date: string }) {
  const [form, setForm] = useState({ staffId: "", start: "12:00", end: "13:00" });
  const { busy, problem, run } = useAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const endsAt = form.end === "24:00" ? `${addDays(date, 1)}T00:00` : `${date}T${form.end}`;
    const body = { staffId: form.staffId || null, startsAt: `${date}T${form.start}`, endsAt };
    if (await run(() => api(`${base}/blocks`, "POST", body))) onDone();
  };
  return (
    <form className="panel" onSubmit={submit}>
      <h2>{dayLabel(date)}の時間を閉じる</h2>
      <p className="quiet">閉じた時間には、新しい予約が入りません。もう入っている予約はそのまま残ります。</p>
      <div className="grid">
        <Field label="担当">
          <StaffSelect config={config} value={form.staffId} onChange={(staffId) => setForm({ ...form, staffId })} anyone="店全体" />
        </Field>
        <Field label="開始">
          <TimeSelect value={form.start} onChange={(start) => setForm({ ...form, start })} to={1410} />
        </Field>
        <Field label="終了">
          <TimeSelect value={form.end} onChange={(end) => setForm({ ...form, end })} from={30} />
        </Field>
      </div>
      <Problem text={problem} />
      <div className="inline">
        <button className="primary" disabled={busy}>
          閉じる
        </button>
        <button type="button" onClick={onClose}>
          やめる
        </button>
      </div>
    </form>
  );
}

function EditBooking({ base, config, booking, onDone, onClose }: PanelProps & { booking: Booking }) {
  const [form, setForm] = useState({
    date: booking.startsAt.slice(0, 10),
    time: timeOf(booking.startsAt),
    staffId: booking.staffId,
  });
  const { busy, problem, run } = useAction();
  const path = `${base}/bookings/${booking.bookingId}`;
  const move = async (event: FormEvent) => {
    event.preventDefault();
    const body = { startsAt: `${form.date}T${form.time}`, staffId: form.staffId || null };
    if (await run(() => api(path, "PATCH", body))) onDone();
  };
  const cancel = async () => {
    if (!confirm(`${booking.name} 様の予約を取り消しますか。元には戻せません。`)) return;
    if (await run(() => api(path, "DELETE"))) onDone();
  };
  return (
    <form className="panel" onSubmit={move}>
      <h2>{booking.name} 様</h2>
      <p>
        {booking.menuName}、{timeOf(booking.startsAt)}〜{timeOf(booking.endsAt)}、担当 {booking.staffName}
        {booking.staffRequested ? "（指名）" : ""}、<a href={`tel:${booking.phone}`}>{phoneLabel(booking.phone)}</a>
      </p>
      <div className="grid">
        <Field label="日">
          <input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        </Field>
        <Field label="時刻">
          <TimeSelect value={form.time} onChange={(time) => setForm({ ...form, time })} to={1410} />
        </Field>
        <Field label="担当">
          <StaffSelect config={config} value={form.staffId} onChange={(staffId) => setForm({ ...form, staffId })} anyone="空いている人" />
        </Field>
      </div>
      <Problem text={problem} />
      <div className="inline">
        <button className="primary" disabled={busy}>
          変更する
        </button>
        <button type="button" onClick={onClose}>
          閉じる
        </button>
        <button type="button" className="link danger" disabled={busy} onClick={cancel}>
          予約を取り消す
        </button>
      </div>
    </form>
  );
}

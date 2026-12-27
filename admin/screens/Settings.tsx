import { useState } from "react";
import type { ScreenProps } from "../App";
import type { ShopConfig } from "../api";
import { CalendarSettings } from "../CalendarSettings";
import { SaveBar, useDraft } from "../draft";
import { SLOT, dayLabel, weekdayName } from "../format";
import { Notifications } from "../Notifications";
import { Field, TimeSelect } from "../ui";

type Hours = ShopConfig["hours"];
type Staff = ShopConfig["staff"][number];
type Menu = ShopConfig["menus"][number];

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
const replaceAt = <T,>(list: T[], index: number, item: T) => list.map((old, i) => (i === index ? item : old));
const removeAt = <T,>(list: T[], index: number) => list.filter((_, i) => i !== index);

export function Settings(props: ScreenProps) {
  const draft = useDraft(props);
  const { value, set } = draft;
  const number = (key: "holdMinutes" | "minLeadMinutes" | "maxDaysAhead" | "maxCallMinutes" | "maxCallsPerDay" | "maxCallsPerAccount") => ({
    type: "number",
    min: 0,
    value: value[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ [key]: e.target.valueAsNumber || 0 }),
  });

  return (
    <>
      <h1>設定</h1>

      <section>
        <h2>店</h2>
        <div className="grid">
          <Field label="店の名前（AI がこの名前で出ます）">
            <input value={value.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="店の電話番号">
            <input type="tel" value={value.phone} onChange={(e) => set({ phone: e.target.value })} />
          </Field>
        </div>
        <CallLink path={props.callPath} />
      </section>

      <section>
        <h2>通知</h2>
        <Notifications />
      </section>

      <section>
        <h2>Google カレンダー</h2>
        <CalendarSettings base={props.base} config={props.config} />
      </section>

      <section>
        <h2>営業時間</h2>
        <HoursEditor hours={value.hours} onChange={(hours) => set({ hours })} />
        <ClosedDates dates={value.closedDates} onChange={(closedDates) => set({ closedDates })} />
      </section>

      <section>
        <h2>担当者</h2>
        <ul className="rows">
          {value.staff.map((person, i) => (
            <li key={person.id}>
              <StaffEditor
                person={person}
                shopHours={value.hours}
                onChange={(next) => set({ staff: replaceAt(value.staff, i, next) })}
                onRemove={() =>
                  set({
                    staff: removeAt(value.staff, i),
                    menus: value.menus.map((m) =>
                      m.staffIds ? { ...m, staffIds: m.staffIds.filter((id) => id !== person.id) } : m,
                    ),
                  })
                }
              />
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => set({ staff: [...value.staff, { id: newId("staff"), name: "" }] })}>
          担当者を足す
        </button>
      </section>

      <section>
        <h2>メニューと時間</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={value.allowOverlap}
            onChange={(e) => set({ allowOverlap: e.target.checked })}
          />
          待ち時間に、別の客を受ける（重ね受け）
        </label>
        <ul className="rows">
          {value.menus.map((menu, i) => (
            <li key={menu.id}>
              <MenuEditor
                menu={menu}
                staff={value.staff}
                onChange={(next) => set({ menus: replaceAt(value.menus, i, next) })}
                onRemove={() => set({ menus: removeAt(value.menus, i) })}
              />
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() =>
            set({ menus: [...value.menus, { id: newId("menu"), name: "", phases: [{ kind: "active", slots: 2 }] }] })
          }
        >
          メニューを足す
        </button>
      </section>

      <section>
        <h2>受付と通話の上限</h2>
        <div className="grid">
          <Field label="何分前まで予約を受けるか">
            <input {...number("minLeadMinutes")} />
          </Field>
          <Field label="何日先まで予約を受けるか">
            <input {...number("maxDaysAhead")} />
          </Field>
          <Field label="復唱の間、枠を押さえる時間（分）">
            <input {...number("holdMinutes")} />
          </Field>
          <Field label="1 通話の長さの上限（分）">
            <input {...number("maxCallMinutes")} />
          </Field>
          <Field label="1 日の通話の上限（件）">
            <input {...number("maxCallsPerDay")} />
          </Field>
          <Field label="1 人が 1 日にかけられる回数">
            <input {...number("maxCallsPerAccount")} />
          </Field>
        </div>
      </section>
      <SaveBar draft={draft} />
    </>
  );
}

function CallLink({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  const link = `${location.origin}${path}`;
  return (
    <div className="field">
      <span>通話ページのリンク（Google でログインするとかけられます）</span>
      <div className="inline">
        <a href={link} target="_blank" rel="noreferrer">
          {link}
        </a>
        <button type="button" onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true))}>
          {copied ? "コピーしました" : "コピー"}
        </button>
      </div>
    </div>
  );
}

function HoursEditor({ hours, onChange }: { hours: Hours; onChange: (hours: Hours) => void }) {
  return (
    <ul className="hours">
      {[1, 2, 3, 4, 5, 6, 0].map((weekday) => {
        const periods = hours.map((period, index) => ({ period, index })).filter((p) => p.period.weekday === weekday);
        return (
          <li key={weekday}>
            <span className="weekday">{weekdayName(weekday)}</span>
            <div className="inline">
              {periods.length === 0 && <span className="quiet">休み</span>}
              {periods.map(({ period, index }) => (
                <span key={index} className="period">
                  <TimeSelect
                    label={`${weekdayName(weekday)}曜の開始`}
                    value={period.open}
                    onChange={(open) => onChange(replaceAt(hours, index, { ...period, open }))}
                  />
                  〜
                  <TimeSelect
                    label={`${weekdayName(weekday)}曜の終了`}
                    value={period.close}
                    onChange={(close) => onChange(replaceAt(hours, index, { ...period, close }))}
                  />
                  <button
                    type="button"
                    className="link danger"
                    aria-label={`${weekdayName(weekday)}曜の時間帯を削除`}
                    onClick={() => onChange(removeAt(hours, index))}
                  >
                    削除
                  </button>
                </span>
              ))}
              <button
                type="button"
                className="link"
                onClick={() => onChange([...hours, { weekday, open: "10:00", close: "19:00" }])}
              >
                時間帯を足す
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ClosedDates({ dates, onChange }: { dates: string[]; onChange: (dates: string[]) => void }) {
  const [date, setDate] = useState("");
  return (
    <div className="field">
      <span>臨時の休み</span>
      <div className="inline">
        {dates.map((d) => (
          <span key={d} className="tag">
            {dayLabel(d)}
            <button type="button" className="link" aria-label={`${dayLabel(d)}を外す`} onClick={() => onChange(dates.filter((x) => x !== d))}>
              ×
            </button>
          </span>
        ))}
        <input type="date" aria-label="休みにする日" value={date} onChange={(e) => setDate(e.target.value)} />
        <button
          type="button"
          disabled={!date || dates.includes(date)}
          onClick={() => {
            onChange([...dates, date].sort());
            setDate("");
          }}
        >
          休みにする
        </button>
      </div>
    </div>
  );
}

function StaffEditor(props: {
  person: Staff;
  shopHours: Hours;
  onChange: (person: Staff) => void;
  onRemove: () => void;
}) {
  const { person, shopHours, onChange } = props;
  return (
    <div className="editor">
      <div className="inline">
        <input aria-label="担当者の名前" placeholder="名前" value={person.name} onChange={(e) => onChange({ ...person, name: e.target.value })} />
        <label className="check">
          <input
            type="checkbox"
            checked={!person.hours}
            onChange={(e) => onChange({ ...person, hours: e.target.checked ? undefined : shopHours })}
          />
          営業時間と同じ
        </label>
        <button type="button" className="link danger" onClick={props.onRemove}>
          削除
        </button>
      </div>
      {person.hours && <HoursEditor hours={person.hours} onChange={(hours) => onChange({ ...person, hours })} />}
    </div>
  );
}

function MenuEditor(props: {
  menu: Menu;
  staff: Staff[];
  onChange: (menu: Menu) => void;
  onRemove: () => void;
}) {
  const { menu, staff, onChange } = props;
  const total = menu.phases.reduce((sum, p) => sum + p.slots, 0) * SLOT;
  const able = menu.staffIds ?? staff.map((s) => s.id);
  const toggle = (id: string, on: boolean) => {
    const next = staff.map((s) => s.id).filter((s) => (s === id ? on : able.includes(s)));
    onChange({ ...menu, staffIds: next.length === staff.length ? undefined : next });
  };
  // Phases alternate, starting and ending with work, so a wait always comes with the work after it.
  const addWait = () =>
    onChange({ ...menu, phases: [...menu.phases, { kind: "wait", slots: 1 }, { kind: "active", slots: 1 }] });

  return (
    <div className="editor">
      <div className="inline">
        <input aria-label="メニューの名前" placeholder="メニューの名前" value={menu.name} onChange={(e) => onChange({ ...menu, name: e.target.value })} />
        <span className="quiet">合計 {total}分</span>
        <button type="button" className="link danger" onClick={props.onRemove}>
          削除
        </button>
      </div>
      <div className="inline">
        {menu.phases.map((phase, i) => (
          <label key={i} className={`phase ${phase.kind}`}>
            {phase.kind === "active" ? "施術" : "待ち"}
            <select
              value={phase.slots}
              onChange={(e) => onChange({ ...menu, phases: replaceAt(menu.phases, i, { ...phase, slots: Number(e.target.value) }) })}
            >
              {Array.from({ length: 12 }, (_, n) => (
                <option key={n} value={n + 1}>
                  {(n + 1) * SLOT}分
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="button" className="link" onClick={addWait}>
          待ちと仕上げを足す
        </button>
        {menu.phases.length > 1 && (
          <button type="button" className="link danger" onClick={() => onChange({ ...menu, phases: menu.phases.slice(0, -2) })}>
            最後の待ちを外す
          </button>
        )}
      </div>
      <div className="inline">
        <span className="quiet">できる人</span>
        {staff.map((s) => (
          <label key={s.id} className="check">
            <input type="checkbox" checked={able.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
            {s.name || "（名前なし）"}
          </label>
        ))}
      </div>
    </div>
  );
}

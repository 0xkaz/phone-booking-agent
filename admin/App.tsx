import { useEffect, useState } from "react";
import { ApiError, api, type Me, type ShopConfig } from "./api";
import { shopTime } from "./format";
import { Loading, prefetch, useData } from "./ui";
import { Calls } from "./screens/Calls";
import { Messages } from "./screens/Messages";
import { More } from "./screens/More";
import { Questions } from "./screens/Questions";
import { Schedule } from "./screens/Schedule";
import { Settings } from "./screens/Settings";
import { Today } from "./screens/Today";
import { Usage } from "./screens/Usage";

const TABS = [
  ["today", "今日"],
  ["schedule", "予約表"],
  ["messages", "折り返し"],
  ["calls", "通話の記録"],
  ["questions", "質問と答え"],
  ["usage", "利用ログ"],
  ["settings", "設定"],
  ["more", "その他"],
] as const;
/** On a phone, these are reached through "その他", so that the tabs fit in one row. */
const UNDER_MORE = ["questions", "usage", "settings"];

export interface ScreenProps {
  /** Path of the shop's data. */
  base: string;
  config: ShopConfig;
  callPath: string;
  /** The part of the address after the tab, such as a call id. */
  detail: string;
  reloadConfig: () => void;
}

const SCREENS: Record<string, (props: ScreenProps) => React.ReactNode> = {
  today: Today,
  schedule: Schedule,
  messages: Messages,
  calls: Calls,
  questions: Questions,
  usage: Usage,
  settings: Settings,
  more: More,
};

const LOGIN_PROBLEMS: Record<string, string> = {
  not_allowed: "このアカウントには、管理画面を使う権限がありません。別のアカウントでログインしてください。",
  not_ready: "Google ログインの鍵が、まだサーバーに登録されていません。",
  failed: "ログインできませんでした。もう一度お試しください。",
};

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [problem, setProblem] = useState(new URLSearchParams(location.search).get("login"));
  useEffect(() => {
    api<Me>("/api/me").then(setMe, (error: ApiError) => {
      if (error.code === "not_allowed") setProblem("not_allowed");
      setMe(null);
    });
  }, []);
  if (me === undefined) {
    return (
      <main className="login">
        <Loading />
      </main>
    );
  }
  if (me === null) return <Login problem={problem} />;
  return <Admin me={me} />;
}

function Login({ problem }: { problem: string | null }) {
  return (
    <main className="login">
      <h1>予約の管理</h1>
      <p>電話で入った予約、折り返し、通話の記録を見る画面です。</p>
      {problem && (
        <p className="problem" role="alert">
          {LOGIN_PROBLEMS[problem] ?? LOGIN_PROBLEMS.failed}
        </p>
      )}
      <a className="button primary" href="/auth/login">
        Google でログイン
      </a>
    </main>
  );
}

function useHash(): [string, string] {
  const read = () => location.hash.slice(1);
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const update = () => setHash(read());
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  const [tab = "", detail = ""] = hash.split("/");
  return [tab in SCREENS ? tab : "today", detail];
}

function Admin({ me }: { me: Me }) {
  const [shopId, setShopId] = useState(me.shops[0]?.id);
  const shop = me.shops.find((s) => s.id === shopId);
  if (!shop) return <main className="login">店がまだ登録されていません。</main>;
  return <ShopAdmin key={shop.id} me={me} shop={shop} onShop={setShopId} />;
}

function ShopAdmin({ me, shop, onShop }: { me: Me; shop: Me["shops"][number]; onShop: (id: string) => void }) {
  const [tab, detail] = useHash();
  const base = `/api/shops/${shop.id}`;
  const { data: config, error, reload } = useData<ShopConfig>(`${base}/config`);
  const Screen = SCREENS[tab]!;
  const timeZone = config?.timeZone;
  useEffect(() => {
    if (!timeZone) return;
    const today = shopTime(Date.now(), timeZone).slice(0, 10);
    prefetch([`${base}/day?date=${today}`, `${base}/messages`, `${base}/calls`]);
  }, [base, timeZone]);

  const logOut = async () => {
    await api("/auth/logout", "POST");
    location.assign("/admin/");
  };

  return (
    <div className="frame">
      <header>
        {me.shops.length > 1 ? (
          <select aria-label="店" value={shop.id} onChange={(e) => onShop(e.target.value)}>
            {me.shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <strong>{config?.name ?? shop.name}</strong>
        )}
        <nav>
          {TABS.map(([id, label]) => (
            <a
              key={id}
              href={`#${id}`}
              className={UNDER_MORE.includes(id) ? "under-more" : id === "more" ? "more" : undefined}
              aria-current={tab === id || (id === "more" && UNDER_MORE.includes(tab)) ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="account">
          <span>{me.email}</span>
          <button type="button" className="link" onClick={logOut}>
            ログアウト
          </button>
        </div>
      </header>
      <main>
        {config ? (
          <Screen base={base} config={config} callPath={shop.callPath} detail={detail} reloadConfig={reload} />
        ) : (
          <Loading error={error} />
        )}
      </main>
    </div>
  );
}

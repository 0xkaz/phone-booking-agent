import { useEffect, useState } from "react";
import { api } from "./api";
import { Problem, useAction } from "./ui";

const SUPPORTED = "serviceWorker" in navigator && "PushManager" in window;

/** Turns notifications for this browser on and off. As a hint, it shows only while they are off. */
export function Notifications({ hint = false }: { hint?: boolean }) {
  const [on, setOn] = useState<boolean | undefined>(undefined);
  const { busy, problem, run } = useAction();

  useEffect(() => {
    if (!SUPPORTED) return;
    navigator.serviceWorker
      .register("/admin/sw.js")
      .then((worker) => worker.pushManager.getSubscription())
      .then((subscription) => setOn(subscription !== null), () => setOn(false));
  }, []);

  if (!SUPPORTED) {
    return hint ? null : (
      <p className="quiet">このブラウザは通知を使えません。iPhone では、共有メニューからホーム画面に追加して開くと使えます。</p>
    );
  }
  if (on === undefined || (hint && on)) return null;

  const turnOn = async () => {
    if ((await Notification.requestPermission()) !== "granted") {
      throw new Error("ブラウザの設定で、このサイトの通知を許可してください。");
    }
    const { key } = await api<{ key: string | null }>("/api/push");
    if (!key) throw new Error("通知の鍵が、まだサーバーに登録されていません。");
    const worker = await navigator.serviceWorker.ready;
    const subscription = await worker.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .catch(() => {
        throw new Error("このブラウザの通知サービスにつながりませんでした。");
      });
    try {
      await api("/api/push", "POST", subscription.toJSON());
    } catch (error) {
      await subscription.unsubscribe();
      throw error;
    }
    setOn(true);
  };
  const turnOff = async () => {
    const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (subscription) {
      await api("/api/push", "DELETE", { endpoint: subscription.endpoint });
      await subscription.unsubscribe();
    }
    setOn(false);
  };

  return (
    <div className="notify">
      <p>{on ? "この端末に、予約と折り返しを通知しています。" : "予約や折り返しが入ったら、この端末に通知します。"}</p>
      <button type="button" disabled={busy} onClick={() => run(on ? turnOff : turnOn)}>
        {on ? "通知を止める" : "通知を受け取る"}
      </button>
      <Problem text={problem} />
    </div>
  );
}

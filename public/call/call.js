import { Speaker, ringback } from "./speaker.js";

const base = location.pathname.replace(/\/$/, "");
const element = (id) => document.getElementById(id);
const [callButton, hangUpButton, muteButton] = ["call", "hangup", "mute"].map(element);

const ENDINGS = {
  completed: "通話が終わりました",
  caller_hung_up: "通話を終了しました",
  time_limit: "通話時間の上限になったため、終了しました",
  call_limit: "本日の受付は終了しました",
  account_limit: "このアカウントでかけられる、今日の回数を使い切りました",
  failed: "ただいま電話に出られません",
  microphone:
    "マイクを使えません。アドレス欄の横のボタンから、このサイトのマイクを「許可」にして、もう一度かけてください",
  no_microphone: "マイクが見つかりません。マイクをつないで、もう一度かけてください",
};
/** Endings that leave the caller without help, so the shop's number is shown. */
const UNSERVED = ["time_limit", "call_limit", "account_limit", "failed", "microphone", "no_microphone"];

const LOGIN_PROBLEMS = {
  not_ready: "ただいまログインできません",
  failed: "ログインできませんでした。もう一度お試しください",
};

/** The call in progress, or null. */
let current = null;
/** The Google account in use, or null before login. */
let account = null;
/** Whether the shop is only for trying the service, so that nobody answers at its number. */
let trial = false;

const RESULTS = { booked: "予約を入れました", changed: "予約を変えました", cancelled: "予約を取り消しました" };

/** "2027-01-12T10:00" to "1月12日（火）10:00" */
function moment(local) {
  const [date, time] = local.split("T");
  const day = new Date(`${date}T00:00:00Z`);
  return `${day.getUTCMonth() + 1}月${day.getUTCDate()}日（${"日月火水木金土"[day.getUTCDay()]}）${time}`;
}

const describe = (b) => `${moment(b.startsAt)}〜${b.endsAt.slice(11)}`;

/** A list item with a strong first line and a quieter second one. */
function item(title, detail) {
  const li = document.createElement("li");
  const strong = document.createElement("strong");
  strong.textContent = title;
  const span = document.createElement("span");
  span.textContent = detail;
  li.append(strong, span);
  return li;
}

function showResult(changes) {
  const items = changes.map((change) =>
    change.kind === "message"
      ? item("店への伝言を残しました", change.summary)
      : item(
          RESULTS[change.kind],
          `${describe(change.booking)} ${change.booking.menuName}、担当 ${change.booking.staffName}、${change.booking.name} 様`,
        ),
  );
  if (items.length === 0) items.push(item("予約も伝言も、入っていません", "確定する前に通話が終わったときも、予約は入りません。"));
  element("result").querySelector("ul").replaceChildren(...items);
  element("result").hidden = false;
}

function showBookings(bookings) {
  const items = bookings.map((booking) => {
    const li = item(describe(booking), `${booking.menuName}、担当 ${booking.staffName}、${booking.name} 様`);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "取り消す";
    button.setAttribute("aria-label", `${describe(booking)} の予約を取り消す`);
    button.addEventListener("click", () => cancelBooking(booking, button));
    li.append(button);
    return li;
  });
  element("bookings").querySelector("ul").replaceChildren(...items);
}

async function cancelBooking(booking, button) {
  if (!confirm(`${describe(booking)} ${booking.menuName}の予約を取り消しますか。元には戻せません。`)) return;
  button.disabled = true;
  const response = await fetch(`${base}/cancel`, { method: "POST", body: booking.bookingId }).catch(() => null);
  element("result").hidden = true;
  const failed = response?.status === 409 ? "この予約は、もう取り消せません" : "取り消せませんでした。もう一度お試しください";
  element("status").textContent = response?.ok ? "予約を取り消しました" : failed;
  button.disabled = false;
  await loadShop().catch(() => {});
}

function show(state, status) {
  document.body.dataset.state = state;
  const busy = state === "ringing" || state === "talking";
  callButton.hidden = busy || !account;
  element("login").hidden = busy || account !== null;
  element("account").hidden = busy || !account;
  hangUpButton.hidden = !busy;
  muteButton.hidden = state !== "talking";
  element("intro").hidden = busy;
  // Following a link would end the call.
  element("links").hidden = busy;
  element("trial").hidden = !trial;
  element("bookings").hidden = busy || !account?.bookings.length;
  element("timer").hidden = state !== "talking";
  element("status").textContent = status;
}

async function call() {
  show("ringing", "呼び出しています");
  element("fallback").hidden = true;
  element("result").hidden = true;
  // Created inside the tap, because phones refuse to play sound otherwise.
  const playback = new AudioContext({ sampleRate: 24000 });
  const capture = new AudioContext();
  const mine = { changes: [], cleanups: [() => playback.close(), () => capture.close()] };
  current = mine;
  mine.stopRinging = ringback(playback);

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (error) {
    if (current === mine) end(error.name === "NotFoundError" ? "no_microphone" : "microphone");
    return;
  }
  mine.track = stream.getAudioTracks()[0];
  const stopTrack = () => mine.track.stop();
  if (current !== mine) return stopTrack();
  mine.cleanups.push(stopTrack);
  try {
    await capture.audioWorklet.addModule("/call/microphone-worklet.js");
  } catch {
    if (current === mine) end("failed");
    return;
  }
  if (current !== mine) return;

  const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}${base}/socket`);
  socket.binaryType = "arraybuffer";
  mine.socket = socket;
  const send = (data) => socket.readyState === WebSocket.OPEN && socket.send(data);

  const microphone = new AudioWorkletNode(capture, "microphone");
  microphone.port.onmessage = ({ data }) => send(data);
  capture.createMediaStreamSource(stream).connect(microphone);

  const speaker = new Speaker(playback, (output, seconds, done) =>
    send(JSON.stringify({ type: "played", output, seconds, done })),
  );
  mine.cleanups.unshift(() => speaker.close());

  socket.onmessage = ({ data }) => {
    if (current !== mine) return;
    if (data instanceof ArrayBuffer) {
      if (!mine.answered) answered(mine);
      speaker.play(new DataView(data).getUint32(0, true), data.slice(4));
      return;
    }
    const message = JSON.parse(data);
    if (message.type === "finish") speaker.finish(message.output);
    if (message.type === "clear") speaker.clear(message.output);
    if (message.type === "result") mine.changes = message.changes;
    if (message.type === "ended") end(message.reason);
  };
  socket.onclose = () => current === mine && end("failed");
}

function answered(mine) {
  mine.answered = true;
  mine.stopRinging();
  show("talking", "通話中");
  const startedAt = Date.now();
  const tick = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    element("timer").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  tick();
  const timer = setInterval(tick, 1000);
  mine.cleanups.push(() => clearInterval(timer));
}

function end(reason) {
  const { answered, changes, cleanups, socket } = current;
  current = null;
  cleanups.forEach((cleanup) => cleanup());
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "hangup" }));
  }
  socket?.close();
  muteButton.setAttribute("aria-pressed", "false");
  show("idle", ENDINGS[reason] ?? ENDINGS.failed);
  callButton.textContent = "もう一度かける";
  element("fallback").hidden = trial || !UNSERVED.includes(reason);
  if (answered) showResult(changes);
  callButton.focus({ preventScroll: true });
  loadShop().catch(() => {});
}

async function loadShop() {
  const response = await fetch(`${base}/shop`);
  if (!response.ok) throw new Error(String(response.status));
  const shop = await response.json();
  if (current) return;
  account = shop.account;
  trial = shop.trial;
  document.title = `${shop.name}に電話で予約`;
  element("shop").textContent = shop.name;
  element("phone").textContent = shop.phone;
  element("phone").href = `tel:${shop.phone}`;
  if (account) {
    const { email, callsLeft, bookings } = account;
    showBookings(bookings);
    const left = callsLeft === null ? "" : `・今日はあと ${callsLeft} 回`;
    const logOutButton = document.createElement("button");
    logOutButton.type = "button";
    logOutButton.textContent = "ログアウト";
    logOutButton.addEventListener("click", logOut);
    element("account").replaceChildren(`${email}${left} `, logOutButton);
    callButton.disabled = callsLeft === 0;
  }
  show("idle", element("status").textContent);
}

async function logOut() {
  await fetch("/auth/logout", { method: "POST" });
  location.reload();
}

callButton.addEventListener("click", call);
hangUpButton.addEventListener("click", () => current && end("caller_hung_up"));
muteButton.addEventListener("click", () => {
  if (!current) return;
  const muted = muteButton.getAttribute("aria-pressed") !== "true";
  muteButton.setAttribute("aria-pressed", String(muted));
  // A disabled track still produces silence, which keeps the line alive.
  current.track.enabled = !muted;
});
addEventListener("pagehide", () => current && end("caller_hung_up"));

element("login").href = `/auth/login?next=${encodeURIComponent(base)}`;
try {
  await loadShop();
  const problem = new URLSearchParams(location.search).get("login");
  if (problem && !account) show("idle", LOGIN_PROBLEMS[problem] ?? LOGIN_PROBLEMS.failed);
} catch {
  element("status").textContent = "ページを開けませんでした。時間をおいて読み込み直してください";
}

import { Speaker, ringback } from "./speaker.js";

const base = location.pathname.replace(/\/$/, "");
const element = (id) => document.getElementById(id);
const [callButton, hangUpButton, muteButton] = ["call", "hangup", "mute"].map(element);

const ENDINGS = {
  completed: "通話が終わりました",
  caller_hung_up: "通話を終了しました",
  time_limit: "通話時間の上限になったため、終了しました",
  call_limit: "本日の受付は終了しました",
  failed: "ただいま電話に出られません",
  microphone: "マイクを使えません。ブラウザの設定でマイクを許可してください",
};
/** Endings that leave the caller without help, so the shop's number is shown. */
const UNSERVED = ["time_limit", "call_limit", "failed", "microphone"];

/** The call in progress, or null. */
let current = null;

function show(state, status) {
  document.body.dataset.state = state;
  const busy = state === "ringing" || state === "talking";
  callButton.hidden = busy;
  hangUpButton.hidden = !busy;
  muteButton.hidden = state !== "talking";
  element("intro").hidden = busy;
  element("timer").hidden = state !== "talking";
  element("status").textContent = status;
}

async function call() {
  show("ringing", "呼び出しています");
  element("fallback").hidden = true;
  // Created inside the tap, because phones refuse to play sound otherwise.
  const playback = new AudioContext({ sampleRate: 24000 });
  const capture = new AudioContext();
  const mine = { cleanups: [() => playback.close(), () => capture.close()] };
  current = mine;
  mine.stopRinging = ringback(playback);

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch {
    if (current === mine) end("microphone");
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
  const { cleanups, socket } = current;
  current = null;
  cleanups.forEach((cleanup) => cleanup());
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "hangup" }));
  }
  socket?.close();
  muteButton.setAttribute("aria-pressed", "false");
  show("idle", ENDINGS[reason] ?? ENDINGS.failed);
  callButton.textContent = "もう一度かける";
  element("fallback").hidden = !UNSERVED.includes(reason);
  callButton.focus();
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

try {
  const response = await fetch(`${base}/shop`);
  if (!response.ok) throw new Error(String(response.status));
  const shop = await response.json();
  document.title = `${shop.name}に電話で予約`;
  element("shop").textContent = shop.name;
  element("phone").textContent = shop.phone;
  element("phone").href = `tel:${shop.phone}`;
  show("idle", "");
  callButton.disabled = false;
} catch {
  show("idle", "ページを開けませんでした。時間をおいて読み込み直してください");
}

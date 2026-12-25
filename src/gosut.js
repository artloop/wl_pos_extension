import { LiveBook } from "./normalize.js";

const MARKETS = ["stock", "futures", "currency"];

export function connectGosut({ url, listenKey, subaccountId, seed, onChange, onClose }) {
  const book = new LiveBook();
  if (seed) book.seed(seed);
  const socket = new WebSocket(url);
  let seq = 0;
  let loggedOn = false;
  let closed = false;

  const send = (payload) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  };

  socket.onopen = () => {
    send({ cid: "logon", cmd: "logon", p: { listen_key: listenKey, subaccount_id: subaccountId } });
  };
  socket.onmessage = (event) => {
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;
    if (frame.cmd === "logon") {
      if (frame.code !== 0) {
        socket.close();
        return;
      }
      loggedOn = true;
      for (const market of MARKETS) {
        seq += 1;
        send({ cid: `pos-${seq}`, cmd: "get_positions", p: { p: 0, s: market, active: true, limit: 100 } });
        seq += 1;
        send({
          cid: `ord-${seq}`,
          cmd: "get_orders",
          p: { p: 0, s: market, active: true, sort: "desc", limit: 100 },
        });
      }
      seq += 1;
      send({ cid: `sum-${seq}`, cmd: "get_cabinet_summary" });
      return;
    }
    if (!loggedOn) return;
    if (book.apply(frame) && book.ready) onChange(book.snapshot());
  };
  socket.onclose = () => {
    if (closed) return;
    closed = true;
    onClose?.();
  };
  socket.onerror = () => {};

  return {
    book,
    close() {
      closed = true;
      if (socket.readyState < WebSocket.CLOSING) socket.close();
    },
  };
}

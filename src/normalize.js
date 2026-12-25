const MARKETS = ["stock", "futures", "currency"];
const SELL = new Set(["sell", "short", "s", "продажа"]);
const ACTIVE_ORDER = new Set(["new", "open", "partially_filled", "to_be_cancelled", ""]);
const CLOSED_POSITION = new Set(["closed", "closing_failed"]);
const CURRENCY_BOARDS = new Set(["CETS", "CNGD", "CETS_MTL", "CETS_SU"]);

export function emptySnapshot() {
  return { stock: [], futures: [], currency: [] };
}

export function marketOf(ticker, known) {
  if (known && known[ticker]) return known[ticker];
  if (String(ticker).includes(":")) {
    const board = String(ticker).split(":")[1].toUpperCase();
    if (CURRENCY_BOARDS.has(board) || board.startsWith("CETS")) return "currency";
    return "stock";
  }
  return "futures";
}

export function normalizeRest(positions, orders, markets) {
  const tools = new Map();
  for (const ticker of tickersOf(positions)) {
    const name = typeof ticker.name === "string" ? ticker.name : "";
    if (!name) continue;
    const market = marketOf(name, markets);
    const item = ensure(tools, market, name);
    let signed = 0;
    let opened = 0;
    let realized = 0;
    let commission = 0;
    let openedAt = null;
    for (const row of Array.isArray(ticker.positions) ? ticker.positions : []) {
      if (!row || typeof row !== "object") continue;
      signed += signedVolume(row.volume, row.direction);
      opened += num(row.unrealized_pnl);
      realized += num(row.pnl);
      commission += num(row.commission);
      if (typeof row.open_at === "string" && (openedAt == null || row.open_at < openedAt)) openedAt = row.open_at;
    }
    item.position = String(signed);
    item.type = typeOf(signed);
    item.openedFinancialResult = text(opened);
    item.expectedFinancialResult = text(realized + opened);
    item.commission = text(commission);
    item.time = openedAt;
  }
  for (const ticker of tickersOf(orders)) {
    const name = typeof ticker.name === "string" ? ticker.name : "";
    if (!name) continue;
    const market = marketOf(name, markets);
    const item = ensure(tools, market, name);
    for (const row of Array.isArray(ticker.orders) ? ticker.orders : []) {
      const order = restOrder(row);
      if (order) item.orders.push(order);
    }
  }
  return finish(tools);
}

export function applySummary(snapshot, summary) {
  if (!summary || typeof summary !== "object") return snapshot;
  const tiles = new Map();
  for (const section of Array.isArray(summary.sections) ? summary.sections : []) {
    if (!section || !MARKETS.includes(section.s)) continue;
    for (const tile of Array.isArray(section.tiles) ? section.tiles : []) {
      if (tile && typeof tile.t === "string" && tile.t) tiles.set(`${section.s}\n${tile.t}`, tile);
    }
  }
  if (!tiles.size) return snapshot;
  for (const market of MARKETS) {
    for (const item of snapshot[market] || []) {
      const tile = tiles.get(`${market}\n${item.tool}`);
      if (!tile) continue;
      item.expectedFinancialResult = text(num(tile.result) + num(item.openedFinancialResult));
      if (tile.commission != null) item.commission = String(tile.commission);
    }
  }
  return snapshot;
}

export class LiveBook {
  constructor() {
    this.positions = new Map();
    this.orders = new Map();
    this.tiles = new Map();
    this.ready = false;
  }

  seed(snapshot) {
    this.positions.clear();
    this.orders.clear();
    for (const market of MARKETS) {
      for (const item of snapshot?.[market] || []) {
        if (!item || typeof item.tool !== "string") continue;
        this.positions.set(`${market}\n${item.tool}`, {
          market,
          tool: item.tool,
          volume: int(item.position),
          upnl: item.openedFinancialResult,
          pnl: null,
          commission: item.commission,
          time: item.time,
          expected: item.expectedFinancialResult,
        });
        for (const order of item.orders || []) {
          const parsed = legacyOrder(order, market, item.tool);
          if (parsed) this.orders.set(parsed.id, parsed);
        }
      }
    }
    this.ready = true;
  }

  apply(frame) {
    if (!frame || typeof frame !== "object") return false;
    if (frame.e === "positions") return this.positionsFrame(frame.d);
    if (frame.e === "order" || frame.e === "orders") return this.ordersFrame(frame.d, frame.s);
    if (frame.e === "cabinet_summary") return this.summary(frame.d);
    if (frame.cmd === "get_positions" && frame.code === 0) return this.positionsReply(frame);
    if (frame.cmd === "get_orders" && frame.code === 0) return this.ordersReply(frame);
    if (frame.cmd === "get_cabinet_summary" && frame.code === 0) return this.summary(frame.d);
    return false;
  }

  snapshot() {
    const tools = new Map();
    for (const row of this.positions.values()) {
      const item = ensure(tools, row.market, row.tool);
      const signed = int(row.volume);
      item.position = String(signed);
      item.type = typeOf(signed);
      item.openedFinancialResult = row.upnl == null ? null : text(num(row.upnl));
      item.commission = row.commission == null ? null : text(num(row.commission));
      item.time = row.time ?? null;
      let expected = row.expected;
      if (expected == null && row.pnl != null) expected = text(num(row.pnl) + num(row.upnl));
      item.expectedFinancialResult = expected == null ? null : text(num(expected));
    }
    for (const order of this.orders.values()) {
      const item = ensure(tools, order.market, order.tool);
      item.orders.push({
        orderNumber: order.id,
        direction: order.direction,
        lots: order.lots,
        price: order.price,
      });
    }
    const snapshot = finish(tools);
    if (this.tiles.size) {
      applySummary(snapshot, {
        sections: MARKETS.map((market) => ({
          s: market,
          tiles: [...this.tiles.entries()].filter(([key]) => key.startsWith(`${market}\n`)).map(([, tile]) => tile),
        })),
      });
    }
    return snapshot;
  }

  positionsFrame(data) {
    if (!data || !MARKETS.includes(data.s)) return false;
    const rows = Array.isArray(data.l) ? data.l : [];
    if (data.T === "snap") {
      for (const key of [...this.positions.keys()]) {
        if (key.startsWith(`${data.s}\n`)) this.positions.delete(key);
      }
    }
    let changed = data.T === "snap";
    for (const row of rows) {
      if (this.putPosition(data.s, row)) changed = true;
    }
    this.ready = true;
    return changed;
  }

  positionsReply(frame) {
    const data = frame.d && typeof frame.d === "object" ? frame.d : {};
    return this.positionsFrame({ s: data.s || frame.s, T: "snap", l: Array.isArray(data.l) ? data.l : [] });
  }

  putPosition(market, row) {
    if (!row || typeof row.t !== "string" || !row.t) return false;
    const status = String(row.st || "open");
    const volume = int(row.v);
    const key = `${market}\n${row.t}`;
    if (CLOSED_POSITION.has(status) || volume === 0) return this.positions.delete(key);
    const current = {
      market,
      tool: row.t,
      volume,
      upnl: row.upnl,
      pnl: row.pnl,
      commission: row.commission,
      time: row.ts,
      expected: null,
    };
    const previous = this.positions.get(key);
    this.positions.set(key, current);
    return JSON.stringify(previous) !== JSON.stringify(current);
  }

  ordersFrame(data, section) {
    if (data && Array.isArray(data.l)) {
      const market = MARKETS.includes(data.s) ? data.s : section;
      if (!MARKETS.includes(market)) return false;
      if (data.T === "snap") {
        for (const [id, order] of this.orders) {
          if (order.market === market) this.orders.delete(id);
        }
      }
      let changed = data.T === "snap";
      for (const row of data.l) {
        if (this.putOrder(market, row)) changed = true;
      }
      this.ready = true;
      return changed;
    }
    const market = MARKETS.includes(section) ? section : data?.s;
    return this.putOrder(MARKETS.includes(market) ? market : null, data);
  }

  ordersReply(frame) {
    const data = frame.d && typeof frame.d === "object" ? frame.d : {};
    return this.ordersFrame({ s: data.s || frame.s, T: "snap", l: Array.isArray(data.l) ? data.l : [] }, data.s || frame.s);
  }

  putOrder(market, row) {
    if (!row || typeof row !== "object") return false;
    const id = Number(row.id);
    if (!Number.isFinite(id)) return false;
    const status = String(row.st || "open");
    if (!ACTIVE_ORDER.has(status) || typeof row.t !== "string" || !row.t) return this.orders.delete(id);
    const resolved = MARKETS.includes(market) ? market : marketOf(row.t);
    let remaining = int(row.v) - int(row.eq);
    if (remaining <= 0) remaining = int(row.v);
    const current = {
      id,
      market: resolved,
      tool: row.t,
      direction: row.s || row.direction,
      lots: remaining,
      price: row.p == null ? null : String(row.p),
    };
    const previous = this.orders.get(id);
    this.orders.set(id, current);
    this.ready = true;
    return JSON.stringify(previous) !== JSON.stringify(current);
  }

  summary(data) {
    if (!data || typeof data !== "object") return false;
    let changed = false;
    for (const section of Array.isArray(data.sections) ? data.sections : []) {
      if (!section || !MARKETS.includes(section.s)) continue;
      for (const tile of Array.isArray(section.tiles) ? section.tiles : []) {
        if (!tile || typeof tile.t !== "string") continue;
        const key = `${section.s}\n${tile.t}`;
        if (JSON.stringify(this.tiles.get(key)) !== JSON.stringify(tile)) {
          this.tiles.set(key, tile);
          changed = true;
        }
      }
    }
    return changed;
  }
}

export function pickSubaccount(me) {
  const rows = Array.isArray(me?.subaccounts) ? me.subaccounts : [];
  for (const row of rows) {
    if (!row || (row.status && row.status !== "active")) continue;
    const id = Number(row.id);
    if (Number.isFinite(id)) return id;
  }
  throw new Error("Неожиданный ответ кабинета");
}

function tickersOf(payload) {
  return Array.isArray(payload?.tickers) ? payload.tickers.filter((row) => row && typeof row === "object") : [];
}

function ensure(tools, market, tool) {
  const key = `${market}\n${tool}`;
  if (!tools.has(key)) {
    tools.set(key, {
      market,
      type: null,
      tool,
      position: "0",
      time: null,
      orderCount: 0,
      orders: [],
      expectedFinancialResult: null,
      openedFinancialResult: null,
      commission: null,
    });
  }
  return tools.get(key);
}

function finish(tools) {
  const snapshot = emptySnapshot();
  for (const item of tools.values()) {
    item.orderCount = item.orders.reduce((sum, order) => sum + int(order.lots), 0);
    if (item.position === "0" && !item.orders.length && !num(item.commission)) continue;
    const { market, ...row } = item;
    snapshot[market].push(row);
  }
  for (const market of MARKETS) snapshot[market].sort((left, right) => left.tool.localeCompare(right.tool));
  return snapshot;
}

function restOrder(row) {
  if (!row || typeof row !== "object") return null;
  return {
    orderNumber: row.id,
    direction: row.direction,
    lots: row.balance ?? row.quantity,
    price: row.price == null ? null : String(row.price),
  };
}

function legacyOrder(row, market, tool) {
  const id = Number(row?.orderNumber);
  if (!Number.isFinite(id)) return null;
  return {
    id,
    market,
    tool,
    direction: row.direction,
    lots: row.lots,
    price: row.price == null ? null : String(row.price),
  };
}

function signedVolume(volume, direction) {
  const value = Math.abs(int(volume));
  return SELL.has(String(direction || "").toLowerCase()) ? -value : value;
}

function typeOf(signed) {
  if (signed < 0) return "short";
  if (signed > 0) return "long";
  return null;
}

function int(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function text(value) {
  return String(value);
}

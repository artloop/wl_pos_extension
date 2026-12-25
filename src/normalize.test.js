import assert from "node:assert/strict";
import test from "node:test";
import { LiveBook, marketOf, normalizeRest } from "./normalize.js";

test("REST snapshot keeps an orders-only futures ticker", () => {
  const snapshot = normalizeRest(
    {
      tickers: [
        {
          name: "SBER:TQBR",
          positions: [{ volume: 100, direction: "buy", unrealized_pnl: "10.5", pnl: "-1.4", commission: "1.4" }],
        },
        {
          name: "SBERF",
          positions: [{ volume: 1, direction: "sell", unrealized_pnl: "-3", commission: "0.18", pnl: "-0.18" }],
        },
      ],
    },
    {
      tickers: [{ name: "AMZNF", orders: [{ id: 7, direction: "buy", balance: 2, quantity: 2, price: "250.5" }] }],
    }
  );
  assert.equal(snapshot.stock[0].tool, "SBER:TQBR");
  assert.equal(snapshot.stock[0].position, "100");
  const futures = Object.fromEntries(snapshot.futures.map((item) => [item.tool, item]));
  assert.equal(futures.SBERF.position, "-1");
  assert.equal(futures.AMZNF.position, "0");
  assert.equal(futures.AMZNF.orderCount, 2);
});

test("ticker heuristic maps boards and futures", () => {
  assert.equal(marketOf("SBER:TQBR"), "stock");
  assert.equal(marketOf("CNYRUB_TOM:CETS"), "currency");
  assert.equal(marketOf("CNY-3.27"), "futures");
});

test("live book treats a cancelled order as removal", () => {
  const book = new LiveBook();
  book.apply({ e: "positions", d: { s: "futures", T: "snap", l: [] } });
  book.apply({
    e: "order",
    s: "futures",
    d: { id: 11, t: "CNY-3.27", s: "buy", p: "12.4", v: 1, eq: 0, st: "open" },
  });
  assert.equal(book.snapshot().futures[0].orders[0].orderNumber, 11);
  book.apply({
    e: "order",
    s: "futures",
    d: { id: 11, t: "CNY-3.27", s: "buy", p: "12.4", v: 1, eq: 0, st: "canceled" },
  });
  assert.deepEqual(book.snapshot().futures, []);
});

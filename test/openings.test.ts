import { expect, it } from "vitest";
import { TUESDAY, taro, unwrap, withEngine, type World } from "./sample";
import type { OpeningsQuery } from "../src/booking/types";

const times = ({ engine }: World, query: Partial<OpeningsQuery> = {}) =>
  unwrap(engine.findOpenings({ menuId: "cut", fromDate: TUESDAY, limit: 100, ...query })).map((o) =>
    o.startsAt.slice(11),
  );

it("offers only starts that finish before closing", () =>
  withEngine((w) => {
    const cut = times(w);
    expect(cut[0]).toBe("10:00");
    expect(cut.at(-1)).toBe("18:00");
    expect(times(w, { menuId: "color" }).at(-1)).toBe("16:30");
  }));

it("lists who is free at each start", () =>
  withEngine(({ engine }) => {
    const openings = unwrap(engine.findOpenings({ menuId: "cut", fromDate: TUESDAY, limit: 100 }));
    const staffAt = (time: string) => openings.find((o) => o.startsAt.endsWith(time))!.staff.map((s) => s.id);
    expect(staffAt("12:30")).toEqual(["aoki"]);
    expect(staffAt("13:00")).toEqual(["aoki", "baba"]);
  }));

it("respects a requested staff member and who can do the menu", () =>
  withEngine((w) => {
    expect(times(w, { staffId: "baba" })[0]).toBe("13:00");
    expect(w.engine.findOpenings({ menuId: "perm", fromDate: TUESDAY, staffId: "baba" })).toMatchObject({
      error: "unknown_staff",
    });
  }));

it("skips weekly and one-off closing days", () =>
  withEngine((w) => {
    expect(times(w, { fromDate: "2027-01-11" })).toEqual([]);
    expect(times(w, { fromDate: "2027-01-20" })).toEqual([]);
    const next = unwrap(
      w.engine.findOpenings({ menuId: "cut", fromDate: "2027-01-11", toDate: "2027-01-13", limit: 1 }),
    );
    expect(next[0]!.startsAt).toBe("2027-01-12T10:00");
  }));

it("orders openings by closeness to the wanted time", () =>
  withEngine((w) => {
    w.book("cut", `${TUESDAY}T15:00`, taro, "aoki");
    expect(times(w, { staffId: "aoki", near: "15:00", limit: 2 })).toEqual(["14:00", "16:00"]);
  }));

it("does not offer the past, too short notice or too far ahead", () =>
  withEngine((w) => {
    w.clock.set(`${TUESDAY}T11:10`);
    expect(times(w)[0]).toBe("12:30");
    expect(times(w, { fromDate: "2027-01-10" })).toEqual([]);
    expect(times(w, { fromDate: "2027-04-06" })).toEqual([]);
  }));

it("closes every slot a block touches, for one person or the whole shop", () =>
  withEngine((w) => {
    const { blockId } = unwrap(
      w.engine.addBlock({ staffId: "aoki", startsAt: `${TUESDAY}T10:00`, endsAt: `${TUESDAY}T11:10` }),
    );
    expect(times(w)[0]).toBe("11:30");
    w.engine.addBlock({ staffId: null, startsAt: `${TUESDAY}T00:00`, endsAt: `${TUESDAY}T18:00` });
    expect(times(w)).toEqual(["18:00"]);
    w.engine.removeBlock(blockId);
    expect(times(w)).toEqual(["18:00"]);
  }));

it("does not count the asking call's own hold as taken", () =>
  withEngine((w) => {
    unwrap(w.engine.hold({ callId: "c1", menuId: "cut", startsAt: `${TUESDAY}T10:00`, staffId: "aoki" }));
    expect(times(w)[0]).toBe("11:00");
    expect(times(w, { callId: "c1" })[0]).toBe("10:00");
  }));

it("rejects malformed questions", () =>
  withEngine(({ engine }) => {
    expect(engine.findOpenings({ menuId: "cut", fromDate: "2027-02-30" })).toMatchObject({ error: "invalid_input" });
    expect(engine.findOpenings({ menuId: "cut", fromDate: TUESDAY, near: "3pm" })).toMatchObject({
      error: "invalid_input",
    });
    expect(engine.findOpenings({ menuId: "nope", fromDate: TUESDAY })).toMatchObject({ error: "unknown_menu" });
  }));

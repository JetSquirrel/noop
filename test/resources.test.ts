import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskNews, staleDerivedData, type DiskNews } from "../src/resources";

const plist = (date: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>LastAccessedDate</key><date>${date}</date>
<key>WorkspacePath</key><string>/x/App.xcworkspace</string></dict></plist>`;

test.skipIf(process.platform !== "darwin")("staleDerivedData picks idle and orphaned project folders only", async () => {
  const root = mkdtempSync(join(tmpdir(), "dd-"));
  const now = Date.parse("2026-11-06T00:00:00Z");
  const mk = (name: string, date?: string) => {
    mkdirSync(join(root, name));
    if (date) writeFileSync(join(root, name, "info.plist"), plist(date));
  };
  mk("App-active", "2026-11-05T00:00:00Z");
  mk("App-idle", "2026-10-20T00:00:00Z");
  mk("App-orphan");
  utimesSync(join(root, "App-orphan"), new Date(now - 3 * 86400e3), new Date(now - 3 * 86400e3));
  for (const shared of ["ModuleCache.noindex", "SDKExplicitPrecompiledModules", "Files-abc"]) mk(shared);
  try {
    const got = (await staleDerivedData(root, 7, now)).map((p) => p.slice(root.length + 1)).sort();
    expect(got).toEqual(["App-idle", "App-orphan"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a still-low no-op cleanup journals and alerts once a day, not once per 30-min cycle", () => {
  const st: DiskNews = { journalAt: 0, alertAt: 0, alertFreeGB: Infinity };
  const h = 3600_000;
  const t0 = 100 * h; // long after a hypothetical previous low-disk episode
  // first cycle after the disk went low: both are news
  expect(diskNews(st, t0, true, 0, 26)).toEqual({ journal: true, alert: true });
  // the same cycle 30 min later, then hours later: neither is news
  expect(diskNews(st, t0 + 0.5 * h, true, 0, 26)).toEqual({ journal: false, alert: false });
  expect(diskNews(st, t0 + 10 * h, true, 0, 25)).toEqual({ journal: false, alert: false });
  // the next day: exactly one more of each, not one per cycle
  expect(diskNews(st, t0 + 25 * h, true, 0, 25)).toEqual({ journal: true, alert: true });
  expect(diskNews(st, t0 + 25.5 * h, true, 0, 25)).toEqual({ journal: false, alert: false });
  expect(st).toEqual({ journalAt: t0 + 25 * h, alertAt: t0 + 25 * h, alertFreeGB: 25 });
  // ~10GB worse within the day is urgent again; the journal still waits for its own day
  expect(diskNews(st, t0 + 26 * h, true, 0, 15)).toEqual({ journal: false, alert: true });
  expect(diskNews(st, t0 + 26.5 * h, true, 0, 14)).toEqual({ journal: false, alert: false });
});

test("a cleanup that freed something, or a disk back above target, is always news", () => {
  const st: DiskNews = { journalAt: 0, alertAt: 0, alertFreeGB: Infinity };
  const h = 3600_000;
  // freed > 100MB journals every time
  expect(diskNews(st, 10 * h, true, 2e8, 28).journal).toBe(true);
  expect(diskNews(st, 10.1 * h, true, 1.5e8, 30).journal).toBe(true);
  // recovered above target: journal, never alert
  expect(diskNews(st, 10.2 * h, false, 0, 45)).toEqual({ journal: true, alert: false });
});

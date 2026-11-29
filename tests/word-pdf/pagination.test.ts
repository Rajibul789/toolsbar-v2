/**
 * Regression tests for the Word → PDF page planner (lib/word-pdf-pagination.ts).
 *
 * The reported defect: a one-line paragraph followed by an image that fits on a
 * page (990 px on a 1000 px page) was cut through the image, because the only
 * safe break (after the paragraph) left page one almost empty and was rejected
 * by the fill floors, which fell back to a hard cut at the page limit.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  planPages,
  groupIntoWindows,
  maxUnbreakableHeight,
  type BreakCandidate,
  type InkRect,
  type PageSlice,
  type PlanInput,
} from "../../lib/word-pdf-pagination";

const PAGE = 1000;

/** Returns the image rect (if any) that a slice boundary cuts through. */
function cutImage(slices: PageSlice[], images: InkRect[]): InkRect | undefined {
  const last = slices.length - 1;
  for (let i = 0; i < last; i++) {
    const y = slices[i].end;
    const hit = images.find((r) => y > r.top + 1 && y < r.bottom - 1);
    if (hit) return hit;
  }
  return undefined;
}

/** Slices must tile [0, total] exactly, with no gaps or overlaps. */
function assertTiles(slices: PageSlice[], total: number): void {
  assert.equal(slices[0].start, 0);
  for (let i = 1; i < slices.length; i++) assert.equal(slices[i].start, slices[i - 1].end, `gap/overlap before slice ${i}`);
  assert.ok(slices[slices.length - 1].end >= total - 1, "last slice must reach the end of the content");
}

describe("the reported case and its variants", () => {
  test("24 px paragraph + 990 px image on a 1000 px page: image is never cut", () => {
    const image: InkRect = { top: 24, bottom: 1014 };
    const input: PlanInput = {
      totalHeight: 1014,
      pageHeight: PAGE,
      candidates: [{ y: 24, tier: 1 }, { y: 1014, tier: 1 }],
      inkRects: [{ top: 0, bottom: 24 }, image],
    };
    const slices = planPages(input);
    assert.equal(cutImage(slices, [image]), undefined, "the image must not be cut");
    assert.deepEqual(slices.map((s) => s.hardCut), [false, false]);
    assert.deepEqual(slices.map((s) => [s.start, s.end]), [[0, 24], [24, 1014]]);
  });

  test("72 px (three-line) paragraph + 990 px image", () => {
    const image: InkRect = { top: 72, bottom: 1062 };
    const slices = planPages({
      totalHeight: 1062,
      pageHeight: PAGE,
      candidates: [{ y: 72, tier: 1 }, { y: 1062, tier: 1 }],
      inkRects: [{ top: 0, bottom: 24 }, { top: 24, bottom: 48 }, { top: 48, bottom: 72 }, image],
    });
    assert.equal(cutImage(slices, [image]), undefined);
    assert.ok(slices.every((s) => !s.hardCut));
    assert.deepEqual(slices.map((s) => [s.start, s.end]), [[0, 72], [72, 1062]]);
  });

  test("control: 400 px of text + 990 px image still breaks before the image", () => {
    const image: InkRect = { top: 400, bottom: 1390 };
    const slices = planPages({
      totalHeight: 1390,
      pageHeight: PAGE,
      candidates: [{ y: 400, tier: 1 }, { y: 1390, tier: 1 }],
      inkRects: [{ top: 0, bottom: 400 }, image],
    });
    assert.deepEqual(slices.map((s) => [s.start, s.end]), [[0, 400], [400, 1390]]);
    assert.ok(slices.every((s) => !s.hardCut));
  });

  test("image taller than a page cannot be placed whole: the cut is flagged, never silent", () => {
    const image: InkRect = { top: 24, bottom: 1524 };
    const slices = planPages({
      totalHeight: 1524,
      pageHeight: PAGE,
      candidates: [{ y: 24, tier: 1 }, { y: 1524, tier: 1 }],
      inkRects: [{ top: 0, bottom: 24 }, image],
    });
    // The paragraph is no longer glued to the start of the cut: the image begins on a fresh page...
    assert.deepEqual([slices[0].start, slices[0].end, slices[0].hardCut], [0, 24, false]);
    // ...and the unavoidable cut through the oversize image is reported via hardCut.
    assert.equal(slices[1].hardCut, true);
    assertTiles(slices, 1524);
  });

  test("an image that fills the page exactly sits whole on its own page", () => {
    const image: InkRect = { top: 30, bottom: 1030 };
    const slices = planPages({
      totalHeight: 1030,
      pageHeight: PAGE,
      candidates: [{ y: 30, tier: 1 }, { y: 1030, tier: 1 }],
      inkRects: [{ top: 0, bottom: 30 }, image],
    });
    assert.equal(cutImage(slices, [image]), undefined);
    assert.ok(slices.every((s) => !s.hardCut));
  });
});

describe("unchanged behaviour", () => {
  test("plain text paginates at line bottoms with no hard cuts", () => {
    const lines = Array.from({ length: 80 }, (_, i): InkRect => ({ top: i * 24, bottom: i * 24 + 20 }));
    const candidates = lines.map((l): BreakCandidate => ({ y: l.bottom, tier: 1 }));
    const slices = planPages({ totalHeight: 1940, pageHeight: PAGE, candidates, inkRects: lines });
    assertTiles(slices, 1940);
    assert.equal(slices[0].end, 980);
    assert.ok(slices.every((s) => !s.hardCut));
  });

  test("a heading is still kept with the block that follows it", () => {
    // 900 px of text, a heading ending at 940 (keepWithNext), then a 200 px paragraph.
    const text: InkRect = { top: 0, bottom: 900 };
    const heading: InkRect = { top: 900, bottom: 940 };
    const para: InkRect = { top: 940, bottom: 1140 };
    const slices = planPages({
      totalHeight: 1140,
      pageHeight: PAGE,
      candidates: [{ y: 900, tier: 1 }, { y: 940, tier: 1, keepWithNext: true }, { y: 1140, tier: 1 }],
      inkRects: [text, heading, para],
    });
    assert.equal(slices[0].end, 900, "page one must end before the heading, not right after it");
  });

  test("a single page needs no planning", () => {
    const slices = planPages({ totalHeight: 500, pageHeight: PAGE, candidates: [], inkRects: [] });
    assert.deepEqual(slices.map((s) => [s.start, s.end, s.hardCut]), [[0, 500, false]]);
  });

  test("rejects a non-positive page height", () => {
    assert.throws(() => planPages({ totalHeight: 10, pageHeight: 0, candidates: [], inkRects: [] }));
  });
});

describe("maxUnbreakableHeight", () => {
  test("leaves room for padding and margins", () => {
    assert.equal(maxUnbreakableHeight(1228, 64), 1164);
  });
  test("never collapses below half a page on degenerate sizes", () => {
    assert.equal(maxUnbreakableHeight(100, 500), 50);
  });
  test("rejects a non-positive page height", () => {
    assert.throws(() => maxUnbreakableHeight(0, 10));
  });
});

describe("property: images that fit on a page are never cut", () => {
  // Small deterministic PRNG so any failure is reproducible from its seed.
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildDocument(seed: number): { input: PlanInput; images: InkRect[] } {
    const rand = mulberry32(seed);
    const candidates: BreakCandidate[] = [];
    const inkRects: InkRect[] = [];
    const images: InkRect[] = [];
    let y = 0;
    const blocks = 5 + Math.floor(rand() * 30);
    for (let b = 0; b < blocks; b++) {
      const kind = rand();
      if (kind < 0.25) {
        // The planner's contract: an image must fit on a page TOGETHER WITH the margin above it, because
        // pages start at the previous block's bottom. The component enforces this with maxUnbreakableHeight
        // (page height minus padding/margin reserve); the generator mirrors it with a 40 px reserve.
        const h = 40 + Math.floor(rand() * (PAGE - 40 - 40));
        const rect = { top: y, bottom: y + h };
        inkRects.push(rect);
        images.push(rect);
        y += h;
        candidates.push({ y, tier: 1 });
        y += Math.floor(rand() * 16); // paragraph margin
      } else if (kind < 0.35) {
        // Heading
        const h = 30 + Math.floor(rand() * 20);
        inkRects.push({ top: y, bottom: y + h });
        y += h;
        candidates.push({ y, tier: 1, keepWithNext: true });
        y += 10;
      } else {
        // Paragraph made of 1-12 lines
        const lines = 1 + Math.floor(rand() * 12);
        for (let l = 0; l < lines; l++) {
          inkRects.push({ top: y, bottom: y + 20 });
          y += 24;
        }
        candidates.push({ y: y - 4, tier: 1 });
        y += 8;
      }
    }
    return { input: { totalHeight: y, pageHeight: PAGE, candidates, inkRects }, images };
  }

  test("300 random documents: no image is cut, slices tile the document, no page overflows", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { input, images } = buildDocument(seed);
      const slices = planPages(input);
      const cut = cutImage(slices, images);
      assert.equal(cut, undefined, `seed ${seed}: image ${JSON.stringify(cut)} was cut at ${JSON.stringify(slices.map((s) => s.end))}`);
      assert.ok(slices.every((s) => !s.hardCut), `seed ${seed}: unexpected hard cut`);
      assertTiles(slices, input.totalHeight);
      for (const s of slices) assert.ok(s.end - s.start <= PAGE + 1, `seed ${seed}: slice ${s.start}-${s.end} exceeds the page`);
    }
  });
});

describe("groupIntoWindows (unchanged)", () => {
  test("keeps at least one slice per window and respects the height limit", () => {
    const slices: PageSlice[] = [
      { start: 0, end: 900, hardCut: false },
      { start: 900, end: 1800, hardCut: false },
      { start: 1800, end: 2700, hardCut: false },
    ];
    const windows = groupIntoWindows(slices, 1900);
    assert.deepEqual(windows.map((w) => w.length), [2, 1]);
    assert.equal(groupIntoWindows(slices, 100).length, 3);
  });
});
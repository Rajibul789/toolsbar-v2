/**
 * Tests for lib/image-load.ts — the helper that guarantees an image load
 * ALWAYS settles. The original Image to PDF code awaited a promise that only
 * listened for `onload`, so a corrupt file left the UI in "processing" forever.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  loadImageElement,
  describeUnreadableImages,
  ImageLoadError,
  type ImageLike,
} from "../../lib/image-load";

type Behaviour = "load" | "error" | "never" | "load-empty" | "load-then-error";

/** A fake <img> that behaves as told once `src` is assigned. */
class FakeImage implements ImageLike {
  onload: ((ev: Event) => unknown) | null = null;
  onerror: ((ev: Event | string) => unknown) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  private source = "";
  constructor(private readonly behaviour: Behaviour, private readonly size: [number, number] = [640, 480]) {}

  get src(): string {
    return this.source;
  }
  set src(value: string) {
    this.source = value;
    const fireLoad = () => {
      this.naturalWidth = this.size[0];
      this.naturalHeight = this.size[1];
      this.onload?.(new Event("load"));
    };
    const fireError = () => this.onerror?.(new Event("error"));
    setTimeout(() => {
      switch (this.behaviour) {
        case "load":
          fireLoad();
          break;
        case "load-empty":
          this.naturalWidth = 0;
          this.naturalHeight = 0;
          this.onload?.(new Event("load"));
          break;
        case "error":
          fireError();
          break;
        case "load-then-error":
          fireLoad();
          fireError(); // late, must be ignored
          break;
        case "never":
          break;
      }
    }, 0);
  }
}

describe("loadImageElement", () => {
  test("resolves with the image once it has decoded", async () => {
    const img = await loadImageElement("blob:ok", () => new FakeImage("load", [800, 600]));
    assert.equal(img.naturalWidth, 800);
    assert.equal(img.naturalHeight, 600);
    assert.equal(img.src, "blob:ok");
  });

  test("rejects with a decode ImageLoadError for a corrupt file (the original code hung here)", async () => {
    await assert.rejects(
      () => loadImageElement("blob:corrupt", () => new FakeImage("error")),
      (err: unknown) => err instanceof ImageLoadError && err.reason === "decode"
    );
  });

  test("rejects when the image decodes to zero pixels", async () => {
    await assert.rejects(
      () => loadImageElement("blob:empty", () => new FakeImage("load-empty")),
      (err: unknown) => err instanceof ImageLoadError && err.reason === "empty"
    );
  });

  test("rejects on timeout when neither event ever fires", async () => {
    const started = Date.now();
    await assert.rejects(
      () => loadImageElement("blob:stuck", () => new FakeImage("never"), 40),
      (err: unknown) => err instanceof ImageLoadError && err.reason === "timeout"
    );
    assert.ok(Date.now() - started < 1000, "must give up promptly, not hang");
  });

  test("a late error after a successful load does not change the result", async () => {
    const img = await loadImageElement("blob:both", () => new FakeImage("load-then-error"));
    assert.equal(img.naturalWidth, 640);
  });

  test("detaches its handlers once settled (no leaks, no late callbacks)", async () => {
    const ok = await loadImageElement("blob:ok", () => new FakeImage("load"));
    assert.equal(ok.onload, null);
    assert.equal(ok.onerror, null);

    let failed: FakeImage | undefined;
    await assert.rejects(() =>
      loadImageElement("blob:bad", () => {
        failed = new FakeImage("error");
        return failed;
      })
    );
    assert.equal(failed?.onload, null);
    assert.equal(failed?.onerror, null);
  });

  test("a failure of one image does not affect the next (sequential use)", async () => {
    const results: string[] = [];
    for (const behaviour of ["load", "error", "load"] as const) {
      try {
        await loadImageElement("blob:x", () => new FakeImage(behaviour));
        results.push("ok");
      } catch (err) {
        results.push(err instanceof ImageLoadError ? err.reason : "other");
      }
    }
    assert.deepEqual(results, ["ok", "decode", "ok"]);
  });
});

describe("describeUnreadableImages", () => {
  test("names a single file", () => {
    const msg = describeUnreadableImages(["holiday.jpg"]);
    assert.match(msg, /holiday\.jpg/);
    assert.match(msg, /Remove it/);
  });

  test("lists a few files", () => {
    const msg = describeUnreadableImages(["a.jpg", "b.png"]);
    assert.match(msg, /^2 images/);
    assert.match(msg, /a\.jpg, b\.png/);
    assert.match(msg, /Remove them/);
  });

  test("truncates long lists but keeps the count honest", () => {
    const msg = describeUnreadableImages(["1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg"]);
    assert.match(msg, /^5 images/);
    assert.match(msg, /1\.jpg, 2\.jpg, 3\.jpg and 2 more/);
    assert.ok(!msg.includes("4.jpg"));
  });

  test("returns an empty string for no files", () => {
    assert.equal(describeUnreadableImages([]), "");
  });
});
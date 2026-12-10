/**
 * tests/helpers/dom-env.ts
 *
 * Minimal DOM environment for rendering the real admin pages in tests, built
 * on happy-dom (a dev dependency). It is deliberately a helper and not a test:
 * its filename does not end in ".test.ts", so `npm test` never runs it directly.
 *
 * It installs the browser globals React DOM needs, provides a scripted `fetch`,
 * and exposes small helpers for typing into controlled inputs and clicking.
 */

import { Window } from "happy-dom";
import * as React from "react";
import { createElement, act, type ReactElement } from "react";
import type { Root } from "react-dom/client";

type GlobalWithReactAct = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

const GLOBAL_KEYS = [
  "window", "self", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLButtonElement",
  "HTMLSelectElement", "HTMLTextAreaElement", "HTMLIFrameElement", "Element", "Node", "Text",
  "Event", "MouseEvent", "KeyboardEvent", "InputEvent", "FocusEvent", "CustomEvent",
  "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
  "localStorage", "sessionStorage", "confirm", "alert",
] as const;

export interface FetchCall { url: string; method: string; body: string | null }
export type FetchRoute = (call: FetchCall) => { status?: number; json: unknown } | undefined;

export interface DomEnv {
  window: Window;
  fetchCalls: FetchCall[];
  setRoutes(routes: FetchRoute[]): void;
  mount(element: ReactElement): Promise<Root>;
  settle(): Promise<void>;
  teardown(): void;
}

/**
 * React DOM decides at import time whether a DOM exists (it caches `canUseDOM`
 * and, from it, whether native `input` events are supported). So it must be
 * imported only AFTER the globals below are installed — hence the async factory
 * and the dynamic import.
 */
export async function createDomEnv(): Promise<DomEnv> {
  const window = new Window({ url: "http://localhost/", width: 1280, height: 800 });
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();

  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = (window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  (globalThis as GlobalWithReactAct).IS_REACT_ACT_ENVIRONMENT = true;
  // Next compiles pages with the automatic JSX runtime; tsx (used by `npm test`)
  // uses the classic one, which needs `React` in scope. Test-only shim.
  saved.set("React", Object.getOwnPropertyDescriptor(globalThis, "React"));
  Object.defineProperty(globalThis, "React", { value: React, configurable: true, writable: true });
  Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
  Object.defineProperty(globalThis, "confirm", { value: () => true, configurable: true, writable: true });

  const fetchCalls: FetchCall[] = [];
  let routes: FetchRoute[] = [];
  saved.set("fetch", Object.getOwnPropertyDescriptor(globalThis, "fetch"));
  g.fetch = async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = typeof input === "string" ? input : String((input as { url?: string }).url ?? input);
    const call: FetchCall = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
    };
    fetchCalls.push(call);
    for (const route of routes) {
      const hit = route(call);
      if (hit) {
        return new Response(JSON.stringify(hit.json), {
          status: hit.status ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    return new Response(JSON.stringify({ error: `no scripted route for ${call.method} ${url}` }), { status: 404 });
  };

  const { createRoot } = await import("react-dom/client");
  const roots: Root[] = [];

  return {
    window,
    fetchCalls,
    setRoutes(next) { routes = next; },
    async mount(element) {
      const container = window.document.createElement("div");
      window.document.body.appendChild(container);
      const root = createRoot(container as unknown as HTMLElement);
      roots.push(root);
      await act(async () => { root.render(createElement(() => element)); });
      return root;
    },
    async settle() {
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    },
    teardown() {
      for (const root of roots) { try { act(() => root.unmount()); } catch { /* already gone */ } }
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      delete (globalThis as GlobalWithReactAct).IS_REACT_ACT_ENVIRONMENT;
      window.happyDOM.abort();
    },
  };
}

/** Set a controlled input's value the way a user's keystroke does, then flush React. */
export async function typeInto(input: Element, value: string): Promise<void> {
  const el = input as unknown as HTMLInputElement;
  // React instruments the instance's own `value` property to track changes;
  // setting through the prototype's setter (found by walking the chain) is what
  // a real keystroke effectively does and lets React see a genuine change.
  let setter: ((v: string) => void) | undefined;
  for (let proto = Object.getPrototypeOf(el) as object | null; proto && !setter; proto = Object.getPrototypeOf(proto) as object | null) {
    setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  }
  if (!setter) throw new Error("typeInto: could not find the native value setter on the element");
  await act(async () => {
    setter!.call(el, value);
    el.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
  });
}

export async function click(el: Element): Promise<void> {
  await act(async () => {
    (el as unknown as HTMLElement).click();
  });
}

export function byPlaceholder(root: ParentNode, placeholder: string): HTMLInputElement | null {
  return root.querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement | null;
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement | null {
  const all = Array.from(root.querySelectorAll("button")) as HTMLButtonElement[];
  return all.find((b) => (b.textContent ?? "").replace(/\s+/g, " ").trim().includes(text)) ?? null;
}

/** Choose an option in a <select>, the way a user picking from the dropdown does. */
export async function selectOption(select: Element, value: string): Promise<void> {
  const el = select as unknown as HTMLSelectElement;
  let setter: ((v: string) => void) | undefined;
  for (let proto = Object.getPrototypeOf(el) as object | null; proto && !setter; proto = Object.getPrototypeOf(proto) as object | null) {
    setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  }
  if (!setter) throw new Error("selectOption: could not find the native value setter on the element");
  await act(async () => {
    setter!.call(el, value);
    el.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event("change", { bubbles: true }));
  });
}

/** Wait (inside act) for timer-driven work such as next/dynamic loading the editor. */
export async function wait(ms: number): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

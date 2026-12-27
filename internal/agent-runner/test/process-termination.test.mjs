import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createBoundedChildSettlement } from "../dist/src/process-termination.js";

test("settles after the kill grace when a process never closes", async () => {
  const child = fakeChild();
  let terminationRequests = 0;
  const settlement = createBoundedChildSettlement(child, {
    graceMs: 10,
    terminate() {
      terminationRequests += 1;
    },
  });

  settlement.requestTermination();
  assert.deepEqual(await settlement.promise, { kind: "termination-failed" });
  assert.equal(terminationRequests, 1);
  assert.equal(child.stdin.destroyed, true);
  assert.equal(child.stdout.destroyed, true);
  assert.equal(child.stderr.destroyed, true);
});

test("prefers a close event that arrives inside the kill grace", async () => {
  const child = fakeChild();
  const settlement = createBoundedChildSettlement(child, {
    graceMs: 50,
    terminate() {},
  });

  settlement.requestTermination();
  child.emit("close", 137);

  assert.deepEqual(await settlement.promise, { kind: "closed", exitCode: 137 });
});

function fakeChild() {
  const child = new EventEmitter();
  child.pid = undefined;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

test("reports a missing Windows termination helper without crashing the runner", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = process.env.SystemRoot;
  t.after(() => {
    if (root === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = root;
  });
  process.env.SystemRoot = fileURLToPath(import.meta.url);
  const child = fakeChild();
  child.pid = 2147483647;
  child.kill = () => true;
  const settlement = createBoundedChildSettlement(child);
  settlement.requestTermination();
  assert.deepEqual(await settlement.promise, { kind: "termination-failed" });
});

test("a synchronous termination exception still settles and releases the streams", async () => {
  const child = fakeChild();
  const settlement = createBoundedChildSettlement(child, {
    terminate() { throw new Error("termination unavailable"); },
  });
  settlement.requestTermination();
  assert.deepEqual(await settlement.promise, { kind: "termination-failed" });
  assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed);
});

test("a kill error after launch is a termination failure even if close follows", async () => {
  const child = fakeChild();
  child.pid = 123;
  const settlement = createBoundedChildSettlement(child, {
    terminate() { child.emit("error", new Error("kill failed")); },
  });
  settlement.requestTermination();
  child.emit("close", 1);
  assert.deepEqual(await settlement.promise, { kind: "termination-failed" });
  assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed);
});

test("cancellation before a failed spawn does not mask the launch error", async () => {
  const child = fakeChild();
  const settlement = createBoundedChildSettlement(child, { terminate() {} });
  settlement.requestTermination();
  child.emit("error", new Error("spawn failed"));
  assert.deepEqual(await settlement.promise, { kind: "spawn-error" });
});

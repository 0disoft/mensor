import assert from "node:assert/strict";
import test from "node:test";

import {
  ReferenceRuntimeConfigurationError,
  createReferenceRuntime,
} from "@0disoft/mensor-reference-runtime/migration-v1";

function manifest() {
  return {
    manifestVersion: 2,
    analysisId: "sha256:" + "a".repeat(64),
    producer: { name: "mensor", version: "0.4.0-test" },
    pages: [
      {
        id: JSON.stringify(["page", "/tasks"]),
        method: "GET",
        path: "/tasks",
        html: "<!doctype html><form></form>\n",
      },
    ],
    actions: [
      {
        key: ["tasks","create"],
        id: '["tasks","create"]',
        method: "POST",
        path: "/tasks",
        handlerId: '["tasks","create"]',
        input: {
          schema: {
            kind: "object",
            properties: {
              title: { kind: "string", minLength: 1, maxLength: 20 },
              count: { kind: "integer", minimum: 1, maximum: 10 },
              ratio: { kind: "number", minimum: 0, maximum: 1 },
              done: { kind: "boolean" },
              priority: { kind: "enum", values: ["low", "high"] },
              tags: {
                kind: "array",
                items: { kind: "string", maxLength: 8 },
                minItems: 1,
                maxItems: 3,
              },
            },
            required: ["title", "count", "ratio", "done", "priority", "tags"],
          },
          formCodec: {
            encoding: "urlencoded",
            unknownFields: "reject",
            bindings: [
              { name: "title", path: ["title"], decode: { kind: "text", trim: true, empty: "reject" } },
              { name: "count", path: ["count"], decode: { kind: "integer-base10" } },
              { name: "ratio", path: ["ratio"], decode: { kind: "decimal" } },
              { name: "done", path: ["done"], decode: { kind: "checkbox", trueValues: ["on"], missing: false } },
              { name: "priority", path: ["priority"], decode: { kind: "enum", values: ["low", "high"] } },
              { name: "tag", path: ["tags"], decode: { kind: "repeat", items: { kind: "text", trim: true, empty: "reject" } } },
            ],
            ignoredFields: [{ name: "_csrf", consumer: "action-guard" }],
          },
        },
      },
    ],
  };
}

function request(body, options = {}) {
  return new Request("https://example.test/tasks?source=test", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-request-id": "request-1",
      ...options.headers,
    },
    body,
  });
}

test("serves exact GET pages and reports route method boundaries", async () => {
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: true }),
    handlers: { '["tasks","create"]': () => ({ kind: "redirect", location: "/tasks" }) },
  });

  const page = await runtime.handle(new Request("https://example.test/tasks"));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await page.text(), /<form>/u);

  const wrongMethod = await runtime.handle(new Request("https://example.test/tasks", { method: "PUT" }));
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "GET, POST");
  assert.equal((await runtime.handle(new Request("https://example.test/missing"))).status, 404);
});

test("decodes every codec and separates the guard from the handler", async () => {
  let observed;
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: ({ fields, request: metadata }) => {
      assert.deepEqual(fields._csrf, ["token"]);
      assert.deepEqual(metadata.query.source, ["test"]);
      return { allowed: true, securityContext: { subject: "maintainer" } };
    },
    handlers: {
      '["tasks","create"]': (context) => {
        observed = context;
        return { kind: "redirect", location: "/tasks" };
      },
    },
  });
  const response = await runtime.handle(request(
    "title=%20Ship%20&count=2&ratio=0.5&done=on&priority=high&tag=runtime&tag=tests&_csrf=token",
  ));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/tasks");
  assert.deepEqual(observed.input, {
    title: "Ship",
    count: 2,
    ratio: 0.5,
    done: true,
    priority: "high",
    tags: ["runtime", "tests"],
  });
  assert.deepEqual(observed.securityContext, { subject: "maintainer" });
  assert.equal(observed.request.headers["x-request-id"][0], "request-1");
});

test("uses the checkbox missing value", async () => {
  let input;
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: true }),
    handlers: {
      '["tasks","create"]': (context) => {
        input = context.input;
        return { kind: "html", body: "ok" };
      },
    },
  });
  const response = await runtime.handle(request(
    "title=Ship&count=2&ratio=0.5&priority=low&tag=runtime&_csrf=token",
  ));
  assert.equal(response.status, 200);
  assert.equal(input.done, false);
});

test("fails closed on media type, unknown fields, duplicates, and schema violations", async () => {
  let calls = 0;
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: true }),
    handlers: {
      '["tasks","create"]': () => {
        calls += 1;
        return { kind: "html", body: "ok" };
      },
    },
  });
  const unsupported = await runtime.handle(request("title=x", { headers: { "content-type": "application/json" } }));
  assert.equal(unsupported.status, 415);

  for (const body of [
    "?title=Ship&count=2&ratio=0.5&priority=low&tag=x",
    "\uFEFFtitle=Ship&count=2&ratio=0.5&priority=low&tag=x",
    "title=Ship&count=2&ratio=0.5&priority=low&tag=x&extra=x",
    "title=Ship&title=Again&count=2&ratio=0.5&priority=low&tag=x",
    "title=Ship&count=02&ratio=0.5&priority=low&tag=x",
    "title=Ship&count=2&ratio=0.5&priority=urgent&tag=x",
    "title=This-title-is-far-too-long&count=2&ratio=0.5&priority=low&tag=x",
    "__proto__=x&title=Ship&count=2&ratio=0.5&priority=low&tag=x",
  ]) {
    const response = await runtime.handle(request(body));
    assert.equal(response.status, 400, body);
  }
  assert.equal(calls, 0);
});

test("enforces body and field limits before handler execution", async () => {
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: true }),
    handlers: { '["tasks","create"]': () => ({ kind: "html", body: "ok" }) },
    limits: { maxBodyBytes: 16, maxFields: 2, maxFieldBytes: 8 },
  });
  assert.equal((await runtime.handle(request("title=abcdefghijklmnop"))).status, 413);
  assert.equal((await runtime.handle(request("a=1&b=2&c=3"))).status, 413);
});

test("guard and handler receive the original bytes when a stream reuses its buffer", async () => {
  const prefix = "count=2&ratio=0.5&priority=high&tag=x&title=";
  const observed = [];
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    limits: { maxBodyBytes: Buffer.byteLength(prefix + "abcd") },
    actionGuard: ({ fields }) => {
      observed.push(fields.title[0]);
      return { allowed: true };
    },
    handlers: {
      '["tasks","create"]': ({ input }) => {
        observed.push(input.title);
        return { kind: "html", body: "ok" };
      },
    },
  });
  const scratch = Buffer.alloc(2);
  const parts = ["ab", "cd"];
  const body = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(prefix)); },
    pull(controller) {
      const part = parts.shift();
      if (part === undefined) return controller.close();
      scratch.write(part);
      controller.enqueue(scratch);
    },
  }, { highWaterMark: 0 });
  const incoming = new Request("https://example.test/tasks", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body, duplex: "half",
  });
  assert.equal((await runtime.handle(incoming)).status, 200);
  assert.deepEqual(observed, ["abcd", "abcd"]);
  assert.equal(incoming.body.locked, false);
});

test("reports oversized bodies without waiting for source cancellation", async () => {
  let finishCancellation;
  let cancellationStarted = false;
  let guardCalls = 0;
  let handlerCalls = 0;
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => { guardCalls += 1; return { allowed: true }; },
    handlers: {
      '["tasks","create"]': () => { handlerCalls += 1; return { kind: "html", body: "ok" }; },
    },
    limits: { maxBodyBytes: 16 },
  });
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(32)); },
    cancel() {
      cancellationStarted = true;
      return new Promise((resolve) => { finishCancellation = resolve; });
    },
  });
  const incoming = new Request("https://example.test/tasks", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    duplex: "half",
  });
  const operation = runtime.handle(incoming);
  let timer;
  try {
    const result = await Promise.race([
      operation,
      new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), 1000); }),
    ]);
    assert.ok(result, "oversize rejection waited for the unfinished cancellation");
    assert.equal(result.status, 413);
    assert.equal(await result.text(), "Request body too large.\n");
    assert.equal(cancellationStarted, true);
    assert.equal(body.locked, false);
    assert.equal(guardCalls, 0);
    assert.equal(handlerCalls, 0);
  } finally {
    clearTimeout(timer);
    finishCancellation?.();
    await operation;
  }
});

test("retains oversized-body rejection when source cancellation fails", async () => {
  let cancellationCalls = 0;
  let guardCalls = 0;
  let handlerCalls = 0;
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => { guardCalls += 1; return { allowed: true }; },
    handlers: {
      '["tasks","create"]': () => { handlerCalls += 1; return { kind: "html", body: "ok" }; },
    },
    limits: { maxBodyBytes: 16 },
  });
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(32)); },
    cancel() { cancellationCalls += 1; throw new Error("private source cancellation failure"); },
  });
  const result = await runtime.handle(new Request("https://example.test/tasks", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    duplex: "half",
  }));
  assert.equal(result.status, 413);
  assert.equal(await result.text(), "Request body too large.\n");
  assert.equal(cancellationCalls, 1);
  assert.equal(body.locked, false);
  assert.equal(guardCalls, 0);
  assert.equal(handlerCalls, 0);
});

test("requires an exact registry and an action guard", () => {
  assert.throws(
    () => createReferenceRuntime({ manifest: manifest(), handlers: {} }),
    ReferenceRuntimeConfigurationError,
  );
  assert.throws(
    () => createReferenceRuntime({
      manifest: manifest(),
      actionGuard: () => ({ allowed: true }),
      handlers: {
        '["tasks","create"]': () => ({ kind: "html", body: "ok" }),
        extra: () => ({ kind: "html", body: "extra" }),
      },
    }),
    /exactly match/u,
  );
});

test("supports a page-only manifest without an action guard", async () => {
  const value = manifest();
  const runtime = createReferenceRuntime({
    manifest: { ...value, actions: [] },
    handlers: {},
  });
  assert.equal((await runtime.handle(new Request("https://example.test/tasks"))).status, 200);
});

test("rejects redirects that URL parsing could turn into another origin", async () => {
  for (const location of ["/\\evil.test", "/\t/evil.test", "//evil.test", "/ok\r\nlocation: x"]) {
    const runtime = createReferenceRuntime({
      manifest: manifest(),
      actionGuard: () => ({ allowed: true }),
      handlers: { '["tasks","create"]': () => ({ kind: "redirect", location }) },
    });
    const response = await runtime.handle(request(
      "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token",
    ));
    assert.equal(response.status, 500, JSON.stringify(location));
    assert.equal(response.headers.get("location"), null);
  }
});

test("keeps local redirect paths, queries, and fragments intact", async () => {
  for (const location of ["/", "/tasks?next=%2Fsettings#done", "/tasks/../settings", "/%2Fexternal"]) {
    const runtime = createReferenceRuntime({
      manifest: manifest(),
      actionGuard: () => ({ allowed: true }),
      handlers: { '["tasks","create"]': () => ({ kind: "redirect", location }) },
    });
    const response = await runtime.handle(request(
      "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token",
    ));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), location);
    assert.equal(new URL(location, "https://example.test").origin, "https://example.test");
  }
});

test("encodes Unicode redirect components without escaping existing percent sequences", async () => {
  const location = "/작업/📋?next=%2Fsettings&q=서울#완료";
  const runtime = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: true }),
    handlers: { '["tasks","create"]': () => ({ kind: "redirect", location }) },
  });
  const response = await runtime.handle(request(
    "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token",
  ));
  assert.equal(response.status, 303);
  const url = new URL(location, "https://example.test");
  assert.equal(response.headers.get("location"), url.pathname + url.search + url.hash);
});

test("keeps guard, handler, redirect, and header failures generic", async () => {
  const denied = createReferenceRuntime({
    manifest: manifest(),
    actionGuard: () => ({ allowed: false, status: 403 }),
    handlers: { '["tasks","create"]': () => ({ kind: "html", body: "not called" }) },
  });
  assert.equal((await denied.handle(request(
    "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token",
  ))).status, 403);

  for (const handler of [
    () => { throw new Error("secret"); },
    () => ({ kind: "redirect", location: "https://evil.test" }),
    () => ({ kind: "html", body: "x", headers: { "set-cookie": "secret=1" } }),
  ]) {
    const runtime = createReferenceRuntime({
      manifest: manifest(),
      actionGuard: () => ({ allowed: true }),
      handlers: { '["tasks","create"]': handler },
    });
    const response = await runtime.handle(request(
      "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token",
    ));
    assert.equal(response.status, 500);
    assert.equal(await response.text(), "Internal server error.\n");
  }
});

test("inherited names count only when submitted as form fields", async () => {
  const body = "title=Ship&count=2&ratio=0.5&priority=high&_csrf=token";
  for (const required of [true, false]) {
    const config = manifest();
    const action = config.actions[0];
    const { schema, formCodec } = action.input;
    formCodec.bindings.find(binding => binding.name === "tag").name = "toString";
    if (!required) schema.required = schema.required.filter(name => name !== "tags");
    let observed;
    const runtime = createReferenceRuntime({
      manifest: config,
      actionGuard: () => ({ allowed: true }),
      handlers: {
        [action.handlerId]: ({ input }) => {
          observed = input;
          return { kind: "redirect", location: "/tasks" };
        },
      },
    });
    assert.equal((await runtime.handle(request(body))).status, required ? 400 : 303);
    if (required) assert.equal(observed, undefined);
    else assert.equal(Object.hasOwn(observed, "tags"), false);
    const submitted = await runtime.handle(request(body + "&toString=runtime&toString=tests"));
    assert.equal(submitted.status, 303);
    assert.deepEqual(observed.tags, ["runtime", "tests"]);
  }
});

test("denied, rejected and malformed async guards never dispatch the action", async () => {
  const body = "title=Ship&count=2&ratio=0.5&priority=low&tag=x&_csrf=token";
  for (const [guard, status, message] of [
    [async () => ({ allowed: false, status: 401 }), 401, "Unauthorized.\n"],
    [async () => ({ allowed: false, status: 403 }), 403, "Forbidden.\n"],
    [async () => { throw new Error("private guard detail"); }, 500, "Internal server error.\n"],
    [async () => ({ allowed: "yes" }), 500, "Internal server error.\n"],
    [async () => ({ allowed: false, status: 200 }), 500, "Internal server error.\n"],
  ]) {
    const events = [];
    const runtime = createReferenceRuntime({
      manifest: manifest(),
      actionGuard: () => {
        events.push("guard");
        return guard();
      },
      handlers: {
        '["tasks","create"]': () => {
          events.push("handler");
          return { kind: "html", body: "created" };
        },
      },
    });
    const response = await runtime.handle(request(body));
    assert.deepEqual(events, ["guard"]);
    assert.equal(response.status, status);
    assert.equal(await response.text(), message);
  }
});

test("each wire limit accepts the exact boundary and rejects one extra unit before the guard", async () => {
  const config = manifest();
  const action = config.actions[0];
  action.input.formCodec.bindings.find(binding => binding.name === "tag").name = "태그명";
  const fields = new URLSearchParams([
    ["title", "한글abc"], ["count", "2"], ["ratio", "0.5"], ["priority", "low"],
    ["태그명", "a"], ["태그명", "b"],
  ]);
  const body = fields.toString();
  const bytes = new TextEncoder().encode(body).byteLength;
  for (const [limit, boundary, status] of [
    ["maxBodyBytes", bytes, 413],
    ["maxFields", 6, 413],
    ["maxFieldBytes", 9, 400],
  ]) {
    for (const delta of [0, -1]) {
      const events = [];
      const runtime = createReferenceRuntime({
        manifest: config,
        limits: { [limit]: boundary + delta },
        actionGuard: () => { events.push("guard"); return { allowed: true }; },
        handlers: {
          [action.handlerId]: ({ input }) => {
            events.push(input.tags);
            return { kind: "html", body: "ok" };
          },
        },
      });
      const response = await runtime.handle(request(body));
      assert.equal(response.status, delta === 0 ? 200 : status, limit);
      assert.deepEqual(events, delta === 0 ? ["guard", ["a", "b"]] : [], limit);
      if (limit === "maxFieldBytes" && delta === -1) {
        // Only the nine-byte name exceeds this limit, independent of value checks.
        const oversizedName = new URLSearchParams(fields);
        oversizedName.set("title", "한글ab");
        assert.equal((await runtime.handle(request(oversizedName.toString()))).status, 400);
        assert.deepEqual(events, []);
      }
      if (limit === "maxFieldBytes" && delta === 0) {
        const oversized = new URLSearchParams(fields);
        oversized.set("title", "한글abcd");
        assert.equal((await runtime.handle(request(oversized.toString()))).status, 400);
        assert.deepEqual(events, ["guard", ["a", "b"]]);
      }
    }
  }
});

test("numeric schema bounds are inclusive and unbounded fields still reject unsafe conversions", async () => {
  const unrestricted = manifest();
  const properties = unrestricted.actions[0].input.schema.properties;
  properties.count = { kind: "integer" };
  properties.ratio = { kind: "number" };

  for (const [config, cases] of [
    [manifest(), [
      ["1", "0", [1, 0]],
      ["10", "1", [10, 1]],
      ["0", "0.5", null],
      ["11", "0.5", null],
      ["2", "-0.01", null],
      ["2", "1.01", null],
    ]],
    [unrestricted, [
      ["9007199254740991", "1e308", [Number.MAX_SAFE_INTEGER, 1e308]],
      ["-9007199254740991", "-1e308", [Number.MIN_SAFE_INTEGER, -1e308]],
      ["9007199254740992", "0.5", null],
      ["-9007199254740992", "0.5", null],
      ["9007199254740993", "0.5", null],
      ["2", "1e309", null],
      ["2", "-1e309", null],
    ]],
  ]) {
    const calls = [];
    const runtime = createReferenceRuntime({
      manifest: config,
      actionGuard: () => ({ allowed: true }),
      handlers: {
        [config.actions[0].handlerId]: ({ input }) => {
          calls.push([input.count, input.ratio]);
          return { kind: "html", body: "ok" };
        },
      },
    });
    for (const [count, ratio, expected] of cases) {
      const body = new URLSearchParams({ title: "Ship", count, ratio, priority: "low", tag: "x" });
      const response = await runtime.handle(request(body.toString()));
      assert.equal(response.status, expected === null ? 400 : 200, body.toString());
      assert.deepEqual(calls.splice(0), expected === null ? [] : [expected], body.toString());
    }
  }
});

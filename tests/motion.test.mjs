import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Cam } from "onvif";
import { extractMotion } from "../dist/onvif.js";

function fakeCam(options = {}) {
  const fake = new EventEmitter();
  fake.events = options.subscription === false ? {} : { subscription: { subscriptionReference: { address: { href: "http://127.0.0.1:1/PullPoint" } } } };
  fake._envelopeHeader = () => "<s:Header>";
  fake._envelopeFooter = () => "</s:Body></s:Envelope>";
  fake._request = (_opts, callback) => callback(options.requestError ?? null, {}, "");
  return fake;
}

test("extracts IsMotion true and false from ONVIF event data", () => {
  const start = {
    topic: { _: "tns1:RuleEngine/CellMotionDetector/Motion" },
    message: {
      message: {
        data: {
          simpleItem: { $: { Name: "IsMotion", Value: "true" } },
        },
      },
    },
  };
  const end = {
    message: {
      message: {
        data: {
          simpleItem: { $: { Name: "IsMotion", Value: "false" } },
        },
      },
    },
  };
  assert.equal(extractMotion(start), true);
  assert.equal(extractMotion(end), false);
});

test("extracts State values and nested arrays", () => {
  assert.equal(
    extractMotion({ data: { simpleItem: [{ $: { Name: "State", Value: "1" } }] } }),
    true,
  );
  assert.equal(
    extractMotion({ data: { simpleItem: [{ $: { Name: "State", Value: "0" } }] } }),
    false,
  );
});

test("unsubscribe tolerates a non-function callback passed by onvif internals", () => {
  const fake = fakeCam({ requestError: new Error("network") });
  let called = false;
  assert.doesNotThrow(() => Cam.prototype.unsubscribe.call(fake, {}, () => { called = true; }));
  assert.equal(called, true);
});

test("unsubscribe without a subscription does not throw", () => {
  const fake = fakeCam({ subscription: false });
  assert.doesNotThrow(() => Cam.prototype.unsubscribe.call(fake));
});

test("pull-error unsubscribe keeps the event listener so pulling continues", () => {
  const fake = fakeCam({ requestError: new Error("pull failed") });
  const listener = () => {};
  fake.on("event", listener);
  let continued = false;
  Cam.prototype.unsubscribe.call(fake, {}, () => {
    continued = true;
    assert.equal(fake.listenerCount("event"), 1);
  });
  assert.equal(continued, true);
});

test("pull-error unsubscribe restores the listener after a successful unsubscribe", () => {
  const fake = fakeCam();
  const listener = () => {};
  fake.on("event", listener);
  let continued = false;
  Cam.prototype.unsubscribe.call(fake, {}, () => {
    continued = true;
    assert.equal(fake.listenerCount("event"), 1);
  });
  assert.equal(continued, true);
  assert.equal(fake.listenerCount("event"), 1);
});

test("pull error triggers unsubscribe and resumes the event loop", () => {
  const fake = new EventEmitter();
  fake.events = { subscription: { subscriptionReference: { address: { href: "http://127.0.0.1:1/PullPoint" } } } };
  fake._envelopeHeader = () => "<s:Header>";
  fake._envelopeFooter = () => "</s:Body></s:Envelope>";
  fake._request = (_opts, callback) => callback(null, {}, "");
  fake.on("event", () => {});
  fake.unsubscribe = Cam.prototype.unsubscribe;
  fake._eventRequest = Cam.prototype._eventRequest;
  fake._eventPull = Cam.prototype._eventPull;
  fake.pullMessages = (_opts, callback) => callback(new Error("pull failed"));
  let recreated = false;
  fake.createPullPointSubscription = (callback) => {
    recreated = true;
    callback(new Error("stop test loop"));
  };
  assert.doesNotThrow(() => Cam.prototype._eventPull.call(fake));
  assert.equal(recreated, true);
  assert.equal(fake.listenerCount("event"), 1);
});

test("returns null when no motion value is present", () => {
  assert.equal(extractMotion({ message: { simpleItem: { $: { Name: "Other", Value: "true" } } } }), null);
  assert.equal(extractMotion(null), null);
  assert.equal(extractMotion("text"), null);
});

test("ignores non-motion ONVIF topics", () => {
  assert.equal(
    extractMotion({
      topic: { _: "tns1:Device/Trigger/DigitalInput" },
      message: { data: { simpleItem: { $: { Name: "State", Value: "true" } } } },
    }),
    null,
  );
});

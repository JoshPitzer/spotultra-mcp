import assert from "node:assert/strict";

export function refusedRef(error) {
  return error.message.slice(0, error.message.indexOf(": "));
}

export function refusalFacts(error) {
  return (error.details ?? error).refused_answers?.[refusedRef(error)] ?? {};
}

export function refusedAs(refs, ...reasons) {
  return (error) => {
    assert.equal(error?.code, "answers_refused", error?.message);
    assert.ok([refs].flat().includes(refusedRef(error)), error.message);
    assert.ok(reasons.some((reason) => error.message.includes(reason)), error.message);
    return true;
  };
}

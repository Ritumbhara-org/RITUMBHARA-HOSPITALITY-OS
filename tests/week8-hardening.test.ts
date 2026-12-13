import { test } from "node:test"
import assert from "node:assert/strict"
import { holdsCredential, roomSecrets, withoutCredentials, withoutSecrets } from "../lib/guests/redact"

const room = { gateAccessCode: "4821#", doorLockCode: "7305", wifiPassword: null, property: { wifiPassword: "Sunny-Villa-9" } }
const secrets = roomSecrets(room)

test("saved room values are found whatever wording surrounds them", () => {
  for (const text of ["use 4821 to get in", "7305", "network key sunny-villa-9"]) assert.equal(holdsCredential(text, secrets), true, text)
  assert.equal(holdsCredential("call 9848217305", secrets), false)
})

test("wording that hands out a code is found even when the value is not saved", () => {
  for (const text of ["Gate code: 1234", "Lockbox is 0099#", "The door PIN is 556677", "Wifi password: hello", "Passcode 9911"]) {
    assert.equal(holdsCredential(text), true, text)
  }
})

test("ordinary check-out and contact text is kept", () => {
  for (const text of [
    "Please lock the door and return keys to reception.",
    "Check out by 10 AM and leave the key on the table.",
    "Security at the gate: 9503002629",
    "Gate security +91 9503002629",
    "PIN code 400001",
    "Wifi is not working in room 101",
  ]) {
    assert.equal(holdsCredential(text, secrets), false, text)
  }
})

test("only the lines with a code are removed", () => {
  assert.equal(withoutCredentials("Switch off the AC.\nDrop the key in the lockbox, code 3344.\nBye!", []), "Switch off the AC.\nBye!")
  assert.equal(withoutCredentials("Gate code 1234", []), "")
  assert.equal(withoutSecrets("Plot 4821, MG Road", secrets), "")
  assert.equal(withoutSecrets("Plot 12, MG Road 560001", secrets), "Plot 12, MG Road 560001")
})

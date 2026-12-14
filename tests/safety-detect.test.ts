import { test } from "node:test"
import assert from "node:assert/strict"
import { isUrgentMessage, problemSigns } from "../lib/safety/detect"
import { safetyAlert } from "../lib/notifications/builders"

test("urgent in English, Hinglish and Hindi", () => {
  for (const text of [
    "Someone stole my laptop", "there is a strange man knocking", "I smell gas, gas smell in the kitchen", "smoke coming from the AC", "my wallet is missing wallet",
    "mere room me chori ho gayi", "aag lag gayi hai", "bachao", "gas ki smell aa rahi hai", "current lag raha hai",
    "कमरे में चोरी हो गई", "आग लगी है", "गैस लीक हो रही है", "पुलिस को बुलाओ",
  ]) assert.equal(isUrgentMessage(text), true, text)
})

test("ordinary questions are not urgent and show no problem", () => {
  for (const text of [
    "what time is checkout", "Is there parking?", "Do you have a fire pit", "Is there a fire extinguisher?", "Is police verification needed?",
    "what is the emergency contact number", "bonfire possible tonight?", "what is the wifi password", "Is the AC working?", "can I get early check-in", "thank you, lovely stay",
  ]) {
    assert.equal(isUrgentMessage(text), false, text)
    assert.equal(problemSigns(text), false, text)
  }
})

test("possible complaints", () => {
  for (const text of ["no hot water", "AC still not working", "geyser kaam nahi kar raha", "paani nahi aa raha", "पानी नहीं आ रहा", "there are ants on the bed", "I was charged twice"]) {
    assert.equal(problemSigns(text), true, text)
  }
})

test("a safety alert carries only property, room and reference", () => {
  const d = safetyAlert({ code: "ABC234", propertyName: "Villa 65", unitName: "Room 1", propertyId: "p1", stage: "first" })
  assert.equal(d.severity, "CRITICAL")
  assert.equal(d.title, "URGENT guest safety alert · Villa 65 · Room 1")
  assert.equal(d.body, "Ref ABC234. Open Ritumbhara OS, read it and acknowledge.")
})
